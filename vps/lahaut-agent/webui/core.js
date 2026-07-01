/* ============================================================
   LaHaut Agent — core.js
   Cœur commun aux deux interfaces (mobile & desktop).
   100% autonome, aucune dépendance externe (CSP-safe).
   Expose le namespace global `OC`.

   API OpenCode utilisée :
     GET  /config
     GET  /session                 · POST /session {title}
     GET  /session/:id/message     · POST /session/:id/message {parts,agent}
     GET  /event                   (flux SSE)
   ============================================================ */
"use strict";
window.OC = (function () {
  /* ── état persistant (par appareil) ─────────────────── */
  const Store = {
    get base() { return (localStorage.getItem("oc_base") || "").replace(/\/+$/, ""); },
    set base(v) { localStorage.setItem("oc_base", (v || "").replace(/\/+$/, "")); },
    get token() { return localStorage.getItem("oc_token") || ""; },
    set token(v) { localStorage.setItem("oc_token", v || ""); },
    get agent() { return localStorage.getItem("oc_agent") || "lahaut"; },
    set agent(v) { localStorage.setItem("oc_agent", v); },
    get theme() { return localStorage.getItem("oc_theme") || "auto"; },
    set theme(v) { localStorage.setItem("oc_theme", v); },
    get lastSession() { return localStorage.getItem("oc_last") || ""; },
    set lastSession(v) { localStorage.setItem("oc_last", v || ""); },
    get prefUI() { return localStorage.getItem("oc_ui") || ""; },   // "mobile" | "desktop" | ""
    set prefUI(v) { localStorage.setItem("oc_ui", v || ""); },
  };

  const apiBase = () => Store.base || location.origin;

  /* ── appel HTTP générique + auth ────────────────────── */
  async function api(path, { method = "GET", json, signal } = {}) {
    const headers = {};
    if (Store.token) headers["Authorization"] = "Bearer " + Store.token;
    const opts = { method, headers, signal };
    if (json !== undefined) { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(json); }
    const res = await fetch(apiBase() + path, opts);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const err = new Error("HTTP " + res.status); err.status = res.status; err.body = body;
      throw err;
    }
    const ct = res.headers.get("content-type") || "";
    return ct.includes("application/json") ? res.json() : res.text();
  }

  const ping = async () => { try { await api("/config"); return true; } catch (_) { return false; } };

  /* ── données ────────────────────────────────────────── */
  async function listSessions() {
    const list = await api("/session");
    return Array.isArray(list) ? list.sort((a, b) => (b.time?.updated || 0) - (a.time?.updated || 0)) : [];
  }
  const createSession = (title) => api("/session", { method: "POST", json: { title: title || "Nouvelle discussion" } });
  const getMessages = (id) => api(`/session/${id}/message`);
  function sendMessage(id, text, agent, opts = {}) {
    return api(`/session/${id}/message`, {
      method: "POST", signal: opts.signal,
      json: { agent: agent || Store.agent, parts: [{ type: "text", text }] },
    });
  }
  async function loadAgents() {
    const names = new Set(["lahaut", "build", "plan"]);
    try {
      const cfg = await api("/config");
      const src = cfg.agent || cfg.agents || {};
      if (Array.isArray(src)) src.forEach(a => a?.name && names.add(a.name));
      else Object.keys(src).forEach(k => names.add(k));
    } catch (_) {}
    return [...names];
  }

  /* ── flux d'événements SSE (via fetch → en-tête auth) ── */
  function streamEvents(onEvent) {
    const ctrl = new AbortController();
    (async () => {
      try {
        const headers = { Accept: "text/event-stream" };
        if (Store.token) headers["Authorization"] = "Bearer " + Store.token;
        const res = await fetch(apiBase() + "/event", { headers, signal: ctrl.signal });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader(), dec = new TextDecoder();
        let buf = "";
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            const dl = chunk.split("\n").find(l => l.startsWith("data:"));
            if (!dl) continue;
            try { onEvent(JSON.parse(dl.slice(5).trim())); } catch (_) {}
          }
        }
      } catch (_) { /* abort/coupure : silencieux */ }
    })();
    return ctrl;
  }

  /* ── markdown sûr (échappement puis transforms) ─────── */
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function renderMarkdown(src) {
    if (!src) return "";
    const blocks = [];
    let s = src.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const i = blocks.length;
      blocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
      return ` B${i} `;
    });
    s = escapeHtml(s);
    const inline = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => { const i = inline.length; inline.push(`<code>${c}</code>`); return ` I${i} `; });
    s = s.replace(/^######\s+(.*)$/gm, "<h3>$1</h3>").replace(/^#{1,5}\s+(.*)$/gm, (_, t) => `<h2>${t}</h2>`);
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
         .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
         .replace(/__([^_]+)__/g, "<strong>$1</strong>");
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g,
      (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
    s = s.replace(/(?:^|\n)((?:\s*[-*]\s+.*(?:\n|$))+)/g, (_, list) =>
      `\n<ul>${list.trim().split(/\n/).map(l => `<li>${l.replace(/^\s*[-*]\s+/, "")}</li>`).join("")}</ul>`);
    s = s.replace(/(?:^|\n)((?:\s*\d+\.\s+.*(?:\n|$))+)/g, (_, list) =>
      `\n<ol>${list.trim().split(/\n/).map(l => `<li>${l.replace(/^\s*\d+\.\s+/, "")}</li>`).join("")}</ol>`);
    s = s.split(/\n{2,}/).map(ch =>
      /^\s*<(h2|h3|ul|ol|pre)/.test(ch) ? ch : "<p>" + ch.replace(/\n/g, "<br>") + "</p>").join("");
    s = s.replace(/I(\d+)/g, (_, i) => inline[+i]);
    s = s.replace(/B(\d+)/g, (_, i) => blocks[+i]);
    return s;
  }

  /* ── normalisation des parties d'un message ─────────── */
  // Retourne une liste homogène : {kind:'text'|'reasoning'|'tool', ...}
  function normalizeParts(parts) {
    const out = [];
    for (const p of parts || []) {
      if (p.type === "text" && p.text) out.push({ kind: "text", text: p.text });
      else if (p.type === "reasoning" && p.text) out.push({ kind: "reasoning", text: p.text });
      else if (p.type === "tool") {
        const st = p.state || {};
        out.push({
          kind: "tool",
          name: p.tool || p.name || st.title || "outil",
          status: st.status || p.status || "",
          input: st.input, output: st.output, error: st.error,
        });
      }
    }
    return out;
  }

  /* ── utilitaires ────────────────────────────────────── */
  function fmtDate(ms) {
    if (!ms) return "";
    const d = new Date(ms), now = new Date();
    return d.toDateString() === now.toDateString()
      ? d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString("fr-FR", { day: "2-digit", month: "short" });
  }
  function applyTheme(root) {
    const t = Store.theme;
    if (t === "auto") (root || document.documentElement).removeAttribute("data-theme");
    else (root || document.documentElement).setAttribute("data-theme", t);
  }

  return {
    Store, api, apiBase, ping,
    listSessions, createSession, getMessages, sendMessage, loadAgents,
    streamEvents, escapeHtml, renderMarkdown, normalizeParts, fmtDate, applyTheme,
    AGENT_META: {
      lahaut: "Agent principal — lead-gen & tâches",
      build: "Édition & exécution complètes",
      plan: "Planification (lecture seule)",
      local: "Accès complet à la machine locale",
    },
  };
})();
