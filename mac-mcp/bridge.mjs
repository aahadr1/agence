#!/usr/bin/env node
/**
 * lahaut-bridge — donne à l'agent LaHaut (sur le VPS) un accès contrôlé à ce Mac.
 *
 * Un seul serveur HTTP, zéro dépendance (modules Node natifs uniquement), qui sert :
 *   1. Une API d'outils LOCAL (POST /exec /read /write /info) protégée par token.
 *   2. Un proxy CONNECT/HTTP → le trafic sort par le wifi de ce Mac = IP résidentielle
 *      (consommé côté VPS via SCRAPE_PROXY_URL pour le scraping Maps/FB/LinkedIn).
 *
 * Écoute UNIQUEMENT sur 127.0.0.1. Il est exposé au VPS via un tunnel SSH reverse
 * (voir supervisor.sh) : le VPS voit 127.0.0.1:19998 → ce Mac. Rien n'est ouvert
 * sur l'IP publique du Mac.
 *
 * Sécurité (choix "Complet + garde-fous") : l'agent peut lancer n'importe quelle
 * commande / lire / écrire partout, SAUF une blocklist destructive (sudo, rm -rf /,
 * dd, mkfs, fork bomb, shutdown/reboot, effacement disque).
 */

"use strict";

import http from "node:http";
import https from "node:https";
import net from "node:net";
import { execFile, execFileSync, spawn } from "node:child_process";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { homedir, hostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const __dirname = dirname(fileURLToPath(import.meta.url));

// ─── Config ──────────────────────────────────────────────────────────────────
const HOST = process.env.BRIDGE_HOST || "127.0.0.1";
const PORT = parseInt(process.env.BRIDGE_PORT || "19998", 10);
const HOME = homedir();
const TOKEN_FILE = process.env.BRIDGE_TOKEN_FILE || join(HOME, ".lahaut-bridge", "token");
const EXEC_TIMEOUT_DEFAULT = 60_000;
const EXEC_TIMEOUT_MAX = 300_000;
const MAX_OUTPUT = 200_000; // 200 KB par flux
const VERBOSE = process.env.VERBOSE === "1";

function loadToken() {
  if (process.env.BRIDGE_TOKEN && process.env.BRIDGE_TOKEN.trim()) {
    return process.env.BRIDGE_TOKEN.trim();
  }
  if (existsSync(TOKEN_FILE)) {
    return readFileSync(TOKEN_FILE, "utf8").trim();
  }
  console.error(`[bridge] FATAL: pas de token (ni $BRIDGE_TOKEN ni ${TOKEN_FILE}).`);
  process.exit(1);
}
const TOKEN = loadToken();

// Résout le PATH de login UNE fois (nvm/brew/…) pour ne pas re-sourcer .zshrc à
// chaque commande (coûteux sous charge). Ensuite on lance `zsh -c` (rapide) + ce PATH.
let LOGIN_PATH = process.env.PATH || "/usr/bin:/bin:/usr/sbin:/sbin";
try {
  const p = execFileSync("/bin/zsh", ["-lc", "printf %s \"$PATH\""], {
    timeout: 3000,
    encoding: "utf8",
  }).trim();
  // Merge : PATH login résolu + PATH courant (qui contient le dir de node baké
  // par le LaunchAgent, absent d'un `zsh -lc` non-interactif quand node vient de nvm).
  const parts = [];
  for (const seg of `${p}:${process.env.PATH || ""}`.split(":")) {
    if (seg && !parts.includes(seg)) parts.push(seg);
  }
  if (parts.length) LOGIN_PATH = parts.join(":");
} catch {
  // garde le PATH par défaut
}

function log(...a) {
  if (VERBOSE) console.error(new Date().toISOString(), "[bridge]", ...a);
}

// ─── Garde-fous : blocklist destructive ──────────────────────────────────────
const BLOCKED_PATTERNS = [
  { re: /\bsudo\b/, why: "sudo (élévation de privilèges) interdit" },
  { re: /\bdoas\b/, why: "doas interdit" },
  { re: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+(\/(\s|$|\*)|~|\$HOME|\.\.)/, why: "rm -rf sur / ~ ou parent interdit" },
  { re: /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*\s+["']?\/["']?(\s|$)/, why: "rm -rf / interdit" },
  { re: /\bmkfs\b/, why: "mkfs (formatage) interdit" },
  { re: /\bdd\b[^|]*\bof=\/dev\//, why: "dd vers un device interdit" },
  { re: /\bdiskutil\s+(erase|reformat|partition)/i, why: "diskutil erase/partition interdit" },
  { re: /\b(shutdown|reboot|halt)\b/, why: "extinction/redémarrage interdit" },
  { re: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/, why: "fork bomb interdite" },
  { re: />\s*\/dev\/(disk|rdisk|sd)/, why: "écriture vers un device disque interdite" },
  { re: /\bkillall\s+-9\b/, why: "killall -9 interdit" },
];

function checkCommand(cmd) {
  for (const { re, why } of BLOCKED_PATTERNS) {
    if (re.test(cmd)) return why;
  }
  return null;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 5 * 1024 * 1024) {
        reject(new Error("body trop gros"));
        req.destroy();
        return;
      }
      data += c;
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8" });
  res.end(body);
}

function runCommand(cmd, timeoutMs) {
  return new Promise((resolve) => {
    // zsh -c (rapide) + PATH de login pré-résolu → commandes trouvées sans re-sourcer .zshrc.
    execFile(
      "/bin/zsh",
      ["-c", cmd],
      {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, PATH: LOGIN_PATH },
        cwd: HOME,
      },
      (err, stdout, stderr) => {
        resolve({
          exitCode: err && typeof err.code === "number" ? err.code : err ? 1 : 0,
          stdout: String(stdout).slice(0, MAX_OUTPUT),
          stderr: String(stderr).slice(0, MAX_OUTPUT),
          timedOut: !!(err && err.killed),
        });
      },
    );
  });
}

function localIPv4() {
  const ifaces = networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const i of ifaces[name] || []) {
      if (i.family === "IPv4" && !i.internal) return { iface: name, ip: i.address };
    }
  }
  return { iface: null, ip: null };
}

