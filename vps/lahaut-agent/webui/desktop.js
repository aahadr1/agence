/* ============================================================
   LaHaut Agent — desktop.js  (interface 3 panneaux)
   S'appuie sur core.js (window.OC).
   Apports desktop : palette ⌘K, raccourcis, timeline d'outils,
   panneau contexte (agent + todos + activité), actions message.
   ============================================================ */
"use strict";
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (t, c, h) => { const n = document.createElement(t); if (c) n.className = c; if (h != null) n.innerHTML = h; return n; };
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

  const S = {
    sessions: [], sessionId: null, agents: [], sending: false,
    es: null, live: null, sendCtrl: null,
    lastUserText: "", selectedPalette: 0,
  };

  /* ── scroll ──────────────────────────────────────────── */
  function scrollToBottom(force) {
    const m = $("#messages");
    if (force || m.scrollHeight - m.scrollTop - m.clientHeight < 180) m.scrollTop = m.scrollHeight;
  }

  /* ── rendu message ───────────────────────────────────── */
  function bubbleFor(role) {
    const row = el("div", "msg " + (role === "user" ? "user" : "ai"));
    const meta = el("div", "msg-meta");
    meta.appendChild(el("span", "msg-role", role === "user" ? "Toi" : "Agent"));
    const acts = el("div", "msg-acts");
    const copyBtn = el("button", "msg-act", "Copier");
    copyBtn.title = "Copier";
    const retryBtn = el("button", "msg-act", "Relancer");
    retryBtn.title = "Relancer"; retryBtn.dataset.act = "retry";
    if (role !== "user") retryBtn.style.display = "none";
    acts.append(copyBtn, retryBtn);
    meta.appendChild(acts);
    const b = el("div", "bubble");
    row.append(meta, b);
    $("#messages").appendChild(row);
    copyBtn.onclick = () => {
      navigator.clipboard?.writeText(b.innerText).then(() => toast("Copié"));
    };
    retryBtn.onclick = () => { const t = b.innerText; if (t.trim()) sendMessage(t); };
    return b;
  }

  function renderParts(bubble, parts, { track = true } = {}) {
    bubble.innerHTML = "";
    const norm = OC.normalizeParts(parts);
    let has = false;
    for (const p of norm) {
      if (p.kind === "text") {
        has = true;
        const d = el("div", "md"); d.innerHTML = OC.renderMarkdown(p.text); bubble.appendChild(d);
      } else if (p.kind === "reasoning") {
        const det = el("details", "tool reasoning");
        det.appendChild(el("summary", null, `<span class="tool-ico">✳︎</span> Réflexion`));
        const pre = el("pre"); pre.appendChild(el("code", null, OC.escapeHtml(p.text))); det.appendChild(pre);
        bubble.appendChild(det);
        if (track) pushActivity("réflexion", "running");
      } else if (p.kind === "tool") {
        bubble.appendChild(toolCard(p));
        if (track) pushActivity(p.name, p.status || "running");
      }
    }
    if (!has && !bubble.querySelector(".tool")) bubble.appendChild(el("span", "muted", "…"));
    if (track) refreshTodosFrom(parts);
  }

  function toolCard(p) {
    const det = el("details", "tool");
    const badge = p.status === "error" ? " ✗" : p.status === "completed" ? " ✓" : "";
    det.appendChild(el("summary", null, `<span class="tool-ico">🔧</span> ${OC.escapeHtml(p.name)}${badge}`));
    const payload = p.output ?? p.input ?? p.error;
    if (payload) {
      const pre = el("pre"), text = typeof payload === "string" ? payload : JSON.stringify(payload, null, 2);
      pre.appendChild(el("code", null, OC.escapeHtml(text.slice(0, 4000)))); det.appendChild(pre);
    }
    return det;
  }

  function typingBubble() {
    const b = bubbleFor("ai"); b.appendChild(el("span", "typing", "<i></i><i></i><i></i>")); scrollToBottom(true); return b;
  }

  function showEmptyState() {
    const m = $("#messages"); m.innerHTML = "";
    const wrap = el("div", "empty");
    wrap.appendChild(el("div", "brand-mark", "L"));
    wrap.appendChild(el("h2", null, "Ton agent est prêt"));
    wrap.appendChild(el("p", "muted", "Demande une recherche de leads, une tâche, ou ouvre la palette ⌘K."));
    const chips = el("div", "chips");
    ["Trouve 10 leads plombiers à Lyon", "Résume mes derniers leads", "Enrichis ce prospect"].forEach(t => {
      const c = el("button", "chip", t);
      c.onclick = () => { $("#input").value = t; onInput(); $("#input").focus(); };
      chips.appendChild(c);
    });
    wrap.appendChild(chips); m.appendChild(wrap);
  }

  /* ── panneau contexte : activité des outils ──────────── */
  function pushActivity(name, status) {
    const ul = $("#activity");
    if (ul.querySelector(".tiny")) ul.innerHTML = "";
    const li = el("li", "activity-item");
    const dot = el("span", "act-dot " + (status === "error" ? "err" : status === "completed" ? "ok" : "run"));
    const span = el("span", "act-name", OC.escapeHtml(String(name)));
    li.append(dot, span); ul.prepend(li);
    if (ul.children.length > 30) ul.lastChild.remove();
  }

  function refreshTodosFrom(parts) {
    const ul = $("#todos");
    const items = [];
    for (const p of parts || []) {
      const t = p.type === "tool" ? p : null;
      const out = t && (t.output ?? t.state?.output);
      if (out && typeof out === "string") {
        for (const line of out.split("\n")) {
          const m = line.match(/^\s*(?:[-*]|\d+\.)\s+\[([ xX])\]\s+(.+)/);
          if (m) items.push({ done: m[1].toLowerCase() === "x", text: m[2].trim() });
        }
      }
    }
    if (!items.length) { ul.innerHTML = '<li class="muted tiny">Aucune tâche en cours.</li>'; return; }
    ul.innerHTML = "";
    for (const it of items) {
      ul.appendChild(el("li", "todo" + (it.done ? " done" : ""), `${it.done ? "✓" : "○"} ${OC.escapeHtml(it.text)}`));
    }
  }

  /* ── flux SSE ────────────────────────────────────────── */
  function openStream() {
    closeStream();
    S.es = OC.streamEvents(ev => handleEvent(ev));
  }
  function closeStream() { if (S.es) { try { S.es.abort(); } catch (_) {} S.es = null; } }

  function handleEvent(ev) {
    const type = ev.type || "", props = ev.properties || ev.data || {}, live = S.live;
    if (!live) return;
    if (type.startsWith("message.") && props.info && props.info.role === "assistant") {
      if (!live.messageId && props.info.sessionID === S.sessionId) live.messageId = props.info.id;
    }
    const part = props.part;
    if (part && part.sessionID === S.sessionId) {
      if (!live.messageId) live.messageId = part.messageID;
      if (part.messageID && live.messageId && part.messageID !== live.messageId) return;
      live.parts.set(part.id, part);
      const arr = [...live.parts.values()].sort((a, b) => (a.id > b.id ? 1 : -1));
      if (arr.length) { renderParts(live.bubble, arr); scrollToBottom(); }
    }
  }

  /* ── sessions ────────────────────────────────────────── */
  async function loadSessions() {
    try { S.sessions = await OC.listSessions(); renderSessionList(); }
    catch (e) { authErr(e); }
  }
  function renderSessionList(filter) {
    const ul = $("#session-list"); ul.innerHTML = "";
    let list = S.sessions;
    if (filter) list = list.filter(s => (s.title || "").toLowerCase().includes(filter.toLowerCase()));
    if (!list.length) { ul.appendChild(el("li", "s-meta", "Aucune discussion")); return; }
    for (const s of list) {
      const li = el("li", s.id === S.sessionId ? "active" : "");
      li.appendChild(el("span", "s-title", OC.escapeHtml(s.title || "Sans titre")));
      li.appendChild(el("span", "s-meta", OC.fmtDate(s.time?.updated)));
      li.onclick = () => openSession(s.id, s.title);
      ul.appendChild(li);
    }
  }
  async function openSession(id, title) {
    S.sessionId = id; OC.Store.lastSession = id;
    $("#session-title").textContent = title || "Discussion";
    $("#messages").innerHTML = ""; clearContext(); openStream();
    try {
      const msgs = await OC.getMessages(id); $("#messages").innerHTML = "";
      if (!msgs || !msgs.length) showEmptyState();
      else for (const m of msgs) renderParts(bubbleFor(m.info?.role || "assistant"), m.parts, { track: false });
      scrollToBottom(true);
    } catch (e) { authErr(e); }
    renderSessionList();
  }
  async function newSession() {
    try { const s = await OC.createSession(); S.sessions.unshift(s); await openSession(s.id, s.title); }
    catch (e) { authErr(e); }
  }
  function clearContext() {
    $("#activity").innerHTML = '<li class="muted tiny">En attente…</li>';
    $("#todos").innerHTML = '<li class="muted tiny">Aucune tâche en cours.</li>';
  }

  /* ── envoi ───────────────────────────────────────────── */
  async function sendMessage(text) {
    if (!text.trim() || S.sending) return;
    if (!S.sessionId) { await newSession(); if (!S.sessionId) return; }
    if ($("#messages").querySelector(".empty")) $("#messages").innerHTML = "";
    S.lastUserText = text;
    const ub = bubbleFor("user"); ub.innerHTML = OC.renderMarkdown(text); scrollToBottom(true);
    const ab = typingBubble();
    S.live = { bubble: ab, parts: new Map(), messageId: null };
    setSending(true);
    const ctrl = new AbortController(); S.sendCtrl = ctrl;
    try {
      const resp = await OC.sendMessage(S.sessionId, text, OC.Store.agent, { signal: ctrl.signal });
      renderParts(ab, resp.parts || []);
      refreshMeta();
    } catch (e) {
      if (e.name === "AbortError") ab.innerHTML = '<span class="muted">Interrompu.</span>';
      else { ab.innerHTML = `<span class="muted">⚠︎ ${OC.escapeHtml(e.message)}</span>`; authErr(e); }
    } finally { setSending(false); S.live = null; S.sendCtrl = null; scrollToBottom(); }
  }
  async function refreshMeta() {
    try {
      S.sessions = await OC.listSessions();
      const cur = S.sessions.find(s => s.id === S.sessionId);
      if (cur?.title) $("#session-title").textContent = cur.title;
      renderSessionList();
    } catch (_) {}
  }
  function setSending(v) {
    S.sending = v; $("#send").hidden = v; $("#stop").hidden = !v;
  }

  /* ── composer ────────────────────────────────────────── */
  function onInput() {
    const t = $("#input"); t.style.height = "auto";
    t.style.height = Math.min(t.scrollHeight, 320) + "px";
    $("#send").disabled = !t.value.trim();
    const v = t.value;
    if (v.endsWith("/")) openSlashMenu();
    else closeSlashMenu();
  }
  function submit() {
    const t = $("#input"), v = t.value; if (!v.trim()) return;
    t.value = ""; onInput(); sendMessage(v);
  }

  /* ── menu slash (commandes rapides) ──────────────────── */
  const SLASH = [
    { c: "lead", label: "Lancer une recherche de leads", insert: "Trouve 10 leads " },
    { c: "resume", label: "Résumer mes derniers leads", insert: "Résume mes derniers leads" },
    { c: "enrich", label: "Enrichir un prospect", insert: "Enrichis ce prospect : " },
    { c: "plan", label: "Planifier une tâche", insert: "Planifie étape par étape : " },
  ];
  function openSlashMenu() {
    const m = $("#slash-menu"); m.innerHTML = "";
    for (const it of SLASH) {
      const b = el("button", "slash-item", `<b>/${it.c}</b><span class="muted">${it.label}</span>`);
      b.onclick = () => { $("#input").value = it.insert; closeSlashMenu(); $("#input").focus(); onInput(); };
      m.appendChild(b);
    }
    m.hidden = false;
  }
  function closeSlashMenu() { $("#slash-menu").hidden = true; }

  /* ── agents ──────────────────────────────────────────── */
  function renderAgentSelect() {
    const name = OC.Store.agent;
    $("#agent-name").textContent = name;
    $("#agent-chip-name").textContent = name;
    $("#ctx-agent-name").textContent = name;
    $("#ctx-agent-desc").textContent = OC.AGENT_META[name] || "";
  }
  async function loadAgents() { S.agents = await OC.loadAgents(); renderAgentSelect(); }
  function cycleAgent() {
    if (!S.agents.length) return;
    const i = S.agents.indexOf(OC.Store.agent);
    const next = S.agents[(i + 1) % S.agents.length];
    OC.Store.agent = next; renderAgentSelect(); toast("Agent : " + next);
  }

  /* ── palette de commandes ⌘K ─────────────────────────── */
  function paletteItems() {
    const items = [];
    items.push({ label: "Nouvelle discussion", hint: "⌘N", run: newSession });
    items.push({ label: "Passer en version mobile", run: () => { OC.Store.prefUI = "mobile"; location.href = "mobile.html"; } });
    items.push({ label: "Cycle d'agent", run: cycleAgent });
    items.push({ label: "Ouvrir les réglages", run: () => open("settings") });
    for (const s of S.sessions.slice(0, 8)) {
      items.push({ label: s.title || "Sans titre", hint: OC.fmtDate(s.time?.updated), run: () => openSession(s.id, s.title) });
    }
    return items;
  }
  function openPalette() {
    $("#palette-input").value = ""; S.selectedPalette = 0;
    renderPalette(""); open("palette");
    setTimeout(() => $("#palette-input").focus(), 10);
  }
  function renderPalette(q) {
    const ul = $("#palette-list"); ul.innerHTML = "";
    const items = paletteItems().filter(it => !q || it.label.toLowerCase().includes(q.toLowerCase()));
    if (!items.length) { ul.appendChild(el("li", "muted tiny", "Aucun résultat")); return; }
    items.forEach((it, i) => {
      const li = el("li", i === S.selectedPalette ? "sel" : "");
      li.appendChild(el("span", null, it.label));
      if (it.hint) li.appendChild(el("kbd", null, it.hint));
      li.onclick = () => { close("palette"); it.run(); };
      ul.appendChild(li);
    });
    S._paletteItems = items;
  }
  function paletteKey(e) {
    const items = S._paletteItems || [];
    if (e.key === "ArrowDown") { e.preventDefault(); S.selectedPalette = (S.selectedPalette + 1) % items.length; renderPalette($("#palette-input").value); }
    else if (e.key === "ArrowUp") { e.preventDefault(); S.selectedPalette = (S.selectedPalette - 1 + items.length) % items.length; renderPalette($("#palette-input").value); }
    else if (e.key === "Enter") { e.preventDefault(); const it = items[S.selectedPalette]; if (it) { close("palette"); it.run(); } }
    else if (e.key === "Escape") { close("palette"); }
  }

  /* ── overlays ────────────────────────────────────────── */
  const open = id => $("#" + id).hidden = false;
  const close = id => $("#" + id).hidden = true;

  /* ── réglages / thème / connexion ────────────────────── */
  function applyTheme() {
    OC.applyTheme();
    $$("#theme-seg button").forEach(b => b.classList.toggle("on", b.dataset.theme === OC.Store.theme));
  }
  function openSettings() {
    $("#set-base").value = OC.Store.base; $("#set-token").value = OC.Store.token;
    applyTheme(); open("settings");
  }
  function showConnect(msg, cls) {
    $("#app").hidden = true; $("#connect").hidden = false;
    $("#cfg-base").value = OC.Store.base || ""; $("#cfg-token").value = OC.Store.token || "";
    if (msg) { const s = $("#cfg-status"); s.textContent = msg; s.className = "cfg-status " + (cls || ""); }
  }
  function authErr(e) {
    if (e && (e.status === 401 || e.status === 403)) showConnect("Session expirée — reconnecte-toi.", "err");
    else if (e && e.status) toast("Erreur serveur (" + e.status + ")");
  }
  let toastT; function toast(m) { const n = $("#toast"); n.textContent = m; n.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => n.hidden = true, 2000); }

  /* ── raccourcis clavier ──────────────────────────────── */
  function mod(e) { return isMac ? e.metaKey : e.ctrlKey; }
  function onKeydown(e) {
    if (!$("#palette").hidden) { paletteKey(e); return; }
    if (mod(e) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); }
    else if (mod(e) && e.key.toLowerCase() === "n") { e.preventDefault(); newSession(); }
    else if (mod(e) && e.key.toLowerCase() === "b") { e.preventDefault(); toggleSidebar(); }
    else if (mod(e) && e.key.toLowerCase() === "i") { e.preventDefault(); toggleContext(); }
    else if (mod(e) && e.key === "j") { e.preventDefault(); cycleAgent(); }
    else if (e.key === "Escape") { close("settings"); close("palette"); closeSlashMenu(); }
  }
  function toggleSidebar() { $("#sidebar").classList.toggle("collapsed"); }
  function toggleContext() { $("#context").classList.toggle("collapsed"); }

  /* ── câblage ─────────────────────────────────────────── */
  function wire() {
    $("#input").addEventListener("input", onInput);
    $("#input").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    $("#composer").addEventListener("submit", e => { e.preventDefault(); submit(); });
    $("#stop").onclick = () => S.sendCtrl && S.sendCtrl.abort();
    $("#new-chat").onclick = newSession;
    $("#search").addEventListener("input", e => renderSessionList(e.target.value));
    $("#agent-select").onclick = cycleAgent;
    $("#agent-chip").onclick = cycleAgent;
    $("#cmd-open").onclick = openPalette;
    $("#toggle-sidebar").onclick = toggleSidebar;
    $("#toggle-context").onclick = toggleContext;
    $("#go-mobile").onclick = () => { OC.Store.prefUI = "mobile"; location.href = "mobile.html"; };
    $("#open-settings").onclick = openSettings;
    $("#palette-input").addEventListener("input", e => { S.selectedPalette = 0; renderPalette(e.target.value); });
    $("#palette-input").addEventListener("keydown", paletteKey);
    $$("[data-close]").forEach(n => n.onclick = () => close(n.dataset.close));
    $$("#theme-seg button").forEach(b => b.onclick = () => { OC.Store.theme = b.dataset.theme; applyTheme(); });
    $("#set-save").onclick = () => { OC.Store.base = $("#set-base").value.trim(); OC.Store.token = $("#set-token").value.trim(); close("settings"); toast("Enregistré"); boot(); };
    $("#set-logout").onclick = () => { OC.Store.token = ""; close("settings"); showConnect(); };
    $("#cfg-save").onclick = async () => {
      OC.Store.base = $("#cfg-base").value.trim(); OC.Store.token = $("#cfg-token").value.trim();
      const s = $("#cfg-status"); s.textContent = "Connexion…"; s.className = "cfg-status";
      if (await OC.ping()) { $("#connect").hidden = true; startApp(); }
      else showConnect("Connexion impossible (adresse ou token invalide).", "err");
    };
    document.addEventListener("keydown", onKeydown);
  }

  /* ── démarrage ───────────────────────────────────────── */
  async function startApp() {
    $("#app").hidden = false; renderAgentSelect();
    await loadAgents(); await loadSessions();
    const last = OC.Store.lastSession;
    if (last && S.sessions.some(s => s.id === last)) openSession(last, S.sessions.find(s => s.id === last).title);
    else if (S.sessions.length) openSession(S.sessions[0].id, S.sessions[0].title);
    else showEmptyState();
  }
  async function boot() { applyTheme(); if (await OC.ping()) { $("#connect").hidden = true; startApp(); } else showConnect(); }

  document.addEventListener("DOMContentLoaded", () => { wire(); applyTheme(); onInput(); boot(); });
})();
