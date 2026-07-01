/* ============================================================
   LaHaut Agent — mobile.js  (interface tactile, une colonne)
   S'appuie sur core.js (window.OC).
   ============================================================ */
"use strict";
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const el = (t, c, h) => { const n = document.createElement(t); if (c) n.className = c; if (h != null) n.innerHTML = h; return n; };

  const S = { sessions: [], sessionId: null, agents: [], sending: false, es: null, live: null, sendCtrl: null, lastUserText: "" };
  const messagesEl = () => $("#messages");

  /* ── scroll ──────────────────────────────────────────── */
  function scrollToBottom(force) {
    const m = messagesEl();
    if (force || m.scrollHeight - m.scrollTop - m.clientHeight < 160) m.scrollTop = m.scrollHeight;
  }

  /* ── rendu message ───────────────────────────────────── */
  function bubbleFor(role) {
    const row = el("div", "msg " + (role === "user" ? "user" : "ai"));
    const b = el("div", "bubble"); row.appendChild(b); messagesEl().appendChild(row);
    // appui long → actions
    let timer;
    b.addEventListener("touchstart", () => { timer = setTimeout(() => openMsgActions(b, role), 480); }, { passive: true });
    b.addEventListener("touchend", () => clearTimeout(timer));
    b.addEventListener("touchmove", () => clearTimeout(timer), { passive: true });
    return b;
  }

  function renderParts(bubble, parts) {
    bubble.innerHTML = "";
    const norm = OC.normalizeParts(parts);
    let has = false;
    for (const p of norm) {
      if (p.kind === "text") { has = true; const d = el("div", "md"); d.innerHTML = OC.renderMarkdown(p.text); bubble.appendChild(d); }
      else if (p.kind === "reasoning") {
        const det = el("details", "tool");
        det.appendChild(el("summary", null, `<span class="tool-ico">✳︎</span> Réflexion`));
        const pre = el("pre"); pre.appendChild(el("code", null, OC.escapeHtml(p.text))); det.appendChild(pre);
        bubble.appendChild(det);
      } else if (p.kind === "tool") {
        bubble.appendChild(toolCard(p));
      }
    }
    if (!has && !bubble.querySelector(".tool")) bubble.appendChild(el("span", "muted", "…"));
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
    const m = messagesEl(); m.innerHTML = "";
    const wrap = el("div", "empty");
    wrap.appendChild(el("div", "brand-mark", "L"));
    wrap.appendChild(el("h2", null, "Ton agent est prêt"));
    wrap.appendChild(el("p", "muted", "Pose une question, lance une recherche de leads, ou demande une tâche."));
    const chips = el("div", "chips");
    ["Trouve 10 leads plombiers à Lyon", "Résume mes derniers leads", "Enrichis ce prospect"].forEach(t => {
      const c = el("button", "chip", t);
      c.onclick = () => { $("#input").value = t; onInput(); $("#input").focus(); };
      chips.appendChild(c);
    });
    wrap.appendChild(chips); m.appendChild(wrap);
  }

  /* ── actions message (copier / relancer) ─────────────── */
  let actionTarget = null;
  function openMsgActions(bubble, role) {
    actionTarget = { bubble, role };
    if (navigator.vibrate) navigator.vibrate(8);
    $("#act-retry").style.display = role === "user" ? "" : "none";
    open("msg-sheet");
  }
  function wireMsgActions() {
    $("#act-copy").onclick = () => {
      const txt = actionTarget?.bubble?.innerText || "";
      navigator.clipboard?.writeText(txt).then(() => toast("Copié")); close("msg-sheet");
    };
    $("#act-retry").onclick = () => { close("msg-sheet"); if (actionTarget?.role === "user") sendMessage(actionTarget.bubble.innerText); };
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
      li.onclick = () => { close("drawer"); openSession(s.id, s.title); };
      ul.appendChild(li);
    }
  }
  async function openSession(id, title) {
    S.sessionId = id; OC.Store.lastSession = id;
    $("#session-title").textContent = title || "Discussion";
    messagesEl().innerHTML = ""; openStream();
    try {
      const msgs = await OC.getMessages(id); messagesEl().innerHTML = "";
      if (!msgs || !msgs.length) showEmptyState();
      else for (const m of msgs) renderParts(bubbleFor(m.info?.role || "assistant"), m.parts);
      scrollToBottom(true);
    } catch (e) { authErr(e); }
    renderSessionList();
  }
  async function newSession() {
    try { const s = await OC.createSession(); S.sessions.unshift(s); close("drawer"); await openSession(s.id, s.title); }
    catch (e) { authErr(e); }
  }

  /* ── envoi ───────────────────────────────────────────── */
  async function sendMessage(text) {
    if (!text.trim() || S.sending) return;
    if (!S.sessionId) { await newSession(); if (!S.sessionId) return; }
    if (messagesEl().querySelector(".empty")) messagesEl().innerHTML = "";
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
  function setSending(v) { S.sending = v; $("#btn-send").hidden = v; $("#btn-stop").hidden = !v; }

  /* ── composer ────────────────────────────────────────── */
  function onInput() {
    const t = $("#input"); t.style.height = "auto";
    t.style.height = Math.min(t.scrollHeight, window.innerHeight * 0.4) + "px";
    $("#btn-send").disabled = !t.value.trim();
  }
  function submit() {
    const t = $("#input"), v = t.value; if (!v.trim()) return;
    t.value = ""; onInput(); sendMessage(v);
  }

  /* ── agents ──────────────────────────────────────────── */
  function renderAgents() {
    const ul = $("#agent-list"); ul.innerHTML = "";
    for (const name of S.agents) {
      const li = el("li", name === OC.Store.agent ? "active" : "");
      li.appendChild(el("div", "a-ico", "◆"));
      const box = el("div");
      box.appendChild(el("div", "a-name", name));
      box.appendChild(el("div", "a-desc", OC.AGENT_META[name] || ""));
      li.appendChild(box);
      li.onclick = () => { OC.Store.agent = name; $("#agent-pill").textContent = name; renderAgents(); close("agent-sheet"); toast("Agent : " + name); };
      ul.appendChild(li);
    }
  }
  async function loadAgents() { S.agents = await OC.loadAgents(); renderAgents(); }

  /* ── overlays ────────────────────────────────────────── */
  const open = id => $("#" + id).hidden = false;
  const close = id => $("#" + id).hidden = true;

  /* ── réglages / thème / connexion ────────────────────── */
  function applyTheme() {
    OC.applyTheme();
    $$("#theme-seg button").forEach(b => b.classList.toggle("on", b.dataset.theme === OC.Store.theme));
  }
  function openSettings() { $("#set-base").value = OC.Store.base; $("#set-token").value = OC.Store.token; applyTheme(); open("settings-sheet"); }
  function showConnect(msg, cls) {
    $("#app").hidden = true; $("#connect").hidden = false;
    $("#cfg-base").value = OC.Store.base || ""; $("#cfg-token").value = OC.Store.token || "";
    if (msg) { const s = $("#cfg-status"); s.textContent = msg; s.className = "cfg-status " + (cls || ""); }
  }
  function authErr(e) {
    if (e && (e.status === 401 || e.status === 403)) showConnect("Session expirée — reconnecte-toi.", "err");
    else if (e && e.status) toast("Erreur serveur (" + e.status + ")");
  }
  let toastT; function toast(m) { const n = $("#toast"); n.textContent = m; n.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => n.hidden = true, 2200); }

  /* ── câblage ─────────────────────────────────────────── */
  function wire() {
    $("#input").addEventListener("input", onInput);
    $("#input").addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
    $("#composer").addEventListener("submit", e => { e.preventDefault(); submit(); });
    $("#btn-stop").onclick = () => S.sendCtrl && S.sendCtrl.abort();
    $("#btn-menu").onclick = () => { renderSessionList(); open("drawer"); };
    $("#btn-new").onclick = newSession; $("#drawer-new").onclick = newSession;
    $("#btn-agent").onclick = () => { renderAgents(); open("agent-sheet"); };
    $("#btn-settings").onclick = () => { close("drawer"); openSettings(); };
    $("#btn-desktop").onclick = () => { OC.Store.prefUI = "desktop"; location.href = "desktop.html"; };
    $("#session-search").addEventListener("input", e => renderSessionList(e.target.value));
    $$("[data-close]").forEach(n => n.onclick = () => close(n.dataset.close));
    $$("#theme-seg button").forEach(b => b.onclick = () => { OC.Store.theme = b.dataset.theme; applyTheme(); });
    $("#set-save").onclick = () => { OC.Store.base = $("#set-base").value.trim(); OC.Store.token = $("#set-token").value.trim(); close("settings-sheet"); toast("Enregistré"); boot(); };
    $("#set-logout").onclick = () => { OC.Store.token = ""; close("settings-sheet"); showConnect(); };
    $("#cfg-save").onclick = async () => {
      OC.Store.base = $("#cfg-base").value.trim(); OC.Store.token = $("#cfg-token").value.trim();
      const s = $("#cfg-status"); s.textContent = "Connexion…"; s.className = "cfg-status";
      if (await OC.ping()) { $("#connect").hidden = true; startApp(); }
      else showConnect("Connexion impossible (adresse ou token invalide).", "err");
    };
    const m = messagesEl(), fab = $("#scroll-bottom");
    m.addEventListener("scroll", () => fab.hidden = m.scrollHeight - m.scrollTop - m.clientHeight < 400);
    fab.querySelector("button").onclick = () => scrollToBottom(true);
    wireMsgActions();
  }

  /* ── démarrage ───────────────────────────────────────── */
  async function startApp() {
    $("#app").hidden = false; $("#agent-pill").textContent = OC.Store.agent;
    await loadAgents(); await loadSessions();
    const last = OC.Store.lastSession;
    if (last && S.sessions.some(s => s.id === last)) openSession(last, S.sessions.find(s => s.id === last).title);
    else if (S.sessions.length) openSession(S.sessions[0].id, S.sessions[0].title);
    else showEmptyState();
  }
  async function boot() { applyTheme(); if (await OC.ping()) { $("#connect").hidden = true; startApp(); } else showConnect(); }

  document.addEventListener("DOMContentLoaded", () => { wire(); applyTheme(); onInput(); boot(); });
})();
