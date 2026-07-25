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
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const __dirname = dirname(fileURLToPath(import.meta.url));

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

// Résout CloakBrowser (Chromium stealth à patches C++ — passe WebDriver/WebGL/
// Canvas/FingerprintJS/Cloudflare Turnstile/DataDome, validé empiriquement contre
// bot.sannysoft.com et un vrai profil Instagram). Moteur PRIORITAIRE pour tous les
// sites à protection anti-bot forte (réseaux sociaux, Malt, LeBonCoin, Doctolib…).
// Repli silencieux sur le vrai Chrome (playwright-core) si absent/échec.
let cloakLaunch = null;
let cloakChecked = false;
async function loadCloakBrowser() {
  if (cloakChecked) return cloakLaunch;
  cloakChecked = true;
  const candidates = [
    process.env.SCRAPER_CLOAK,
    join(__dirname, "node_modules", "cloakbrowser", "dist", "index.js"),
    "cloakbrowser",
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      const mod = await import(c);
      if (mod?.launch) { cloakLaunch = mod.launch; return cloakLaunch; }
    } catch {}
  }
  return null;
}

// Lance le navigateur : CloakBrowser en priorité, repli sur Chrome réel.
async function launchBrowser(opts = {}) {
  if (process.env.SCRAPER_NO_CLOAK !== "1") {
    const launch = await loadCloakBrowser();
    if (launch) {
      try {
        return await launch({ headless: opts.headless !== false });
      } catch (e) {
        scraperLog("CloakBrowser a échoué, repli sur Chrome réel:", e?.message || e);
      }
    }
  }
  const chromium = loadChromium();
  return chromium.launch({
    executablePath: chromePath(),
    headless: opts.headless !== false,
    args: ["--disable-blink-features=AutomationControlled", "--no-first-run", "--no-default-browser-check", "--disable-dev-shm-usage"],
  });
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

// Détecte un challenge anti-bot par STRUCTURE (form/iframe captcha) ET par TEXTE
// (les pages de challenge Google/Bing ne mettent pas toujours un vrai <iframe
// recaptcha> — Bing affiche parfois juste "Veuillez résoudre le défi..." dans une
// page qui matche presque les sélecteurs de résultats, d'où de faux positifs
// silencieux si on ne vérifie pas aussi le texte).
async function detectChallenge(page) {
  const structural = await page
    .locator("form#captcha-form, iframe[src*='recaptcha'], iframe[src*='challenge'], #recaptcha, #b_challenge")
    .count()
    .catch(() => 0);
  if (structural > 0) return true;
  const text = await page.evaluate(() => document.body?.innerText?.slice(0, 600) || "").catch(() => "");
  return /veuillez r[ée]soudre|solve the challenge|une derni[èe]re [ée]tape|verify you.?re human|confirmez que vous [êe]tes humain|unusual traffic|trafic inhabituel|our systems have detected/i.test(
    text,
  );
}

// ─── job: search ───────────────────────────────────────────────────────────────
// Fallback automatique Google→Bing : Google (ou Bing) peut temporairement montrer
// un challenge après un burst de requêtes automatisées (observé en prod : rafale
// de dorks OSINT sur une courte période). Dans ce cas on retente une fois sur
// l'autre moteur plutôt que de renvoyer 0 résultat en silence. Si LES DEUX sont
// bloqués, on le signale clairement (`both_blocked: true`) pour que l'appelant
// (person_osint, web_search) sache qu'il faut ralentir / se rabattre sur d'autres
// techniques (maps_scrape, company_search, fetch direct de site) plutôt que de
// croire à tort qu'il n'y a "aucun résultat".
async function jobSearch(ctx, job, _isFallback = false) {
  const max = Math.min(Math.max(job.max ?? 10, 1), 20);
  const engine = job.engine === "bing" ? "bing" : "google";
  const page = await ctx.newPage();
  const url = engine === "bing"
    ? `https://www.bing.com/search?q=${encodeURIComponent(job.query)}&mkt=fr-FR&cc=FR&setlang=fr`
    : `https://www.google.com/search?q=${encodeURIComponent(job.query)}&hl=fr&gl=fr&num=20`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
  await dismissConsent(page);
  await page.waitForTimeout(500);
  const captcha = await detectChallenge(page);
  let results = [];
  if (!captcha) {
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
  }
  await page.close();
  if (captcha && engine === "google" && !_isFallback) {
    const fb = await jobSearch(ctx, { ...job, engine: "bing" }, true);
    if (fb.captcha) {
      // Les deux moteurs bloquent : ce n'est pas "aucun résultat", c'est une
      // fenêtre de rate-limit résidentielle. Le signaler clairement plutôt que
      // de laisser croire à une recherche infructueuse.
      return { ok: true, type: "search", engine: "both", captcha: true, both_blocked: true, count: 0, results: [],
        note: "Google ET Bing montrent un challenge anti-bot (rafale de requêtes récente sur cette IP). Attendre quelques minutes avant de relancer des recherches, ou utiliser des techniques qui n'interrogent pas de moteur de recherche (maps_scrape, company_search, web_fetch direct sur un site connu)." };
    }
    return { ...fb, fallback_from: "google_captcha" };
  }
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

function scraperLog(...a) {
  if (process.env.VERBOSE === "1") console.error(new Date().toISOString(), "[scraper]", ...a);
}

async function newJobContext(browser, job) {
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
  return ctx;
}

async function dispatchJob(ctx, job) {
  switch (job.type) {
    case "maps": return await jobMaps(ctx, job);
    case "search": return await jobSearch(ctx, job);
    case "render": return await jobRender(ctx, job);
    case "socials": return await jobSocials(ctx, job);
    default: return { ok: false, error: `type de job inconnu: ${job.type}` };
  }
}

// ─── mode WORKER : un seul Chrome, gardé chaud, jobs = onglets ─────────────────
// Lancé par bridge.mjs avec SCRAPER_MODE=worker. Lit des jobs JSON (une ligne =
// un job, avec un "id" pour corréler la réponse) sur stdin en continu, répond sur
// stdout. Plus JAMAIS de relance de Chrome entre deux jobs tant que le worker vit ;
// le navigateur ne se ferme qu'après une longue inactivité (libère la RAM), et se
// rouvre tout seul au job suivant.
async function runWorker() {
  let browser = null;
  let idleTimer = null;
  const IDLE_MS = parseInt(process.env.SCRAPER_IDLE_MS || "2700000", 10); // 45 min

  function armIdleClose() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(async () => {
      if (browser) {
        scraperLog("fermeture Chrome (inactif depuis", IDLE_MS / 60000, "min)");
        try { await browser.close(); } catch {}
        browser = null;
      }
    }, IDLE_MS);
  }

  async function ensureBrowser() {
    if (browser && browser.isConnected()) return browser;
    scraperLog("lancement navigateur (persistant)");
    browser = await launchBrowser({ headless: true });
    browser.on("disconnected", () => { browser = null; });
    return browser;
  }

  async function runOne(job) {
    const b = await ensureBrowser();
    const ctx = await newJobContext(b, job);
    const timeoutMs = job.maxMs || 90000;
    const guard = new Promise((resolve) => setTimeout(() => resolve({ ok: false, error: "timeout job scraper" }), timeoutMs));
    try {
      return await Promise.race([dispatchJob(ctx, job), guard]);
    } catch (e) {
      return { ok: false, error: String(e && e.message || e) };
    } finally {
      try { await ctx.close(); } catch {}
    }
  }

  // Concurrence limitée : plusieurs onglets dans LE MÊME navigateur (pas de relance).
  const CONCURRENCY = parseInt(process.env.SCRAPER_CONCURRENCY || "3", 10);
  let active = 0;
  const queue = [];
  function pump() {
    while (active < CONCURRENCY && queue.length) {
      const { id, job } = queue.shift();
      active++;
      clearTimeout(idleTimer); // un job tourne : pas de fermeture idle
      runOne(job)
        .then((result) => process.stdout.write(JSON.stringify({ id, ...result }) + "\n"))
        .catch((e) => process.stdout.write(JSON.stringify({ id, ok: false, error: String(e && e.message || e) }) + "\n"))
        .finally(() => {
          active--;
          if (active === 0 && queue.length === 0) armIdleClose();
          pump();
        });
    }
  }

  armIdleClose();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    line = line.trim();
    if (!line) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, ...job } = msg;
    queue.push({ id, job });
    pump();
  });

  const shutdown = async () => { try { await browser?.close(); } catch {} process.exit(0); };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  scraperLog("worker prêt (concurrence", CONCURRENCY, ", idle", IDLE_MS / 60000, "min)");
}

// ─── mode ONE-SHOT : un job sur stdin, un résultat sur stdout, puis exit ───────
// Conservé pour les tests manuels (echo '{"type":"search",...}' | node scraper.mjs).
async function runOneShot() {
  let job;
  try { job = JSON.parse(await readStdin() || "{}"); }
  catch (e) { out({ ok: false, error: "job JSON invalide: " + e.message }); process.exit(0); }

  let browser;
  const hardTimeout = setTimeout(() => { out({ ok: false, error: "timeout global scraper" }); process.exit(0); }, job.maxMs || 90000);
  try {
    browser = await launchBrowser({ headless: !job.headful });
    const ctx = await newJobContext(browser, job);
    const result = await dispatchJob(ctx, job);
    clearTimeout(hardTimeout);
    out(result);
  } catch (e) {
    clearTimeout(hardTimeout);
    out({ ok: false, error: String(e && e.message || e) });
  } finally {
    try { await browser?.close(); } catch {}
    process.exit(0);
  }
}

if (process.env.SCRAPER_MODE === "worker") runWorker();
else runOneShot();
