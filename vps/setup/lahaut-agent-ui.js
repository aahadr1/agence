(function () {
  "use strict";

  var BRAND = "LaHaut Agent";
  var LOGO = "/__lahaut-agent/logo.png";
  var WORKSPACE = "/opt/lahaut-workspace";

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
:root { color-scheme: dark; }

html, body {
  background: #090a0c;
}

.la-brand-badge {
  position: fixed;
  top: 10px;
  left: 14px;
  z-index: 9999;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border: 1px solid rgba(255,255,255,.12);
  border-radius: 6px;
  background: rgba(12,14,17,.85);
  backdrop-filter: blur(12px);
  pointer-events: none;
}

.la-brand-badge img {
  width: 16px;
  height: 16px;
  object-fit: contain;
}

.la-hint {
  position: fixed;
  bottom: 14px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 9998;
  max-width: min(520px, calc(100vw - 32px));
  padding: 8px 14px;
  border: 1px solid rgba(255,255,255,.10);
  border-radius: 8px;
  background: rgba(13,15,18,.92);
  color: #8e949d;
  font: 12px/1.4 Inter, ui-sans-serif, system-ui, sans-serif;
  text-align: center;
  pointer-events: none;
  opacity: 0;
  transition: opacity .2s ease;
}

.la-hint[data-visible="true"] { opacity: 1; }

.la-hint strong { color: #b9ff66; font-weight: 600; }
`;
    document.head.appendChild(style);
  }

  function setBrand() {
    document.title = document.title.replace(/OpenCode|open code/gi, BRAND);
    if (!document.title || document.title === BRAND) document.title = BRAND;

    var icon =
      document.querySelector('link[rel="icon"], link[rel="shortcut icon"]') ||
      document.createElement("link");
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

  function showWorkspaceHint() {
    var hint = document.querySelector(".la-hint");
    if (!hint) {
      hint = document.createElement("div");
      hint.className = "la-hint";
      hint.innerHTML =
        'Projet agent : <strong>' + WORKSPACE + '</strong> — agent <strong>lahaut</strong>';
      document.body.appendChild(hint);
    }

    var onHome = /Projets recents|Projets récents|Ouvrir un projet|Open project|Recent/i.test(
      (document.body.innerText || "").replace(/\s+/g, " ")
    );
    var inChat = !!document.querySelector("textarea, [contenteditable='true']");
    hint.setAttribute("data-visible", onHome && !inChat ? "true" : "false");
  }

  function tick() {
    css();
    setBrand();
    showWorkspaceHint();
  }

  ready(function () {
    tick();
    var timer = 0;
    var observer = new MutationObserver(function () {
      window.clearTimeout(timer);
      timer = window.setTimeout(tick, 200);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
})();
