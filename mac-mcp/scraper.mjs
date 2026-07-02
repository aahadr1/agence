#!/usr/bin/env node
/**
 * lahaut-bridge — scraper.mjs
 * Worker Playwright lancé par bridge.mjs (un process par job, isolé de la boucle
 * always-on du bridge). Utilise le VRAI Google Chrome installé sur le Mac →
 * IP RÉSIDENTIELLE native + fingerprint réel → quasi-indétectable.
 *
 * Entrée : un job JSON sur stdin.  Sortie : un résultat JSON (une ligne) sur stdout.
 *
 * Jobs supportés :
 *   { "type":"maps",    "query":"salon coiffure Nancy", "max":20, "details":true }
 *   { "type":"search",  "query":"...", "max":10, "engine":"google|bing" }
 *   { "type":"render",  "url":"https://...", "wait":"load|domcontentloaded|networkidle", "screenshot":false }
 *   { "type":"socials", "name":"Bijouterie Duret", "city":"Verdun", "person":"Julien Duret" }
 */
"use strict";

import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

// Résout playwright-core depuis plusieurs emplacements possibles.
function loadChromium() {
  const candidates = [
    process.env.SCRAPER_PLAYWRIGHT,
    "playwright-core",
    "/Users/aaron/lahaut-bridge/node_modules/playwright-core",
    "/Users/aaron/Downloads/agence-main/node_modules/playwright-core",
  ].filter(Boolean);
  for (const c of candidates) {
    try { return require(c).chromium; } catch {}
  }
  throw new Error("playwright-core introuvable (installez-le dans ~/lahaut-bridge)");
}

const CHROME_PATHS = [
  process.env.SCRAPER_CHROME,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);
function chromePath() {
  const { existsSync } = require("node:fs");
  for (const p of CHROME_PATHS) if (existsSync(p)) return p;
  return undefined; // playwright utilisera son chromium intégré s'il existe
}

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString("utf8");
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