// ─── Handlers API ────────────────────────────────────────────────────────────
async function handleExec(body) {
  const { command, timeout } = body;
  if (typeof command !== "string" || !command.trim()) {
    return { ok: false, error: "champ 'command' manquant" };
  }
  const blocked = checkCommand(command);
  if (blocked) {
    return { ok: false, blocked: true, error: `Commande bloquée : ${blocked}` };
  }
  const t = Math.min(Math.max(parseInt(timeout, 10) || EXEC_TIMEOUT_DEFAULT, 1000), EXEC_TIMEOUT_MAX);
  const r = await runCommand(command, t);
  return { ok: true, ...r };
}

async function handleRead(body) {
  const { path } = body;
  if (typeof path !== "string" || !path) return { ok: false, error: "champ 'path' manquant" };
  const abs = path.startsWith("~") ? join(HOME, path.slice(1)) : path;
  try {
    const st = await stat(abs);
    if (st.size > 5 * 1024 * 1024) {
      return { ok: false, error: `fichier trop gros (${st.size} octets, max 5 Mo)` };
    }
    const content = await readFile(abs, "utf8");
    return { ok: true, path: abs, size: st.size, content };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function handleWrite(body) {
  const { path, content, append } = body;
  if (typeof path !== "string" || !path) return { ok: false, error: "champ 'path' manquant" };
  if (typeof content !== "string") return { ok: false, error: "champ 'content' manquant" };
  const abs = path.startsWith("~") ? join(HOME, path.slice(1)) : path;
  try {
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, { flag: append ? "a" : "w" });
    const st = await stat(abs);
    return { ok: true, path: abs, size: st.size, appended: !!append };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function handleInfo() {
  const { iface, ip } = localIPv4();
  // Toutes les sous-commandes en PARALLÈLE → rapide même quand le Mac est chargé.
  const [pub, ssid, os, up] = await Promise.all([
    runCommand("curl -s --max-time 8 https://api.ipify.org || echo unknown", 12000),
    runCommand(
      "/System/Library/PrivateFrameworks/Apple80211.framework/Versions/Current/Resources/airport -I 2>/dev/null | awk -F': ' '/ SSID/ {print $2}' || networksetup -getairportnetwork en0 2>/dev/null | sed 's/.*: //' || echo unknown",
      10000,
    ),
    runCommand("sw_vers -productName; sw_vers -productVersion", 10000),
    runCommand("uptime", 8000),
  ]);
  return {
    ok: true,
    hostname: hostname(),
    local_ip: ip,
    interface: iface,
    public_ip: pub.stdout.trim(),
    wifi_ssid: ssid.stdout.trim(),
    os: os.stdout.trim().replace(/\n/g, " "),
    uptime: up.stdout.trim(),
    bridge_port: PORT,
  };
}

// ─── /fetch : requête HTTP(S) sortant par l'IP RÉSIDENTIELLE du Mac ───────────
// Récupère une page/API depuis le wifi du Mac (résidentiel). Sans navigateur,
// donc rapide et léger — idéal sites/API qui bloquent les IP datacenter.
function handleFetch(body) {
  return new Promise((resolve) => {
    const { url, method = "GET", headers = {}, data, maxBytes = 3_000_000, timeout = 20000, redirects = 5 } = body || {};
    if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
      return resolve({ ok: false, error: "champ 'url' http(s) manquant" });
    }
    const doReq = (target, redir) => {
      let u;
      try { u = new URL(target); } catch { return resolve({ ok: false, error: "URL invalide" }); }
      const mod = u.protocol === "https:" ? https : http;
      const reqHeaders = {
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "accept-language": "fr-FR,fr;q=0.9,en;q=0.8",
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,*/*;q=0.8",
        ...headers,
      };
      const req = mod.request(
        u,
        { method, headers: reqHeaders, timeout },
        (r) => {
          const status = r.statusCode || 0;
          const loc = r.headers.location;
          if (status >= 300 && status < 400 && loc && redir > 0) {
            r.resume();
            return doReq(new URL(loc, u).href, redir - 1);
          }
          let size = 0;
          const bufs = [];
          r.on("data", (c) => {
            size += c.length;
            if (size <= maxBytes) bufs.push(c);
            else { r.destroy(); }
          });
          r.on("end", () => resolve({
            ok: true, status, url: u.href,
            headers: r.headers,
            body: Buffer.concat(bufs).toString("utf8"),
            truncated: size > maxBytes,
          }));
        },
      );
      req.on("timeout", () => { req.destroy(new Error("timeout")); });
      req.on("error", (e) => resolve({ ok: false, error: String(e.message || e), url: u.href }));
      if (data != null) req.write(typeof data === "string" ? data : JSON.stringify(data));
      req.end();
    };
    doReq(url, redirects);
  });
}

// ─── /scrape : worker Playwright PERSISTANT (un seul Chrome, gardé chaud) ──────
// Avant : chaque job relançait un process scraper.mjs + un Chrome complet (lent,
// charge CPU en dents de scie, fenêtres qui apparaissent/disparaissent sans arrêt).
// Maintenant : un seul worker Node long-lived (SCRAPER_MODE=worker) qui garde UN
// navigateur ouvert et traite les jobs comme des onglets (contexts). bridge.mjs
// lui envoie les jobs en JSON ligne-par-ligne sur stdin et lit les réponses
// (corrélées par id) sur stdout. Le worker se relance tout seul s'il meurt ; le
// navigateur s'auto-ferme après une longue inactivité (voir SCRAPER_IDLE_MS).
let scraperWorker = null;
let scraperBuf = "";
const scraperPending = new Map(); // id -> { resolve, timer }

function scraperLog(...a) {
  if (process.env.VERBOSE === "1") console.error(new Date().toISOString(), "[scraper-client]", ...a);
}

function spawnScraperWorker() {
  const scraperPath = join(__dirname, "scraper.mjs");
  if (!existsSync(scraperPath)) return null;
  const child = spawn(process.execPath, [scraperPath], {
    env: { ...process.env, PATH: LOGIN_PATH, SCRAPER_MODE: "worker" },
    cwd: __dirname,
  });
  scraperBuf = "";
  child.stdout.on("data", (chunk) => {
    scraperBuf += chunk.toString("utf8");
    let i;
    while ((i = scraperBuf.indexOf("\n")) >= 0) {
      const line = scraperBuf.slice(0, i);
      scraperBuf = scraperBuf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const pending = scraperPending.get(msg.id);
      if (pending) {
        clearTimeout(pending.timer);
        scraperPending.delete(msg.id);
        const { id, ...result } = msg;
        pending.resolve(result);
      }
    }
  });
  child.stderr.on("data", (c) => { if (process.env.VERBOSE === "1") process.stderr.write(c); });
  const onDown = (why) => {
    scraperLog("worker down:", why);
    if (scraperWorker === child) scraperWorker = null;
    for (const [id, p] of scraperPending) {
      clearTimeout(p.timer);
      p.resolve({ ok: false, error: "worker de scraping redémarré (job perdu), réessayez" });
    }
    scraperPending.clear();
  };
  child.on("exit", (code) => onDown("exit " + code));
  child.on("error", (e) => onDown(String(e.message || e)));
  return child;
}

function ensureScraperWorker() {
  if (scraperWorker && scraperWorker.exitCode === null && !scraperWorker.killed) return scraperWorker;
  scraperWorker = spawnScraperWorker();
  return scraperWorker;
}

function handleScrape(body) {
  return new Promise((resolve) => {
    const worker = ensureScraperWorker();
    if (!worker) return resolve({ ok: false, error: "scraper.mjs absent" });
    const id = randomUUID();
    const timer = setTimeout(() => {
      if (scraperPending.has(id)) {
        scraperPending.delete(id);
        resolve({ ok: false, error: "timeout worker de scraping" });
      }
    }, (body?.maxMs || 90000) + 15000);
    scraperPending.set(id, { resolve, timer });
    try {
      worker.stdin.write(JSON.stringify({ id, ...(body || {}) }) + "\n");
    } catch (e) {
      clearTimeout(timer);
      scraperPending.delete(id);
      resolve({ ok: false, error: "écriture worker échouée: " + String(e.message || e) });
    }
  });
}

// ─── Statut mis en cache (pour le widget UI, rafraîchi périodiquement) ────────
let STATUS_CACHE = null;
let STATUS_AT = 0;
async function getStatus() {
  const now = Date.now();
  if (STATUS_CACHE && now - STATUS_AT < 25_000) return STATUS_CACHE;
  const info = await handleInfo();
  STATUS_CACHE = {
    ok: true,
    online: true,
    hostname: info.hostname,
    residential_ip: info.public_ip,
    wifi: info.wifi_ssid,
    local_ip: info.local_ip,
    os: info.os,
    uptime: info.uptime,
    at: new Date().toISOString(),
  };
  STATUS_AT = now;
  return STATUS_CACHE;
}

// ─── Serveur HTTP (API + proxy HTTP simple) ──────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = req.url || "/";

  // Health : pas de token (utilisé par les checks du tunnel).
  if (url === "/health" && req.method === "GET") {
    return sendJson(res, 200, { ok: true, service: "lahaut-bridge", host: hostname() });
  }

  // Statut GET (widget UI) : token requis via header (injecté par nginx).
  if ((url === "/status" || url.startsWith("/status?")) && req.method === "GET") {
    if (req.headers["x-bridge-token"] !== TOKEN) {
      return sendJson(res, 401, { ok: false, error: "token invalide" });
    }
    try { return sendJson(res, 200, await getStatus()); }
    catch (e) { return sendJson(res, 200, { ok: false, online: false, error: String(e.message || e) }); }
  }

  // Proxy HTTP simple (non-CONNECT) : l'agent VPS envoie une URL absolue.
  if (/^https?:\/\//i.test(url)) {
    return handleProxyHttp(req, res);
  }

  // Routes API : token obligatoire.
  const token = req.headers["x-bridge-token"];
  if (token !== TOKEN) {
    return sendJson(res, 401, { ok: false, error: "token invalide" });
  }

  if (req.method !== "POST") {
    return sendJson(res, 405, { ok: false, error: "POST attendu" });
  }

  let body;
  try {
    const raw = await readBody(req);
    body = raw ? JSON.parse(raw) : {};
  } catch (e) {
    return sendJson(res, 400, { ok: false, error: "JSON invalide: " + e.message });
  }

  try {
    let result;
    if (url === "/exec") result = await handleExec(body);
    else if (url === "/read") result = await handleRead(body);
    else if (url === "/write") result = await handleWrite(body);
    else if (url === "/info") result = await handleInfo(body);
    else if (url === "/fetch") result = await handleFetch(body);
    else if (url === "/scrape") result = await handleScrape(body);
    else result = { ok: false, error: `route inconnue: ${url}` };
    return sendJson(res, result.ok ? 200 : 400, result);
  } catch (e) {
    log("handler error", e);
    return sendJson(res, 500, { ok: false, error: String(e.message || e) });
  }
});

// Proxy HTTP simple (forward). Le vrai scraping HTTPS passe par CONNECT ci-dessous.
function handleProxyHttp(req, res) {
  try {
    const target = new URL(req.url);
    log("PROXY HTTP", req.method, target.host);
    const opts = {
      host: target.hostname,
      port: target.port || 80,
      path: target.pathname + target.search,
      method: req.method,
      headers: req.headers,
    };
    const up = http.request(opts, (r) => {
      res.writeHead(r.statusCode || 502, r.headers);
      r.pipe(res);
    });
    up.on("error", (e) => {
      log("proxy http error", e.message);
      try {
        res.writeHead(502);
        res.end("bad gateway");
      } catch {}
    });
    req.pipe(up);
  } catch (e) {
    res.writeHead(400);
    res.end("bad request");
  }
}

// Proxy HTTPS via CONNECT — le cas d'usage scraping (Playwright sur le VPS).
server.on("connect", (req, clientSocket, head) => {
  const [host, portStr] = (req.url || "").split(":");
  const port = parseInt(portStr || "443", 10);
  log("CONNECT", host, port);
  const upstream = net.connect(port, host, () => {
    clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-agent: lahaut-bridge\r\n\r\n");
    if (head && head.length) upstream.write(head);
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  const cleanup = () => {
    upstream.destroy();
    clientSocket.destroy();
  };
  upstream.on("error", () => {
    try {
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    } catch {}
    cleanup();
  });
  clientSocket.on("error", cleanup);
  upstream.on("end", cleanup);
  clientSocket.on("end", cleanup);
});

server.listen(PORT, HOST, () => {
  console.error(`[bridge] écoute sur ${HOST}:${PORT} — API(token) + proxy résidentiel. token=${TOKEN.slice(0, 4)}…`);
});

server.on("error", (e) => {
  console.error("[bridge] erreur serveur:", e.message);
  process.exit(1);
});
