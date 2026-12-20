/* Prompt workbench core: state, draft persistence, placeholder rendering, modals. */
(function () {
  'use strict';

  var D = window.WORKBENCH_DATA;
  var LS_KEY = 'ynfight.prompt-workbench.v1';

  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function pad(n) { return n < 10 ? '0' + n : String(n); }
  function nowStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  var WB = window.WB = {};
  WB.D = D;
  WB.base = D.nodes;
  WB.metaList = D.chain.nodes;
  WB.groups = D.chain.groups;
  WB.edges = D.chain.edges;
  WB.metaById = {};
  WB.groupsById = {};
  WB.metaList.forEach(function (n) { WB.metaById[n.id] = n; });
  WB.groups.forEach(function (g) { WB.groupsById[g.id] = g; });

  WB.prompts = clone(D.nodes);
  WB.samples = {};      // { nodeId: { placeholder: customValue } } — only overridden values
  WB.notes = {};        // { nodeId: freeform note }
  WB.positions = {};    // { nodeId: { x, y } } — overrides of chain layout
  WB.collapsed = {};    // { 'nodeId:sectionKey': true }
  WB.inspectorWidth = null;
  WB.selected = null;
  WB.search = '';
  WB.zoom = 1;
  WB.panX = 0;
  WB.panY = 0;
  WB.focus = false;
  WB.draftMeta = { savedAt: null, oldHash: null, stale: false };
  WB.hasDraft = false;
  WB.session = { dismissedWarnings: false };

  WB.clone = clone;
  WB.nowStr = nowStr;

  /* ---------- persistence ---------- */

  WB.loadDraft = function () {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return;
      var d = JSON.parse(raw);
      if (!d || d.version !== 1) return;
      if (d.prompts) {
        Object.keys(WB.prompts).forEach(function (id) {
          var p = d.prompts[id];
          if (p && Array.isArray(p.messages)) WB.prompts[id] = p;
        });
      }
      if (d.samples) WB.samples = d.samples;
      if (d.notes) WB.notes = d.notes;
      if (d.positions) WB.positions = d.positions;
      if (d.collapsed) WB.collapsed = d.collapsed;
      if (typeof d.inspectorWidth === 'number') WB.inspectorWidth = d.inspectorWidth;
      WB.draftMeta.savedAt = d.savedAt || null;
      WB.hasDraft = true;
      if (d.sourceHash && d.sourceHash !== D.sourceHash) {
        WB.draftMeta.stale = true;
        WB.draftMeta.oldHash = d.sourceHash;
      }
    } catch (e) {
      // Corrupt draft: ignore, keep generated data.
      WB.hasDraft = false;
    }
  };

  WB.persist = function () {
    try {
      var payload = {
        version: 1,
        sourceHash: D.sourceHash,
        savedAt: nowStr(),
        prompts: WB.prompts,
        samples: WB.samples,
        notes: WB.notes,
        positions: WB.positions,
        collapsed: WB.collapsed,
        inspectorWidth: WB.inspectorWidth
      };
      localStorage.setItem(LS_KEY, JSON.stringify(payload));
      WB.hasDraft = true;
      WB.draftMeta.savedAt = payload.savedAt;
      WB.draftMeta.stale = false;
      WB.draftMeta.oldHash = null;
      updateSaveState('本地草稿 · ' + payload.savedAt.slice(11), 'saved');
    } catch (e) {
      updateSaveState('浏览器存储不可用', '');
    }
  };

  WB.clearDraft = function () {
    try { localStorage.removeItem(LS_KEY); } catch (e) { /* ignore */ }
  };

  var saveTimer = null;
  WB.scheduleSave = function () {
    if (saveTimer) clearTimeout(saveTimer);
    updateSaveState('正在保存…', '');
    saveTimer = setTimeout(function () {
      saveTimer = null;
      WB.persist();
    }, 450);
  };

  function updateSaveState(text, cls) {
    var el = document.getElementById('saveState');
    if (!el) return;
    el.textContent = text;
    el.className = 'save-state' + (cls ? ' ' + cls : '');
  }
  WB.updateSaveState = updateSaveState;

  WB.flushSave = function () {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      WB.persist();
    }
  };

  /* ---------- dirty tracking ---------- */

  WB.isDirty = function (id) {
    if (!WB.base[id] || !WB.prompts[id]) return false;
    return JSON.stringify(WB.prompts[id]) !== JSON.stringify(WB.base[id]);
  };

  WB.dirtyIds = function () {
    return Object.keys(WB.base).filter(function (id) { return WB.isDirty(id); });
  };

  /* Called by the inspector after any prompt / sample / param edit. */
  WB.notifyPromptChange = function (id) {
    WB.scheduleSave();
    if (WB.Canvas) WB.Canvas.refreshNode(id);
    if (WB.Shell) WB.Shell.onStateChange();
  };

  /* ---------- samples ---------- */

  WB.getSample = function (id, ph) {
    var ov = WB.samples[id];
    if (ov && Object.prototype.hasOwnProperty.call(ov, ph)) return ov[ph];
    var meta = WB.metaById[id];
    var inp = meta && meta.inputs && meta.inputs[ph];
    if (!inp) return undefined;
    return inp.sample === undefined || inp.sample === null ? '' : String(inp.sample);
  };

  WB.isSampleTouched = function (id, ph) {
    var ov = WB.samples[id];
    return !!(ov && Object.prototype.hasOwnProperty.call(ov, ph));
  };

  WB.defaultSample = function (id, ph) {
    var meta = WB.metaById[id];
    var inp = meta && meta.inputs && meta.inputs[ph];
    if (!inp) return '';
    return inp.sample === undefined || inp.sample === null ? '' : String(inp.sample);
  };

  WB.setSample = function (id, ph, value) {
    if (!WB.samples[id]) WB.samples[id] = {};
    WB.samples[id][ph] = value;
  };

  WB.resetSample = function (id, ph) {
    if (WB.samples[id]) {
      delete WB.samples[id][ph];
      if (Object.keys(WB.samples[id]).length === 0) delete WB.samples[id];
    }
  };

  /* ---------- placeholder parsing & rendering (mirrors gateway/internal/workflow/nodes.go) ---------- */

  var SLOT_RE = /\{\{|\}\}|\{([a-z_]+)\}/g;

  WB.slotNames = function (content) {
    var out = [];
    var counts = {};
    var re = /\{\{|\}\}|\{([a-z_]+)\}/g;
    var m;
    while ((m = re.exec(content || ''))) {
      if (m[1] !== undefined) {
        counts[m[1]] = (counts[m[1]] || 0) + 1;
        if (out.indexOf(m[1]) === -1) out.push(m[1]);
      }
    }
    return { names: out, counts: counts };
  };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  WB.esc = esc;

  WB.renderRaw = function (content, id) {
    return String(content || '').replace(SLOT_RE, function (all, name) {
      if (all === '{{' || all === '}}') return all[0];
      var v = WB.getSample(id, name);
      return v === undefined ? all : v;
    });
  };

  /* HTML preview: substituted values become clickable chips, missing inputs turn red. */
  WB.renderHtml = function (content, id) {
    var text = String(content || '');
    var out = '';
    var last = 0;
    var re = /\{\{|\}\}|\{([a-z_]+)\}/g;
    var m;
    while ((m = re.exec(text))) {
      out += esc(text.slice(last, m.index));
      last = re.lastIndex;
      if (m[0] === '{{' || m[0] === '}}') {
        out += '<span class="ph-escape" title="转义花括号：渲染为单个 ' + esc(m[0][0]) + '">' + esc(m[0][0]) + '</span>';
        continue;
      }
      var name = m[1];
      var declared = !!(WB.metaById[id] && WB.metaById[id].inputs && WB.metaById[id].inputs[name]);
      var val = WB.getSample(id, name);
      if (!declared || val === undefined) {
        out += '<span class="ph-missing" data-ph="' + esc(name) + '" title="未声明或缺失的占位符：Go Render 会返回 missing prompt input">{' + esc(name) + '}</span>';
      } else if (val === '') {
        out += '<span class="ph-val ph-empty" data-ph="' + esc(name) + '" title="空字符串：渲染后占位符直接消失">空</span>';
      } else {
        out += '<span class="ph-val" data-ph="' + esc(name) + '" title="' + esc(name) + ' · 点击查看输入说明">' + esc(val) + '</span>';
      }
    }
    out += esc(text.slice(last));
    return out;
  };

  WB.validation = function (id) {
    var meta = WB.metaById[id];
    var inputs = (meta && meta.inputs) || {};
    var declared = Object.keys(inputs);
    var prompt = WB.prompts[id] || {};
    var messages = prompt.messages || [];
    var used = [];
    var counts = {};
    messages.forEach(function (msg) {
      var r = WB.slotNames(msg.content);
      r.names.forEach(function (n) {
        if (used.indexOf(n) === -1) used.push(n);
        counts[n] = (counts[n] || 0) + (r.counts[n] || 0);
      });
    });
    var unknown = used.filter(function (n) { return declared.indexOf(n) === -1; });
    var unused = declared.filter(function (n) { return used.indexOf(n) === -1; });
    return { declared: declared, used: used, counts: counts, unknown: unknown, unused: unused, inputs: inputs };
  };

  /* ---------- toast ---------- */

  var toastTimer = null;
  WB.toast = function (msg, ms) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove('show');
      el.hidden = true;
    }, ms || 2400);
  };

  /* ---------- modal ---------- */

  var modalEl = null;
  WB.isModalOpen = function () { return !!(modalEl && !modalEl.hidden); };

  WB.closeModal = function () {
    if (!modalEl) return;
    modalEl.hidden = true;
    document.getElementById('modalBody').innerHTML = '';
    document.getElementById('modalFoot').innerHTML = '';
  };

  WB.openModal = function (opts) {
    modalEl = modalEl || document.getElementById('modal');
    document.getElementById('modalTitle').textContent = opts.title || '';
    var body = document.getElementById('modalBody');
    var foot = document.getElementById('modalFoot');
    body.onclick = null;
    body.innerHTML = opts.html || '';
    foot.innerHTML = '';
    (opts.buttons || []).forEach(function (b) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn ' + (b.kind || '');
      if (b.kind === 'primary') { /* keep */ }
      btn.textContent = b.label;
      btn.addEventListener('click', function () {
        if (b.onClick) b.onClick(WB.closeModal);
      });
      foot.appendChild(btn);
    });
    if (opts.wide) modalEl.querySelector('.modal-card').classList.add('wide');
    else modalEl.querySelector('.modal-card').classList.remove('wide');
    modalEl.hidden = false;
    if (opts.onMount) opts.onMount(body, WB.closeModal);
    var first = foot.querySelector('.btn.primary') || foot.querySelector('.btn');
    if (first) first.focus();
  };

  WB.confirm = function (title, message, onConfirm, confirmLabel) {
    WB.openModal({
      title: title,
      html: '<div class="confirm-text">' + message + '</div>',
      buttons: [
        { label: '取消', onClick: function (close) { close(); } },
        { label: confirmLabel || '确定', kind: 'danger', onClick: function (close) { close(); onConfirm(); } }
      ]
    });
  };

  /* ---------- download / clipboard ---------- */

  WB.download = function (filename, text, mime) {
    var blob = new Blob([text], { type: (mime || 'application/json') + ';charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 800);
  };

  WB.copyText = function (text, okMsg) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        WB.toast(okMsg || '已复制到剪贴板');
      }, function () {
        fallback();
        WB.toast(okMsg || '已复制到剪贴板');
      });
    } else {
      fallback();
      WB.toast(okMsg || '已复制到剪贴板');
    }
  };

  WB.formatTime = function (s) { return s ? s.slice(11) : ''; };
})();