// ─── consent / helpers ────────────────────────────────────────────────────────
async function dismissConsent(page) {
  for (const rx of [/tout accepter/i, /accept all/i, /j'accepte/i, /agree/i]) {
    try { await page.getByRole("button", { name: rx }).first().click({ timeout: 2500 }); return; } catch {}
  }
  // Google consent parfois dans une iframe
  try {
    for (const f of page.frames()) {
      const b = f.getByRole("button", { name: /tout accepter|accept all/i }).first();
      if (await b.count()) { await b.click({ timeout: 2000 }); return; }
    }
  } catch {}
}

const clean = (s) => (s ? String(s).replace(/\s+/g, " ").trim() : null);

// ─── job: maps ─────────────────────────────────────────────────────────────────
async function jobMaps(ctx, job) {
  const max = Math.min(Math.max(job.max ?? 20, 1), 60);
  const details = job.details !== false;
  // Budget temps : on garde 8s de marge sous le timeout global pour toujours
  // renvoyer les leads (même si tous les détails ne sont pas récupérés).
  const deadline = Date.now() + Math.max((job.maxMs || 90000) - 8000, 20000);
  const page = await ctx.newPage();
  await page.goto(`https://www.google.com/maps/search/${encodeURIComponent(job.query)}/?hl=fr`, {
    waitUntil: "domcontentloaded", timeout: 35000,
  });
  await dismissConsent(page);
  const feed = page.locator('div[role="feed"]');
  try { await feed.waitFor({ timeout: 15000 }); }
  catch { await page.close(); return { ok: true, type: "maps", found: 0, leads: [], reason: "no_feed" }; }

  // Scroll pour charger assez de cartes
  await page.waitForTimeout(800);
  const seenUrls = new Set();
  let stale = 0;
  for (let s = 0; s < 14 && seenUrls.size < max && stale < 3; s++) {
    if (Date.now() > deadline - 15000) break; // garde du temps pour les détails
    const urls = await page.$$eval('div[role="feed"] a[href*="/place/"]', (as) => as.map((a) => a.href)).catch(() => []);
    const before = seenUrls.size;
    urls.forEach((u) => seenUrls.add(u));
    if (seenUrls.size === before) stale++; else stale = 0;
    if (seenUrls.size >= max) break;
    await page.locator('div[role="feed"]').first().evaluate((el) => el.scrollBy(0, 1800)).catch(() => {});
    await page.waitForTimeout(700);
  }

  const cards = await page.$$eval('div[role="feed"] a[href*="/place/"]', (as, max) => {
    const seen = new Set();
    const res = [];
    for (const a of as) {
      if (seen.has(a.href)) continue;
      seen.add(a.href);
      const card = a.closest('div[role="feed"] > div') || a.parentElement;
      const q = (sel) => card?.querySelector(sel)?.textContent?.trim() || null;
      res.push({
        business_name: a.getAttribute("aria-label"),
        google_maps_url: a.href,
        rating: q(".MW4etd"),
        review_count: (q(".UY7F9") || "").replace(/[() ]/g, "") || null,
        category: null,
      });
      if (res.length >= max) break;
    }
    return res;
  }, max);

  if (details) {
    const fetchDetail = async (lead) => {
      try {
        const p = await ctx.newPage();
        await p.goto(lead.google_maps_url, { waitUntil: "domcontentloaded", timeout: 22000 });
        // Attend que le panneau fiche soit prêt (bouton adresse/téléphone/site) — clé de fiabilité.
        await p.waitForSelector(
          "button[data-item-id='address'], button[data-item-id^='phone'], a[data-item-id='authority'], h1",
          { timeout: 9000 },
        ).catch(() => {});
        await p.waitForTimeout(500);
        const d = await p.evaluate(() => {
          const g = (sel, attr) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            return attr ? el.getAttribute(attr) : el.textContent;
          };
          // catégorie = bouton d'action de type "category" (pas les horaires)
          const catBtn = document.querySelector("button[jsaction*='category']");
          return {
            addr: g("button[data-item-id='address']", "aria-label"),
            phone: g("button[data-item-id^='phone']", "aria-label"),
            site: g("a[data-item-id='authority']", "href"),
            cat: catBtn ? catBtn.textContent : null,
          };
        });
        lead.address = clean((d.addr || "").replace(/^Adresse\s*:?\s*/i, "")) || lead.address || null;
        lead.phone = clean((d.phone || "").replace(/^(Num[ée]ro de t[ée]l[ée]phone|T[ée]l[ée]phone)\s*:?\s*/i, ""));
        lead.website_url = d.site || null;
        if (d.cat && !/ouvre|ferm|·|\d{1,2}:\d{2}/i.test(d.cat)) lead.category = clean(d.cat);
        await p.close();
      } catch {}
    };
    // pool de concurrence (3) : compromis vitesse / fiabilité sous charge.
    // Chaque worker s'arrête si le budget temps est épuisé → renvoie les leads
    // partiellement enrichis plutôt que de tout perdre en timeout.
    const queue = [...cards];
    const workers = Array.from({ length: 3 }, async () => {
      while (queue.length && Date.now() < deadline) await fetchDetail(queue.shift());
    });
    await Promise.all(workers);
  }
  await page.close();
  const enriched = cards.filter((c) => c.phone || c.website_url).length;
  return { ok: true, type: "maps", found: cards.length, enriched, leads: cards };
}

// ─── job: search ───────────────────────────────────────────────────────────────
async function jobSearch(ctx, job) {
  const max = Math.min(Math.max(job.max ?? 10, 1), 20);
  const engine = job.engine === "bing" ? "bing" : "google";
  const page = await ctx.newPage();
  const url = engine === "bing"
    ? `https://www.bing.com/search?q=${encodeURIComponent(job.query)}&setlang=fr`
    : `https://www.google.com/search?q=${encodeURIComponent(job.query)}&hl=fr&num=20`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
  await dismissConsent(page);
  await page.waitForTimeout(500);
  const captcha = (await page.locator("form#captcha-form, iframe[src*='recaptcha'], #recaptcha").count().catch(() => 0)) > 0;
  let results;
  if (engine === "bing") {
    results = await page.$$eval("li.b_algo", (lis, max) => lis.slice(0, max).map((li) => {
      const a = li.querySelector("h2 a");
      const p = li.querySelector(".b_caption p, .b_lineclamp2");
      return a ? { title: a.textContent, url: a.href, snippet: p?.textContent || null } : null;
    }).filter(Boolean), max);
  } else {
    results = await page.$$eval("div#search a h3, div#rso a h3", (hs, max) => {
      const res = [];
      for (const h of hs) {
        const a = h.closest("a");
        if (!a || !a.href || a.href.includes("google.com/")) continue;
        const block = a.closest("div[data-hveid], div.g") || a.parentElement;
        const sn = block?.querySelector("div[data-sncf], .VwiC3b, .yXK7lf");
        res.push({ title: h.textContent, url: a.href, snippet: sn?.textContent || null });
        if (res.length >= max) break;
      }
      return res;
    }, max);
  }
  await page.close();
  return { ok: true, type: "search", engine, captcha, count: results.length, results };
}

