(function () {
  "use strict";

  var BRAND = "LaHaut Agent";
  var LOGO = "/__lahaut-agent/logo.png";
  var FILE_KEY = "lahaut-agent:queued-file";
  var lastHomeSignature = "";
  var observerTimer = 0;

  function ready(fn) {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", fn, { once: true });
      return;
    }
    fn();
  }

  function css() {
    if (document.getElementById("lahaut-agent-style")) return;

    var style = document.createElement("style");
    style.id = "lahaut-agent-style";
    style.textContent = `
:root {
  color-scheme: dark;
  --la-bg: #090a0c;
  --la-surface: #111318;
  --la-surface-soft: #171a20;
  --la-border: rgba(255,255,255,.10);
  --la-border-strong: rgba(255,255,255,.18);
  --la-text: #f5f2eb;
  --la-muted: #8e949d;
  --la-soft: #cdd1d6;
  --la-green: #b9ff66;
  --la-blue: #8fb2ff;
  --la-orange: #ffb36d;
  --la-radius: 8px;
}

html, body {
  background: #090a0c !important;
  color: var(--la-text) !important;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif !important;
  letter-spacing: 0 !important;
}

body > div,
body > div > div,
main,
header,
nav,
[data-theme],
[class~="bg-background-base"],
[class~="bg-background-weak-base"],
[class~="bg-background-panel-base"],
[class*="app"],
[class*="layout"] {
  background-color: #090a0c !important;
  color: var(--la-text) !important;
}

header {
  border-bottom: 1px solid rgba(255,255,255,.08) !important;
}

nav [class~="bg-background-base"],
nav [class~="bg-background-weak-base"],
nav [class~="bg-background-panel-base"] {
  background-color: #0b0c0f !important;
}

nav button,
header button,
header a,
nav a {
  color: var(--la-muted) !important;
}

nav button:hover,
header button:hover,
header a:hover,
nav a:hover {
  background: rgba(255,255,255,.06) !important;
  color: var(--la-text) !important;
}

svg {
  color: currentColor !important;
}

body::before {
  content: "";
  position: fixed;
  inset: 0;
  z-index: 0;
  pointer-events: none;
  background:
    linear-gradient(180deg, rgba(255,255,255,.035), transparent 24rem),
    linear-gradient(rgba(255,255,255,.026) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255,255,255,.018) 1px, transparent 1px);
  background-size: auto, 56px 56px, 56px 56px;
  mask-image: linear-gradient(to bottom, rgba(0,0,0,.65), transparent 78%);
}

body > * {
  position: relative;
}

*, *::before, *::after {
  border-color: var(--la-border) !important;
  letter-spacing: 0 !important;
}

button, input, textarea, select, [role="button"] {
  border-radius: var(--la-radius) !important;
}

button, [role="button"], a {
  transition: background .15s ease, border-color .15s ease, color .15s ease, opacity .15s ease, transform .15s ease !important;
}

button:hover, [role="button"]:hover, a:hover {
  border-color: var(--la-border-strong) !important;
}

input, textarea, [contenteditable="true"] {
  background: rgba(255,255,255,.04) !important;
  color: var(--la-text) !important;
  outline-color: var(--la-blue) !important;
}

img[src*="opencode"], img[alt*="opencode" i], img[alt*="open code" i] {
  opacity: 0 !important;
}

.la-brand-badge {
  position: fixed;
  top: 12px;
  left: 18px;
  z-index: 2147483200;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid rgba(255,255,255,.12);
  border-radius: 7px;
  background: rgba(12,14,17,.78);
  backdrop-filter: blur(16px);
}

.la-brand-badge img {
  width: 18px;
  height: 18px;
  object-fit: contain;
}

.la-start {
  position: fixed;
  inset: 40px 24px 28px 76px;
  z-index: 2147482500;
  display: none;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.la-start[data-visible="true"] {
  display: flex;
  background:
    radial-gradient(circle at 38% 35%, rgba(255,255,255,.045), transparent 24rem),
    #090a0c;
  box-shadow: inset 1px 0 0 rgba(255,255,255,.08);
}

.la-start-card {
  width: min(780px, calc(100vw - 120px));
  pointer-events: auto;
  display: grid;
  grid-template-columns: 1fr;
  gap: 28px;
  color: var(--la-text);
}

.la-hero {
  display: grid;
  grid-template-columns: 74px 1fr;
  gap: 20px;
  align-items: center;
}

.la-hero-mark {
  width: 74px;
  height: 74px;
  display: grid;
  place-items: center;
  border: 1px solid rgba(255,255,255,.12);
  border-radius: 12px;
  background: linear-gradient(180deg, rgba(255,255,255,.075), rgba(255,255,255,.025));
  box-shadow: 0 24px 90px rgba(0,0,0,.35);
}

.la-hero-mark img {
  width: 46px;
  height: 46px;
  object-fit: contain;
}

.la-title {
  margin: 0;
  color: var(--la-text);
  font-size: 72px;
  line-height: .9;
  font-weight: 680;
}

.la-title em {
  font-family: Georgia, "Times New Roman", serif;
  font-weight: 400;
  font-style: italic;
  color: #dfe2e3;
}

.la-status {
  margin-top: 13px;
  display: inline-flex;
  align-items: center;
  gap: 9px;
  color: var(--la-muted);
  font-size: 13px;
}

.la-status::before {
  content: "";
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #19c45c;
  box-shadow: 0 0 24px rgba(25,196,92,.70);
}

.la-actions {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.la-action {
  min-height: 76px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  border: 1px solid rgba(255,255,255,.10);
  background: rgba(255,255,255,.035);
  color: var(--la-text);
  cursor: pointer;
  text-align: left;
}

.la-action:hover {
  background: rgba(255,255,255,.062);
  transform: translateY(-1px);
}

.la-action strong {
  font-size: 14px;
  font-weight: 610;
}

.la-action span {
  color: var(--la-muted);
  font-size: 11px;
}

.la-recent-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
  color: var(--la-muted);
  font-size: 11px;
  text-transform: uppercase;
}

.la-recent {
  display: grid;
  gap: 7px;
}

.la-project {
  min-height: 43px;
  padding: 10px 12px;
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 12px;
  border: 1px solid rgba(255,255,255,.08);
  background: rgba(255,255,255,.026);
  color: var(--la-soft);
  cursor: pointer;
}

.la-project:hover {
  background: rgba(255,255,255,.055);
}

.la-project code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: inherit;
  font-family: "SFMono-Regular", "SF Mono", ui-monospace, Menlo, monospace;
  font-size: 13px;
}

.la-project span {
  color: var(--la-muted);
  font-size: 11px;
}

.la-file-input {
  position: fixed;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.la-toast {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 2147483300;
  max-width: min(360px, calc(100vw - 36px));
  padding: 10px 12px;
  border: 1px solid rgba(255,255,255,.12);
  border-radius: 8px;
  background: rgba(13,15,18,.92);
  color: var(--la-soft);
  font-size: 12px;
  box-shadow: 0 18px 60px rgba(0,0,0,.42);
}

@media (max-width: 760px) {
  .la-start { inset: 64px 14px 20px 70px; align-items: flex-start; padding-top: 30px; }
  .la-start-card { width: 100%; gap: 20px; }
  .la-hero { grid-template-columns: 52px 1fr; gap: 14px; }
  .la-hero-mark { width: 52px; height: 52px; }
  .la-hero-mark img { width: 32px; height: 32px; }
  .la-title { font-size: 42px; }
  .la-actions { grid-template-columns: 1fr; }
}
`;
    document.head.appendChild(style);
  }

  function setBrand() {
    document.title = document.title.replace(/OpenCode|open code/gi, BRAND);
    if (!document.title || document.title === BRAND) document.title = BRAND;

    var icon = document.querySelector('link[rel="icon"], link[rel="shortcut icon"]') || document.createElement("link");
    icon.rel = "icon";
    icon.href = LOGO;
    document.head.appendChild(icon);

    if (!document.querySelector(".la-brand-badge")) {
      var badge = document.createElement("div");
      badge.className = "la-brand-badge";
      badge.title = BRAND;
      badge.innerHTML = '<img src="' + LOGO + '" alt="' + BRAND + '">';
      document.body.appendChild(badge);
    }
  }

  function visibleText() {
    return (document.body && document.body.innerText ? document.body.innerText : "").replace(/\s+/g, " ").trim();
  }

  function isHome() {
    var text = visibleText();
    if (!text) return false;
    if (document.querySelector("textarea, [contenteditable='true']")) return false;
    return /Projets recents|Projets récents|Ouvrir un projet|Open project|Recent/i.test(text);
  }

  function nativeClickByText(pattern) {
    var primary = Array.prototype.slice.call(document.querySelectorAll("button, [role='button'], a"));
    var secondary = Array.prototype.slice.call(document.querySelectorAll("div, li")).filter(function (node) {
      return window.getComputedStyle(node).cursor === "pointer";
    });
    var nodes = primary.concat(secondary);
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      if (node.closest(".la-start, .la-toast, .la-brand-badge")) continue;
      var text = (node.innerText || node.textContent || "").trim();
      if (!text || !pattern.test(text)) continue;
      var target = node.closest("button, [role='button'], a") || node;
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      return true;
    }
    return false;
  }

  function clickProject(path) {
    var escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return nativeClickByText(new RegExp(escaped));
  }

  function openProject() {
    if (!nativeClickByText(/Ouvrir un projet|Open project/i)) {
      toast("Ouvrir");
    }
  }

  function newSession() {
    if (!nativeClickByText(/^\+|New|Nouveau/i)) {
      nativeClickByText(/Ouvrir un projet|Open project/i);
    }
  }

  function fileInput() {
    var input = document.querySelector(".la-file-input");
    if (input) return input;

    input = document.createElement("input");
    input.type = "file";
    input.className = "la-file-input";
    input.addEventListener("change", function () {
      var file = input.files && input.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        var content = String(reader.result || "").slice(0, 120000);
        try {
          window.localStorage.setItem(FILE_KEY, JSON.stringify({
            name: file.name,
            type: file.type || "text/plain",
            content: content
          }));
        } catch (error) {}
        toast("Fichier prêt : " + file.name);
        injectQueuedFile();
      };
      reader.readAsText(file);
    });
    document.body.appendChild(input);
    return input;
  }

  function chooseFile() {
    fileInput().click();
  }

  function injectQueuedFile() {
    var raw;
    try {
      raw = window.localStorage.getItem(FILE_KEY);
    } catch (error) {
      return;
    }
    if (!raw) return;

    var data;
    try {
      data = JSON.parse(raw);
    } catch (error) {
      return;
    }

    var input = document.querySelector("textarea, [contenteditable='true']");
    if (!input || !data || !data.content) return;

    var payload = "\\n\\nFichier local: " + data.name + "\\n```\\n" + data.content + "\\n```";
    if (input.tagName === "TEXTAREA") {
      input.value = (input.value || "") + payload;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      input.textContent = (input.textContent || "") + payload;
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: payload }));
    }

    try {
      window.localStorage.removeItem(FILE_KEY);
    } catch (error) {}
    toast("Fichier ajouté");
  }

  function toast(message) {
    var old = document.querySelector(".la-toast");
    if (old) old.remove();
    var el = document.createElement("div");
    el.className = "la-toast";
    el.textContent = message;
    document.body.appendChild(el);
    window.setTimeout(function () {
      if (el.parentNode) el.remove();
    }, 2600);
  }

  function extractProjects() {
    var text = visibleText();
    var matches = text.match(/(?:\/opt\/lahaut-workspace|\/var\/www\/agence|\/opt\/lahaut-agent|\/)(?=\s|il y a|$)/g) || [];
    var seen = {};
    return matches.filter(function (path) {
      if (seen[path]) return false;
      seen[path] = true;
      return true;
    }).slice(0, 5);
  }

  function renderHome() {
    var shell = document.querySelector(".la-start");
    if (!shell) {
      shell = document.createElement("div");
      shell.className = "la-start";
      shell.innerHTML = [
        '<div class="la-start-card">',
        '  <div class="la-hero">',
        '    <div class="la-hero-mark"><img src="' + LOGO + '" alt="' + BRAND + '"></div>',
        '    <div>',
        '      <h1 class="la-title">LaHaut <em>Agent</em></h1>',
        '      <div class="la-status">lahautagent.lahautagency.fr</div>',
        '    </div>',
        '  </div>',
        '  <div class="la-actions">',
        '    <button class="la-action" data-la-action="open" title="Choisir un dossier sur le serveur"><strong>Ouvrir</strong><span>Serveur</span></button>',
        '    <button class="la-action" data-la-action="file" title="Importer un fichier local dans le prochain message"><strong>Fichier</strong><span>Ordinateur</span></button>',
        '    <button class="la-action" data-la-action="new" title="Créer une nouvelle session"><strong>Nouveau</strong><span>Session</span></button>',
        '  </div>',
        '  <div>',
        '    <div class="la-recent-head"><span>Récents</span><span>Entrée pour ouvrir</span></div>',
        '    <div class="la-recent"></div>',
        '  </div>',
        '</div>'
      ].join("");
      shell.addEventListener("click", function (event) {
        var action = event.target.closest("[data-la-action]");
        if (!action) return;
        var name = action.getAttribute("data-la-action");
        if (name === "open") openProject();
        if (name === "file") chooseFile();
        if (name === "new") newSession();
        if (name === "project") clickProject(action.getAttribute("data-path") || "");
      });
      document.body.appendChild(shell);
    }

    var projects = extractProjects();
    var signature = projects.join("|");
    if (signature !== lastHomeSignature) {
      lastHomeSignature = signature;
      var list = shell.querySelector(".la-recent");
      list.innerHTML = projects.length
        ? projects.map(function (path) {
            var accent = path === "/opt/lahaut-workspace" ? "Agent" : path === "/opt/lahaut-agent" ? "OpenCode" : path === "/var/www/agence" ? "App" : "Root";
            return '<button class="la-project" data-la-action="project" data-path="' + path.replace(/"/g, "&quot;") + '" title="Ouvrir ' + path.replace(/"/g, "&quot;") + '"><code>' + path + '</code><span>' + accent + '</span></button>';
          }).join("")
        : '<button class="la-project" data-la-action="open" title="Choisir un dossier"><code>Choisir un projet</code><span>Ouvrir</span></button>';
    }

    shell.setAttribute("data-visible", isHome() ? "true" : "false");
  }

  function tooltips() {
    var items = Array.prototype.slice.call(document.querySelectorAll("button, [role='button'], a"));
    items.forEach(function (el) {
      if (el.title) return;
      var label = el.getAttribute("aria-label") || (el.innerText || "").trim();
      if (!label || label.length > 40) return;
      el.title = label.replace(/OpenCode/gi, BRAND);
    });
  }

  function tick() {
    css();
    setBrand();
    renderHome();
    tooltips();
    injectQueuedFile();
  }

  ready(function () {
    tick();
    var observer = new MutationObserver(function () {
      window.clearTimeout(observerTimer);
      observerTimer = window.setTimeout(tick, 120);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
})();
