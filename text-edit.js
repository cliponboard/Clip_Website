/* text-edit.js — edit the site's texts directly on the page.
 *
 * In the editor (where window.omelette.writeFile exists) a small "Edit text"
 * button appears bottom-left. Turn it on, click any text, type, then turn it
 * off. Edits are saved in a .text-slots.state.json file next to the page and
 * re-applied on every load (also for visitors). Nothing changes on screen
 * until a text has actually been edited.
 */
(() => {
  'use strict';
  const STATE_FILE = '.text-slots.state.json';
  const INLINE = new Set(['B', 'I', 'STRONG', 'EM', 'U', 'BR', 'SUP', 'SUB', 'SPAN', 'FONT', 'SMALL', 'MARK']);
  const KEEP = new Set(['B', 'I', 'STRONG', 'EM', 'U', 'BR', 'SUP', 'SUB']);
  const NO_TAG = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'SVG', 'IMAGE-SLOT', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A', 'VIDEO', 'IFRAME', 'HEAD', 'HELMET', 'NOSCRIPT', 'OPTION']);
  const NO_ANCESTOR = 'script,style,template,svg,image-slot,header,nav,#header-bar,#tx-ui,[data-tx-skip],[aria-hidden="true"],#clip-lightbox';

  let store = {};
  let loaded = false;
  let editing = false;
  let saving = false;
  let dirty = false;
  let applying = false;
  let scanQueued = false;

  const hasWrite = () => !!(window.omelette && window.omelette.writeFile);

  // ── storage ──────────────────────────────────────────────────────────
  function load() {
    return fetch(STATE_FILE)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j && typeof j === 'object') store = Object.assign({}, j, store); })
      .catch(() => {})
      .then(() => { loaded = true; queueScan(); });
  }
  function save() {
    if (!loaded || !hasWrite()) return;
    if (saving) { dirty = true; return; }
    saving = true;
    let p;
    try { p = Promise.resolve(window.omelette.writeFile(STATE_FILE, JSON.stringify(store))); } catch (e) { p = Promise.resolve(); }
    p.catch(() => {}).then(() => { saving = false; if (dirty) { dirty = false; save(); } });
  }

  // ── helpers ──────────────────────────────────────────────────────────
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }
  function scopeOf(el) {
    const a = el.closest('[data-txid]');
    if (a) return a.getAttribute('data-txid');
    if (el.closest('footer')) return 'g';
    // Saved text edits are keyed by the old #page names; the site supplies them now that addresses are clean.
    return 'p' + (typeof window.__clipScope === 'function' ? window.__clipScope() : (location.hash || '#work'));
  }
  function isCandidate(el) {
    if (NO_TAG.has(el.tagName.toUpperCase())) return false;
    if (el.closest(NO_ANCESTOR)) return false;
    let hasText = false;
    for (const n of el.childNodes) {
      if (n.nodeType === 3) { if (n.nodeValue.trim()) hasText = true; }
      else if (n.nodeType === 1) { if (!INLINE.has(n.tagName.toUpperCase())) return false; }
    }
    return hasText;
  }
  function sanitize(html) {
    const box = document.createElement('div');
    box.innerHTML = html;
    // Chrome wraps new lines in <div>/<p>: turn them into line breaks.
    box.querySelectorAll('div,p').forEach((d) => {
      const br = document.createElement('br');
      d.parentNode.insertBefore(br, d);
      while (d.firstChild) d.parentNode.insertBefore(d.firstChild, d);
      d.remove();
    });
    const walk = (node) => {
      [...node.childNodes].forEach((c) => {
        if (c.nodeType === 3) return;
        if (c.nodeType !== 1) { c.remove(); return; }
        if (!KEEP.has(c.tagName.toUpperCase())) {
          while (c.firstChild) node.insertBefore(c.firstChild, c);
          c.remove();
          return;
        }
        [...c.attributes].forEach((a) => c.removeAttribute(a.name));
        walk(c);
      });
    };
    walk(box);
    return box.innerHTML.replace(/^(<br>)+|(<br>)+$/g, '');
  }

  // ── scan / apply ─────────────────────────────────────────────────────
  function scan() {
    scanQueued = false;
    if (applying) return;
    applying = true;
    try {
      const counts = {};
      const root = document.body;
      if (!root) return;
      const all = root.querySelectorAll('h1,h2,h3,h4,h5,h6,p,div,span,figcaption,li,dt,dd,td,th,blockquote');
      for (const el of all) {
        if (!isCandidate(el)) {
          if (el._txOn) { el.removeAttribute('contenteditable'); el.removeAttribute('data-tx'); el._txOn = false; }
          continue;
        }
        const cur = el.innerHTML;
        const focused = document.activeElement === el;
        if (el._txLast === undefined || (cur !== el._txLast && !focused)) {
          el._txH = hash(norm(el.textContent));
          el._txOrig = cur;
        }
        const base = scopeOf(el) + '|' + el._txH;
        counts[base] = (counts[base] || 0) + 1;
        const key = base + '|' + counts[base];
        el._txKey = key;
        if (!focused && loaded && Object.prototype.hasOwnProperty.call(store, key) && store[key] !== el.innerHTML) {
          setHTML(el, store[key]);
        }
        el._txLast = el.innerHTML;
        if (editing) {
          if (!el._txOn) { el.setAttribute('contenteditable', 'true'); el.setAttribute('data-tx', ''); el.setAttribute('spellcheck', 'false'); el._txOn = true; }
        } else if (el._txOn) {
          el.removeAttribute('contenteditable'); el.removeAttribute('data-tx'); el._txOn = false;
        }
      }
    } catch (e) { /* never break the page */ }
    applying = false;
  }
  function setHTML(el, html) {
    const tmp = document.createElement('div');
    tmp.innerHTML = html;
    const onlyText = [...tmp.childNodes].every((n) => n.nodeType === 3);
    if (onlyText && el.childNodes.length === 1 && el.firstChild.nodeType === 3) {
      el.firstChild.nodeValue = tmp.textContent; // keep the same text node
    } else {
      el.innerHTML = html;
    }
  }
  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    requestAnimationFrame(scan);
  }

  // ── editing ──────────────────────────────────────────────────────────
  let timers = new WeakMap();
  function commit(el) {
    if (!el._txKey) return;
    let html = sanitize(el.innerHTML);
    if (!html.replace(/<br>/g, '').trim()) {
      delete store[el._txKey];
      setHTML(el, el._txOrig || '');
    } else if (html === sanitize(el._txOrig || '')) {
      delete store[el._txKey];
    } else {
      store[el._txKey] = html;
    }
    el._txLast = el.innerHTML;
    save();
  }
  document.addEventListener('input', (e) => {
    if (!editing) return;
    const el = e.target && e.target.closest && e.target.closest('[data-tx]');
    if (!el) return;
    // Only remember the in-progress text; the save happens when you leave the field.
    el._txLast = el.innerHTML;
  }, true);
  document.addEventListener('focusout', (e) => {
    if (!editing) return;
    const el = e.target && e.target.closest && e.target.closest('[data-tx]');
    if (el) { clearTimeout(timers.get(el)); commit(el); }
  }, true);
  document.addEventListener('keydown', (e) => {
    if (!editing) return;
    const el = e.target && e.target.closest && e.target.closest('[data-tx]');
    if (!el) return;
    if (e.key === 'Enter') { e.preventDefault(); document.execCommand('insertLineBreak'); }
    else if (e.key === ' ' || e.key === 'Spacebar') { e.stopPropagation(); }
  }, true);
  document.addEventListener('paste', (e) => {
    if (!editing) return;
    const el = e.target && e.target.closest && e.target.closest('[data-tx]');
    if (!el) return;
    e.preventDefault();
    const t = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, t);
  }, true);
  // Clicking an editable text must never open a link or a project.
  window.addEventListener('click', (e) => {
    if (!editing) return;
    const t = e.target;
    if (t && t.closest && t.closest('[contenteditable="true"]')) { e.preventDefault(); e.stopPropagation(); }
  }, true);

  function setEditing(on) {
    editing = !!on;
    try { sessionStorage.setItem('tx-edit', editing ? '1' : '0'); } catch (e) {}
    document.body.toggleAttribute('data-text-edit', editing);
    if (!editing && document.activeElement && document.activeElement.blur) document.activeElement.blur();
    const b = document.getElementById('tx-ui');
    if (b) b.textContent = editing ? '✓ Done editing' : '✎ Edit text';
    scan();
  }

  // ── UI ───────────────────────────────────────────────────────────────
  function build() {
    const css = document.createElement('style');
    css.textContent =
      '#tx-ui{position:fixed;left:16px;bottom:16px;z-index:2147483000;font:500 12px/1 Poppins,Helvetica,Arial,sans-serif;' +
      'letter-spacing:.04em;padding:10px 14px;border-radius:999px;border:1px solid #14130f;background:#fff;color:#14130f;' +
      'cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.15);display:none}' +
      'body[data-text-edit] #tx-ui{background:#14130f;color:#fff}' +
      '[data-tx]{outline:1px dashed rgba(30,110,255,.55);outline-offset:2px;cursor:text !important;min-width:1ch}' +
      '[data-tx]:hover{outline-color:rgba(30,110,255,1);background:rgba(30,110,255,.06)}' +
      '[data-tx]:focus{outline:2px solid rgba(30,110,255,1);background:rgba(30,110,255,.08)}';
    document.head.appendChild(css);
    const b = document.createElement('button');
    b.id = 'tx-ui';
    b.type = 'button';
    b.textContent = '✎ Edit text';
    b.addEventListener('click', () => setEditing(!editing));
    document.body.appendChild(b);
    setInterval(() => { b.style.display = hasWrite() && window.innerWidth > 767 ? 'block' : 'none'; }, 800);
  }

  function init() {
    try {
      build();
      load();
      new MutationObserver((m) => {
        if (applying) return;
        queueScan();
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
      window.addEventListener('hashchange', queueScan);
      window.addEventListener('popstate', queueScan);
      window.addEventListener('pagehide', () => {
        if (!loaded || !hasWrite()) return;
        try { window.omelette.writeFile(STATE_FILE, JSON.stringify(store)); } catch (e) {}
      });
      queueScan();
      try { if (sessionStorage.getItem('tx-edit') === '1') setTimeout(() => { if (hasWrite()) setEditing(true); }, 1200); } catch (e) {}
    } catch (e) { /* never break the page */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