// ─── job: render ───────────────────────────────────────────────────────────────
async function jobRender(ctx, job) {
  const page = await ctx.newPage();
  const resp = await page.goto(job.url, { waitUntil: job.wait || "domcontentloaded", timeout: job.timeout || 30000 });
  await page.waitForTimeout(job.settle || 800);
  const status = resp ? resp.status() : 0;
  const html = await page.content();
  const text = await page.evaluate(() => document.body?.innerText || "");
  const title = await page.title();
  const links = await page.$$eval("a[href]", (as) => [...new Set(as.map((a) => a.href))].slice(0, 400));
  let screenshot = null;
  if (job.screenshot) screenshot = (await page.screenshot({ type: "jpeg", quality: 60, fullPage: false })).toString("base64");
  await page.close();
  return { ok: true, type: "render", status, title, url: page.url?.() || job.url, text: text.slice(0, 120000), html: job.html ? html.slice(0, 400000) : undefined, links, screenshot };
}

// ─── job: socials ──────────────────────────────────────────────────────────────
async function jobSocials(ctx, job) {
  const who = [job.person, job.name, job.city].filter(Boolean).join(" ");
  const biz = [job.name, job.city].filter(Boolean).join(" ");
  const allQueries = {
    linkedin: job.person ? `site:linkedin.com/in ${job.person} ${job.city || ""}`.trim() : `site:linkedin.com ${biz}`,
    instagram: `site:instagram.com ${biz}`,
    facebook: `site:facebook.com ${biz}`,
  };
  const only = Array.isArray(job.only) && job.only.length ? job.only : Object.keys(allQueries);
  const found = {};
  for (const k of only) {
    if (!allQueries[k]) continue;
    try {
      const r = await jobSearch(ctx, { query: allQueries[k], max: 6 });
      let items = (r.results || []).map((x) => ({ title: clean(x.title), url: x.url }));
      if (k === "linkedin") {
        // privilégie les profils /in/, écarte annuaires /pub/dir, /directory, /companies
        items = items.filter((x) => !/\/(pub\/dir|directory|companies)\b/i.test(x.url));
        items.sort((a, b) => (b.url.includes("/in/") ? 1 : 0) - (a.url.includes("/in/") ? 1 : 0));
      }
      found[k] = items.slice(0, 4);
    } catch { found[k] = []; }
  }
  return { ok: true, type: "socials", who, found };
}

// ─── main ──────────────────────────────────────────────────────────────────────
(async () => {
  let job;
  try { job = JSON.parse(await readStdin() || "{}"); }
  catch (e) { out({ ok: false, error: "job JSON invalide: " + e.message }); process.exit(0); }

  const chromium = loadChromium();
  let browser;
  const hardTimeout = setTimeout(() => { out({ ok: false, error: "timeout global scraper" }); process.exit(0); }, job.maxMs || 90000);
  try {
    browser = await chromium.launch({
      executablePath: chromePath(),
      headless: job.headful ? false : true,
      args: ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage"],
    });
    const ctx = await browser.newContext({
      locale: "fr-FR", timezoneId: "Europe/Paris",
      viewport: { width: 1366, height: 900 },
      userAgent: UA,
    });
    ctx.setDefaultTimeout(30000);
    // Bloque images/fonts/media pour aller vite — SAUF pour maps (dépend des
    // tuiles/canvas) et les captures d'écran.
    if (!job.screenshot && job.type !== "maps") {
      await ctx.route("**/*", (route) => {
        const t = route.request().resourceType();
        if (t === "image" || t === "media" || t === "font") return route.abort();
        return route.continue();
      });
    }

    let result;
    switch (job.type) {
      case "maps": result = await jobMaps(ctx, job); break;
      case "search": result = await jobSearch(ctx, job); break;
      case "render": result = await jobRender(ctx, job); break;
      case "socials": result = await jobSocials(ctx, job); break;
      default: result = { ok: false, error: `type de job inconnu: ${job.type}` };
    }
    clearTimeout(hardTimeout);
    out(result);
  } catch (e) {
    clearTimeout(hardTimeout);
    out({ ok: false, error: String(e && e.message || e) });
  } finally {
    try { await browser?.close(); } catch {}
    process.exit(0);
  }
})();
