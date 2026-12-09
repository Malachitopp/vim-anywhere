(() => {
  'use strict';

  // ---------------------------------------------------------------- setup
  const isMac = /Mac/i.test(navigator.platform);
  const isTop = window === window.top;
  const ao = location.ancestorOrigins;
  const topOrigin = ao && ao.length ? ao[ao.length - 1] : location.origin;
  const isDocs = isTop && location.hostname === 'docs.google.com' &&
    location.pathname.startsWith('/document/');

  let enabled = false;
  const reg = { text: '', linewise: false }; // the one yank register
  const fresh = () => ({ mode: 'insert', count: '', op: null, g: false, r: false, voff: 0 });
  let S = fresh();   // vim state
  let cur = null;    // adapter for the editor currently being driven
  let docsA = null;  // Google Docs adapter, once found

  const exec = (cmd, val) => document.execCommand(cmd, false, val);
  const toClipboard = (t) => {
    try { navigator.clipboard.writeText(t).catch(() => {}); } catch (_) {}
  };

  // ------------------------------------------------------- mode indicator
  let badge = null;
  const NAMES = { insert: 'INSERT', normal: 'NORMAL', visual: 'VISUAL', vline: 'V-LINE' };
  const COLORS = { insert: '#2e7d32', normal: '#1565c0', visual: '#e65100', vline: '#e65100' };

  function render() {
    const active = cur || docsA;
    if (!enabled || !active) {
      if (badge) badge.style.display = 'none';
      return;
    }
    if (!badge) {
      badge = document.createElement('div');
      badge.style.cssText = 'all:initial;position:fixed;right:12px;bottom:12px;' +
        'z-index:2147483647;padding:3px 10px;border-radius:4px;' +
        'font:bold 12px/1.4 monospace;color:#fff;pointer-events:none;';
      document.documentElement.appendChild(badge);
    }
    const pending = S.count + (S.op || '') + (S.g ? 'g' : '') + (S.r ? 'r' : '');
    badge.textContent = '-- ' + NAMES[S.mode] + ' --' + (pending ? '  ' + pending : '');
    badge.style.background = COLORS[S.mode];
    badge.style.display = 'block';
  }

  function setCaret(adapter, mode) {
    if (adapter && adapter.el) {
      try { adapter.el.style.caretShape = mode === 'insert' ? '' : 'block'; } catch (_) {}
    }
  }

  function setMode(m) {
    S.mode = m;
    setCaret(cur, m);
    render();
  }

  function resetPending() {
    S.count = '';
    S.op = null;
    S.g = false;
    S.r = false;
  }

  // ------------------------------------------------------------- adapters
  // Every adapter exposes the same small set of primitives:
  //   move(motion, extend)  collapse('start'|'end'|'focus')
  //   copy()  del()  paste()  newline()  type(ch)  undo()  redo()

  // <textarea> and <input>: exact index maths on the value.
  function fieldAdapter(el) {
    const multi = el.tagName === 'TEXTAREA';
    const get = () => {
      const s = el.selectionStart, e = el.selectionEnd;
      return el.selectionDirection === 'backward' ? { a: e, f: s } : { a: s, f: e };
    };
    const set = (a, f) => {
      el.setSelectionRange(Math.min(a, f), Math.max(a, f), f < a ? 'backward' : 'forward');
      if (multi) scrollTo(f);
    };
    const ls = (v, p) => (p <= 0 ? 0 : v.lastIndexOf('\n', p - 1) + 1);
    const le = (v, p) => { const i = v.indexOf('\n', p); return i < 0 ? v.length : i; };
    const cls = (c) => (/\s/.test(c) ? 0 : /[\p{L}\p{N}_]/u.test(c) ? 1 : 2);

    function scrollTo(pos) {
      const lh = parseFloat(getComputedStyle(el).lineHeight) || 18;
      const y = (el.value.slice(0, pos).split('\n').length - 1) * lh;
      if (y < el.scrollTop) el.scrollTop = y;
      else if (y + lh > el.scrollTop + el.clientHeight) el.scrollTop = y + lh - el.clientHeight;
    }

    function target(m, p) {
      const v = el.value, n = v.length;
      let i = p;
      switch (m) {
        case 'left': return p > ls(v, p) ? p - 1 : p;
        case 'right': return p < le(v, p) ? p + 1 : p;
        case 'rawRight': return Math.min(n, p + 1);
        case 'up': {
          const s = ls(v, p);
          if (s === 0) return p;
          const ps = ls(v, s - 1);
          return Math.min(ps + (p - s), s - 1);
        }
        case 'down': {
          const e = le(v, p);
          if (e === n) return p;
          return Math.min(e + 1 + (p - ls(v, p)), le(v, e + 1));
        }
        case 'wordFwd': {
          if (i < n && cls(v[i]) !== 0) { const c = cls(v[i]); while (i < n && cls(v[i]) === c) i++; }
          while (i < n && cls(v[i]) === 0) i++;
          return i;
        }
        case 'wordEnd': {
          while (i < n && cls(v[i]) === 0) i++;
          if (i < n) { const c = cls(v[i]); while (i < n && cls(v[i]) === c) i++; }
          return i;
        }
        case 'wordBack': {
          while (i > 0 && cls(v[i - 1]) === 0) i--;
          if (i > 0) { const c = cls(v[i - 1]); while (i > 0 && cls(v[i - 1]) === c) i--; }
          return i;
        }
        case 'lineStart': return ls(v, p);
        case 'firstNonBlank': {
          i = ls(v, p);
          const e = le(v, p);
          while (i < e && /\s/.test(v[i])) i++;
          return i;
        }
        case 'lineEnd': return le(v, p);
        case 'docStart': return 0;
        case 'docEnd': return n;
      }
      return p;
    }

    return {
      el,
      move(m, extend) { const { a, f } = get(); const t = target(m, f); set(extend ? a : t, t); },
      collapse(w) {
        const { a, f } = get();
        const p = w === 'focus' ? f : w === 'end' ? Math.max(a, f) : Math.min(a, f);
        set(p, p);
      },
      copy() {
        reg.text = el.value.slice(el.selectionStart, el.selectionEnd);
        toClipboard(reg.text);
      },
      del() { if (el.selectionStart !== el.selectionEnd) exec('delete'); },
      paste() { if (reg.text) exec('insertText', reg.text); },
      newline: multi ? () => exec('insertText', '\n') : null,
      type(ch) { exec('insertText', ch); },
      undo() { exec('undo'); },
      redo() { exec('redo'); },
    };
  }

  // contenteditable editors: let the browser move the selection.
  function ceAdapter(el) {
    const G = {
      left: ['backward', 'character'], right: ['forward', 'character'],
      rawRight: ['forward', 'character'],
      up: ['backward', 'line'], down: ['forward', 'line'],
      wordFwd: ['forward', 'word'], wordEnd: ['forward', 'word'], wordBack: ['backward', 'word'],
      lineStart: ['backward', 'lineboundary'], firstNonBlank: ['backward', 'lineboundary'],
      lineEnd: ['forward', 'lineboundary'],
      docStart: ['backward', 'documentboundary'], docEnd: ['forward', 'documentboundary'],
    };
    const sel = () => document.getSelection();
    return {
      el,
      move(m, extend) { sel().modify(extend ? 'extend' : 'move', G[m][0], G[m][1]); },
      collapse(w) {
        const s = sel();
        if (!s.rangeCount) return;
        if (w === 'start') s.collapseToStart();
        else if (w === 'end') s.collapseToEnd();
        else s.collapse(s.focusNode, s.focusOffset);
      },
      copy() { reg.text = sel().toString(); toClipboard(reg.text); },
      del() { if (!sel().isCollapsed) exec('delete'); },
      paste() { if (reg.text) exec('insertText', reg.text); },
      newline() { exec('insertParagraph'); },
      type(ch) { exec('insertText', ch); },
      undo() { exec('undo'); },
      redo() { exec('redo'); },
    };
  }

  // Google Docs: the page draws on a canvas, so we drive it by replaying
  // the keyboard shortcuts it already understands into its hidden input frame.
  function docsAdapter(iframe) {
    const K = {
      left: ['ArrowLeft', 'ArrowLeft', 37], up: ['ArrowUp', 'ArrowUp', 38],
      right: ['ArrowRight', 'ArrowRight', 39], down: ['ArrowDown', 'ArrowDown', 40],
      home: ['Home', 'Home', 36], end: ['End', 'End', 35],
      del: ['Delete', 'Delete', 46], enter: ['Enter', 'Enter', 13],
      z: ['z', 'KeyZ', 90], y: ['y', 'KeyY', 89],
    };
    function send(name, mods) {
      mods = mods || {};
      const [key, code, keyCode] = K[name];
      const d = iframe.contentDocument;
      const t = d.querySelector('[contenteditable="true"]') || d.activeElement || d.body;
      t.dispatchEvent(new KeyboardEvent('keydown', {
        key, code, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true,
        shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, metaKey: !!mods.meta,
      }));
    }
    const word = isMac ? { alt: true } : { ctrl: true };
    const cmd = isMac ? { meta: true } : { ctrl: true };
    const M = {
      left: ['left'], right: ['right'], rawRight: ['right'], up: ['up'], down: ['down'],
      wordFwd: ['right', word], wordEnd: ['right', word], wordBack: ['left', word],
      lineStart: ['home'], firstNonBlank: ['home'], lineEnd: ['end'],
      docStart: isMac ? ['up', cmd] : ['home', cmd],
      docEnd: isMac ? ['down', cmd] : ['end', cmd],
    };
    return {
      move(m, extend) {
        const [name, mods] = M[m];
        send(name, Object.assign({}, mods, extend ? { shift: true } : null));
      },
      collapse(w) { send(w === 'end' ? 'right' : 'left'); },
      copy() { try { iframe.contentDocument.execCommand('copy'); } catch (_) {} },
      del() { send('del'); },
      paste() { try { iframe.contentDocument.execCommand('paste'); } catch (_) {} },
      newline() { send('enter'); },
      type: null, // cannot type arbitrary characters into Docs, so r/J are skipped
      undo() { send('z', cmd); },
      redo() { isMac ? send('z', { meta: true, shift: true }) : send('y', cmd); },
    };
  }

  // ------------------------------------------------------------- vim core
  const MOTIONS = {
    h: 'left', l: 'right', ' ': 'right', j: 'down', k: 'up',
    w: 'wordFwd', W: 'wordFwd', b: 'wordBack', B: 'wordBack', e: 'wordEnd', E: 'wordEnd',
    '0': 'lineStart', '^': 'firstNonBlank', $: 'lineEnd', G: 'docEnd',
  };

  function selectLines(n) {
    cur.move('lineStart', false);
    for (let i = 1; i < n; i++) cur.move('down', true);
    cur.move('lineEnd', true);
  }

  function applyOp(op, linewise) {
    cur.copy();
    reg.linewise = linewise;
    if (op === 'y') {
      cur.collapse('start');
    } else if (op === 'd') {
      if (linewise) cur.move('rawRight', true); // swallow the line break too
      cur.del();
    } else if (op === 'c') {
      cur.del();
      setMode('insert');
    }
  }

  function paste(after) {
    if (reg.linewise && cur.newline) {
      if (after) {
        cur.move('lineEnd', false); cur.newline(); cur.paste();
      } else {
        cur.move('lineStart', false); cur.paste(); cur.newline(); cur.move('up', false);
      }
    } else {
      if (after) cur.move('right', false);
      cur.paste();
    }
  }

  // Visual-line mode: rebuild the selection from the anchor line each time.
  function vlineSet(off, boundary) {
    cur.collapse(S.voff >= 0 ? 'start' : 'end');
    const up = boundary ? boundary === 'docStart' : off < 0;
    S.voff = up ? Math.min(off, -1) : Math.max(off, 0);
    if (!up) {
      cur.move('lineStart', false);
      for (let i = 0; i < off; i++) cur.move('down', true);
      cur.move(boundary || 'lineEnd', true);
    } else {
      cur.move('lineEnd', false);
      for (let i = 0; i < -off; i++) cur.move('up', true);
      cur.move(boundary || 'lineStart', true);
    }
  }

  function command(k) {
    if (S.r) {
      S.r = false;
      if (cur.type) { cur.move('right', true); cur.type(k); cur.move('left', false); }
      resetPending();
      return;
    }
    if (/[1-9]/.test(k) || (k === '0' && S.count)) { S.count += k; return; }

    const n = Math.min(parseInt(S.count || '1', 10), 500);
    const visual = S.mode === 'visual' || S.mode === 'vline';
    let motion = null;

    if (S.g) {
      S.g = false;
      if (k !== 'g') { resetPending(); return; }
      motion = 'docStart';
    } else if (k === 'g') {
      S.g = true;
      return;
    } else {
      motion = MOTIONS[k] || null;
    }

    if (motion) {
      if (S.op) {
        const m = S.op === 'c' && motion === 'wordFwd' ? 'wordEnd' : motion; // cw acts like ce
        for (let i = 0; i < n; i++) cur.move(m, true);
        applyOp(S.op, false);
      } else if (S.mode === 'vline') {
        if (motion === 'down') vlineSet(S.voff + n);
        else if (motion === 'up') vlineSet(S.voff - n);
        else if (motion === 'docEnd') vlineSet(Math.max(S.voff, 0), 'docEnd');
        else if (motion === 'docStart') vlineSet(Math.min(S.voff, 0), 'docStart');
      } else {
        for (let i = 0; i < n; i++) cur.move(motion, visual);
      }
      resetPending();
      return;
    }

    if (S.op) { // dd, cc, yy
      if (k === S.op) { selectLines(n); applyOp(S.op, true); }
      resetPending();
      return;
    }

    if (visual) {
      const linewise = S.mode === 'vline';
      switch (k) {
        case 'd': case 'x':
          cur.copy(); reg.linewise = linewise;
          if (linewise && S.voff >= 0) cur.move('rawRight', true);
          cur.del(); setMode('normal'); break;
        case 'y':
          cur.copy(); reg.linewise = linewise; cur.collapse('start'); setMode('normal'); break;
        case 'c': case 's':
          cur.copy(); reg.linewise = linewise; cur.del(); setMode('insert'); break;
        case 'v': case 'V':
          cur.collapse('focus'); setMode('normal'); break;
      }
      resetPending();
      return;
    }

    switch (k) {
      case 'd': case 'c': case 'y': S.op = k; render(); return; // wait for a motion
      case 'r': if (cur.type) { S.r = true; render(); return; } break;
      case 'i': setMode('insert'); break;
      case 'a': cur.move('right', false); setMode('insert'); break;
      case 'I': cur.move('firstNonBlank', false); setMode('insert'); break;
      case 'A': cur.move('lineEnd', false); setMode('insert'); break;
      case 'o':
        if (cur.newline) { cur.move('lineEnd', false); cur.newline(); setMode('insert'); }
        break;
      case 'O':
        if (cur.newline) {
          cur.move('lineStart', false); cur.newline(); cur.move('up', false); setMode('insert');
        }
        break;
      case 'x': for (let i = 0; i < n; i++) cur.move('right', true); applyOp('d', false); break;
      case 'X': for (let i = 0; i < n; i++) cur.move('left', true); applyOp('d', false); break;
      case 's': for (let i = 0; i < n; i++) cur.move('right', true); applyOp('c', false); break;
      case 'D': cur.move('lineEnd', true); applyOp('d', false); break;
      case 'C': cur.move('lineEnd', true); applyOp('c', false); break;
      case 'S': selectLines(n); applyOp('c', true); break;
      case 'Y': selectLines(n); applyOp('y', true); break;
      case 'J':
        if (cur.type) { cur.move('lineEnd', false); cur.move('rawRight', true); cur.type(' '); }
        break;
      case 'p': for (let i = 0; i < n; i++) paste(true); break;
      case 'P': for (let i = 0; i < n; i++) paste(false); break;
      case 'u': for (let i = 0; i < n; i++) cur.undo(); break;
      case 'v': setMode('visual'); break;
      case 'V': S.voff = 0; selectLines(1); setMode('vline'); break;
    }
    resetPending();
  }

  // --------------------------------------------------------- key handling
  function eat(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function onKey(e, adapter) {
    if (!enabled || !e.isTrusted || e.isComposing || !adapter) return;
    if (adapter !== cur) { // moved to a different editor: start over in insert mode
      setCaret(cur, 'insert');
      cur = adapter;
      S = fresh();
    }
    const k = e.key;
    const esc = k === 'Escape' || (e.ctrlKey && k === '[');

    if (S.mode === 'insert') {
      if (esc) { eat(e); setMode('normal'); } else render();
      return;
    }

    if (esc) {
      const busy = S.mode !== 'normal' || S.op || S.count || S.g || S.r;
      if (busy) {
        eat(e);
        if (S.mode !== 'normal') cur.collapse('focus');
        resetPending();
        setMode('normal');
      }
      return; // a plain Esc in normal mode still reaches the page
    }
    if (e.ctrlKey && !e.altKey && !e.metaKey && k === 'r') { eat(e); cur.redo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return; // browser/site shortcuts pass through

    let key = k;
    if (k === 'Backspace') key = 'h';
    else if (k === 'Enter') key = 'j';
    else if (k === 'Delete') key = 'x';
    else if (k.length !== 1) return; // Tab, arrows, F-keys pass through

    eat(e);
    try { command(key); } catch (err) { resetPending(); console.warn('[vim-anywhere]', err); }
    render();
  }

  const adapters = new WeakMap();
  function adapterFor(e) {
    const t = (e.composedPath && e.composedPath()[0]) || e.target;
    if (!t || t.nodeType !== 1) return null;
    let el = null, make = null;
    if (t.tagName === 'TEXTAREA' ||
        (t.tagName === 'INPUT' && /^(text|search|url|tel)$/.test(t.type))) {
      if (t.readOnly || t.disabled) return null;
      el = t; make = fieldAdapter;
    } else if (t.isContentEditable) {
      el = t;
      while (el.parentElement && el.parentElement.isContentEditable) el = el.parentElement;
      make = ceAdapter;
    } else {
      return null;
    }
    if (!adapters.has(el)) adapters.set(el, make(el));
    return adapters.get(el);
  }

  window.addEventListener('keydown', (e) => onKey(e, adapterFor(e)), true);

  function initDocs() {
    const f = document.querySelector('iframe.docs-texteventtarget-iframe');
    if (!f || !f.contentWindow || !f.contentDocument) { setTimeout(initDocs, 500); return; }
    docsA = docsAdapter(f);
    f.contentWindow.addEventListener('keydown', (e) => onKey(e, docsA), true);
    render();
  }
  if (isDocs) initDocs();

  // -------------------------------------------------------- on/off per site
  function applyEnabled(on) {
    enabled = on;
    if (!on) { setCaret(cur, 'insert'); S = fresh(); cur = null; }
    render();
    if (isTop) {
      try { chrome.runtime.sendMessage({ type: 'state', enabled }).catch(() => {}); } catch (_) {}
    }
  }

  try {
    chrome.storage.sync.get('sites', (r) => applyEnabled(!!((r && r.sites) || {})[topOrigin]));
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' && changes.sites) {
        applyEnabled(!!(changes.sites.newValue || {})[topOrigin]);
      }
    });
    chrome.runtime.onMessage.addListener((msg) => {
      if (!isTop || !msg || msg.type !== 'toggle') return;
      chrome.storage.sync.get('sites', (r) => {
        const sites = (r && r.sites) || {};
        if (sites[topOrigin]) delete sites[topOrigin]; else sites[topOrigin] = true;
        chrome.storage.sync.set({ sites });
      });
    });
  } catch (_) { /* extension was reloaded; this page needs a refresh */ }
})();
