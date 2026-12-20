/* Prompt workbench shell: topbar, search, menu, import/export, warnings, shortcuts. */
(function () {
  'use strict';

  var WB = window.WB;
  var esc = WB.esc;
  var S = WB.Shell = {};
  var searchItems = [];
  var searchActive = 0;
  var bannerHtml = '';

  function $(id) { return document.getElementById(id); }

  function serializeNodes() {
    var out = {};
    Object.keys(WB.base).forEach(function (id) {
      if (WB.prompts[id]) out[id] = WB.prompts[id];
    });
    return JSON.stringify(out, null, 2).replace(/\n/g, '\r\n') + '\r\n';
  }

  S.exportNodes = function () {
    var text = serializeNodes();
    WB.download('nodes.json', text, 'application/json');
    var n = WB.dirtyIds().length;
    WB.toast(n ? '已导出 nodes.json（含 ' + n + ' 个已改节点）；基线未变，仍标记为已改' : '已导出 nodes.json');
  };

  S.exportBackup = function () {
    var d = new Date();
    var pad = function (n) { return n < 10 ? '0' + n : String(n); };
    var stamp = '' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
    var payload = {
      format: 'prompt-workbench-draft',
      version: 1,
      exportedAt: WB.nowStr(),
      sourceHash: WB.D.sourceHash,
      prompts: WB.prompts,
      samples: WB.samples,
      notes: WB.notes,
      positions: WB.positions
    };
    WB.download('prompt-workbench-draft-' + stamp + '.json', JSON.stringify(payload, null, 2), 'application/json');
    WB.toast('已导出草稿备份（提示词 · 样例 · 备注 · 布局）');
  };

  function refreshEverything() {
    WB.Canvas.rebuild();
    WB.Canvas.applySearch(WB.Canvas.currentMatches || null);
    WB.Inspector.render(WB.selected);
    S.onStateChange();
    WB.scheduleSave();
  }

  function restoreBackup(d) {
    Object.keys(WB.prompts).forEach(function (id) {
      if (d.prompts && d.prompts[id] && Array.isArray(d.prompts[id].messages)) {
        WB.prompts[id] = WB.clone(d.prompts[id]);
      }
    });
    if (d.samples && typeof d.samples === 'object') WB.samples = d.samples;
    if (d.notes && typeof d.notes === 'object') WB.notes = d.notes;
    if (d.positions && typeof d.positions === 'object') WB.positions = d.positions;
    refreshEverything();
    WB.toast('已恢复草稿备份');
  }

  function restorePrompts(parsed) {
    var replaced = 0;
    Object.keys(WB.base).forEach(function (id) {
      var p = parsed[id];
      if (p && Array.isArray(p.messages)) {
        WB.prompts[id] = WB.clone(p);
        replaced++;
      }
    });
    refreshEverything();
    WB.toast('已导入 prompts：替换 ' + replaced + ' 个节点');
  }

  function handleImport(text) {
    var parsed;
    try { parsed = JSON.parse(text); } catch (e) {
      WB.openModal({ title: '无法导入', html: '<div class="confirm-text">文件不是合法的 JSON，未做任何修改。</div>', buttons: [{ label: '知道了', kind: 'primary' }] });
      return;
    }
    if (parsed && parsed.format === 'prompt-workbench-draft') {
      WB.confirm('恢复草稿备份',
        '将用这份备份覆盖当前工作区的提示词、样例、备注与节点布局（备份时间 ' + esc(parsed.exportedAt || '未知') + '）。',
        function () { restoreBackup(parsed); }, '恢复备份');
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      WB.openModal({ title: '无法导入', html: '<div class="confirm-text">无法识别的 JSON 结构。</div>', buttons: [{ label: '知道了', kind: 'primary' }] });
      return;
    }
    var baseIds = Object.keys(WB.base);
    var matched = baseIds.filter(function (id) { return parsed[id] && Array.isArray(parsed[id].messages); });
    var extra = Object.keys(parsed).filter(function (k) { return baseIds.indexOf(k) === -1; });
    if (!matched.length) {
      WB.openModal({ title: '无法导入', html: '<div class="confirm-text">没有识别到任何与现役链路对应的提示词节点。</div>', buttons: [{ label: '知道了', kind: 'primary' }] });
      return;
    }
    var msg = '识别为 nodes.json：将替换 <b>' + matched.length + '</b> 个节点（其余 ' + (baseIds.length - matched.length) + ' 个保持原样）。';
    if (extra.length) msg += '<br>忽略未知节点：' + extra.map(esc).join('、');
    msg += '<br>输入样例与本地备注保留，是否继续？';
    WB.confirm('导入 prompts', msg, function () { restorePrompts(parsed); }, '替换提示词');
  }

  S.restoreNode = function (id) {
    if (!WB.isDirty(id)) return;
    WB.prompts[id] = WB.clone(WB.base[id]);
    if (WB.selected === id && WB.Inspector) WB.Inspector.render(id);
    WB.notifyPromptChange(id);
  };

  function describeChanges(id) {
    var out = [];
    var b = (WB.base[id] && WB.base[id].messages) || [];
    var c = (WB.prompts[id] && WB.prompts[id].messages) || [];
    c.forEach(function (msg, i) {
      var old = b[i] || { content: '' };
      if (JSON.stringify(msg) !== JSON.stringify(old)) {
        out.push('消息 ' + (i + 1) + ' ' + msg.role + '：' + (old.content || '').length + ' → ' + (msg.content || '').length + ' 字');
      }
    });
    var cur = WB.prompts[id] || {};
    var orig = WB.base[id] || {};
    if (cur.max_tokens !== orig.max_tokens) out.push('max_tokens：' + orig.max_tokens + ' → ' + cur.max_tokens);
    if (cur.temperature !== orig.temperature) out.push('temperature：' + orig.temperature + ' → ' + cur.temperature);
    return out.join('；') || '参数或结构有改动';
  }

  S.openDirtySummary = function () {
    var ids = WB.dirtyIds();
    if (!ids.length) { WB.toast('当前没有改动'); return; }
    var rows = ids.map(function (id) {
      var m = WB.metaById[id];
      return '<div class="change-row"><div class="ch-main">' +
        '<b>' + esc(m ? m.label : id) + '</b> <code>' + esc(id) + '</code>' +
        '<div class="ch-detail">' + esc(describeChanges(id)) + '</div></div>' +
        '<div class="ch-actions"><button class="btn small" type="button" data-dirty-goto="' + esc(id) + '">查看</button>' +
        '<button class="btn small danger" type="button" data-dirty-restore="' + esc(id) + '">还原</button></div></div>';
    }).join('');
    var head = '<div class="confirm-text">以下改动只保存在浏览器本地草稿。点「导出 nodes.json」覆盖 ' +
      '<code>gateway/internal/workflow/nodes.json</code> 后才进入代码；网关内嵌提示词，写回后需重新编译并重启才生效。' +
      '提示词属于冻结内容，提交前请确认。</div>';
    WB.openModal({
      title: '已修改 ' + ids.length + ' 个节点',
      html: head + '<div class="change-list">' + rows + '</div>',
      wide: true,
      buttons: [
        { label: '导出 nodes.json', kind: 'primary', onClick: function (close) { close(); S.exportNodes(); } },
        { label: '关闭' }
      ],
      onMount: function (body, close) {
        body.onclick = function (e) {
          var g = e.target.closest('[data-dirty-goto]');
          if (g) { close(); WB.selectNode(g.getAttribute('data-dirty-goto'), { center: true }); return; }
          var r = e.target.closest('[data-dirty-restore]');
          if (r) {
            S.restoreNode(r.getAttribute('data-dirty-restore'));
            close();
            WB.toast('已还原为基线版本');
            if (WB.dirtyIds().length) S.openDirtySummary();
          }
        };
      }
    });
  };

  S.openGuide = function () {
    var html = '';
    html += '<div class="guide-block"><h4>这份工作台做什么</h4>' +
      '<p>把 gateway/internal/workflow/nodes.json 的提示词节点与 Go 侧链路编排画成流程图：左边是画布，右边是节点详情。数据由 build_data.py 生成，页面是纯静态文件，直接用浏览器打开 index.html 即可。</p></div>';
    html += '<div class="guide-block"><h4>编辑与预览</h4><ul class="guide-list">' +
      '<li>点选 LLM 节点：右侧「提示词」直接改 system / user 正文；「渲染预览」按样例输入模拟 Go Render，替换值会高亮。</li>' +
      '<li>「输入占位与格式化」展示每个占位符的来源、构造函数与传入格式，可改样例值；只影响预览。</li>' +
      '<li>占位符规则与 nodes.go 一致：{name} 被替换，{{ 与 }} 转义为单个花括号；未声明占位符会让 Go Render 报 missing prompt input。</li>' +
      '</ul></div>';
    html += '<div class="guide-block"><h4>写回代码</h4><ul class="guide-list">' +
      '<li>顶部「导出 nodes.json」生成完整文件（2 空格缩进、CRLF），用它覆盖 gateway/internal/workflow/nodes.json。</li>' +
      '<li>网关通过 go:embed 内嵌提示词，写回后要重新编译并重启 Go 网关才生效。</li>' +
      '<li>提示词属于冻结内容，提交前请确认改动。</li>' +
      '</ul></div>';
    html += '<div class="guide-block"><h4>快捷键</h4>' +
      '<p>Ctrl/⌘ + F 搜索；Ctrl/⌘ + S 立即保存草稿；方向键切换节点；Esc 关闭弹层或退出专注；+ / - / 0 缩放与适应。</p></div>';
    WB.openModal({ title: '使用说明', html: html, wide: true, buttons: [{ label: '知道了', kind: 'primary' }] });
  };

  function badPlaceholderNodes() {
    var ids = [];
    Object.keys(WB.base).forEach(function (id) {
      if (WB.metaById[id] && WB.validation(id).unknown.length) ids.push(id);
    });
    return ids;
  }

  var badCursor = 0;

  function computeWarnings() {
    if (WB.session.dismissedWarnings) return [];
    var list = [];
    var bad = badPlaceholderNodes();
    if (bad.length) {
      var labels = bad.map(function (id) {
        var m = WB.metaById[id];
        return (m ? m.label : id) + ' {' + WB.validation(id).unknown.join('} {') + '}';
      });
      list.push({
        title: bad.length + ' 个节点含未声明占位符：',
        text: esc(labels.join('；')) + '。Go Render 会返回 missing prompt input，导致该节点请求失败。',
        action: 'goto',
        actionLabel: '逐个查看'
      });
    }
    return list;
  }

  function renderBanner() {
    var banner = $('banner');
    if (!banner) return;
    var stale = WB.draftMeta.stale && !WB.session.dismissedWarnings;
    var warn = computeWarnings();
    var parts = [];
    if (stale) {
      parts.push('<div class="banner-msg"><span class="banner-tag">草稿版本</span>' +
        '<span>本地草稿来自旧版 nodes.json（' + esc(WB.draftMeta.oldHash || '?') + ' → 当前 ' + esc(WB.D.sourceHash) +
        '），草稿仍可查看，但可能对应旧节点结构。</span>' +
        '<button type="button" class="btn small danger" data-banner-act="clear">清空草稿并重载</button></div>');
    }
    warn.forEach(function (w) {
      parts.push('<div class="banner-msg"><span class="banner-tag">占位符</span>' +
        '<span><b>' + esc(w.title) + '</b>' + w.text + '</span>' +
        '<button type="button" class="btn small" data-banner-act="' + w.action + '">' + esc(w.actionLabel) + '</button></div>');
    });
    if (!parts.length) {
      banner.hidden = true;
      banner.innerHTML = '';
      bannerHtml = '';
      return;
    }
    parts.push('<button type="button" class="btn small banner-ignore" data-banner-close="1">本次忽略</button>');
    var html = parts.join('');
    if (html === bannerHtml) return;
    bannerHtml = html;
    banner.hidden = false;
    banner.innerHTML = html;
  }

  function updateDirtyUI() {
    var n = WB.dirtyIds().length;
    var chip = $('dirtyCount');
    if (chip) {
      chip.hidden = !n;
      chip.textContent = n ? '已改 ' + n + ' 个节点 · 未导出' : '';
    }
    var btn = $('btnExport');
    if (btn) btn.classList.toggle('has-changes', n > 0);
  }

  S.onStateChange = function () {
    updateDirtyUI();
    renderBanner();
  };

  S.toggleFocus = function (force) {
    var app = document.getElementById('app');
    WB.focus = (typeof force === 'boolean') ? force : !WB.focus;
    app.classList.toggle('focus', WB.focus);
    if (WB.selected && WB.Inspector) WB.Inspector.updateHeader(WB.selected);
    if (WB.focus) {
      var b = document.getElementById('inspectorBody');
      if (b) b.scrollTop = 0;
    }
  };

  S.clearDraftAndReload = function () {
    WB.confirm('清空本地草稿', '将删除浏览器里保存的全部提示词改动、样例、备注、节点位置与折叠状态，并重新载入基线数据。', function () {
      WB.clearDraft();
      location.reload();
    }, '清空并重载');
  };

  /* ---------- search ---------- */

  function haystack(m) {
    var p = [m.id, m.label, m.kicker || '', m.summary || '', m.sub || ''];
    if (m.kind === 'llm') {
      var raw = WB.prompts[m.id] || {};
      (raw.messages || []).forEach(function (x) { p.push(x.content || ''); });
      var inputs = m.inputs || {};
      Object.keys(inputs).forEach(function (ph) {
        var inp = inputs[ph];
        p.push(ph, inp.origin || '', inp.builder || '', inp.format || '', WB.getSample(m.id, ph) || '');
      });
      var out = m.output || {};
      ['parse', 'validate', 'normalize', 'failure'].forEach(function (k) { if (out[k]) p.push(out[k]); });
      p.push(m.promptNote || '');
    } else {
      var info = m.info || {};
      (info.lines || []).forEach(function (l) { p.push(l.k, l.v || ''); });
      ['code', 'request', 'response', 'note'].forEach(function (k) { if (info[k]) p.push(info[k]); });
    }
    (m.schedule || []).forEach(function (pair) { p.push(pair[0], pair[1]); });
    p.push(WB.notes[m.id] || '');
    return p.join('\n').toLowerCase();
  }

  function snippetAround(text, q) {
    var i = text.toLowerCase().indexOf(q);
    if (i < 0) return '';
    var start = Math.max(0, i - 14);
    var end = Math.min(text.length, i + q.length + 22);
    var s = text.slice(start, end).replace(/\s+/g, ' ');
    return (start > 0 ? '…' : '') + s + (end < text.length ? '…' : '');
  }

  function hintFor(m, q) {
    var fields = [];
    if (m.kind === 'llm') {
      ((WB.prompts[m.id] || {}).messages || []).forEach(function (x) { fields.push(x.content || ''); });
    } else {
      var info = m.info || {};
      ['request', 'response', 'code'].forEach(function (k) { if (info[k]) fields.push(info[k]); });
    }
    for (var i = 0; i < fields.length; i++) {
      if (fields[i].toLowerCase().indexOf(q) >= 0) return snippetAround(fields[i], q);
    }
    return m.sub || '';
  }

  function ensureSearchBox() {
    var wrap = document.querySelector('.search-wrap');
    var box = $('sr');
    if (!box) {
      box = document.createElement('div');
      box.id = 'sr';
      box.className = 'search-results';
      box.hidden = true;
      wrap.appendChild(box);
    }
    return box;
  }

  function runSearch() {
    var input = $('search');
    var box = ensureSearchBox();
    var q = input.value.trim().toLowerCase();
    if (!q) {
      box.hidden = true;
      box.innerHTML = '';
      searchItems = [];
      WB.Canvas.applySearch(null);
      return;
    }
    var scored = [];
    WB.metaList.forEach(function (m, order) {
      var h = haystack(m);
      if (h.indexOf(q) === -1) return;
      var score = 3;
      if (m.id.toLowerCase().indexOf(q) !== -1 || m.label.toLowerCase().indexOf(q) !== -1) score = 0;
      else if ((m.kicker || '').toLowerCase().indexOf(q) !== -1) score = 1;
      else {
        var keys = Object.keys(m.inputs || {});
        for (var i = 0; i < keys.length; i++) {
          if (keys[i].indexOf(q) !== -1) { score = 1; break; }
        }
      }
      scored.push({ m: m, score: score, order: order });
    });
    scored.sort(function (a, b) { return a.score - b.score || a.order - b.order; });
    var matches = scored.map(function (x) { return x.m; });
    searchItems = matches;
    searchActive = 0;
    var idSet = {};
    matches.forEach(function (m) { idSet[m.id] = true; });
    WB.Canvas.applySearch(new Set(matches.map(function (m) { return m.id; })));
    if (!matches.length) {
      box.hidden = false;
      box.innerHTML = '<div class="sr-empty">没有匹配「' + esc(input.value.trim()) + '」的节点或提示词</div>';
      return;
    }
    box.hidden = false;
    box.innerHTML = matches.map(function (m, i) {
      var kind = m.kind === 'llm' ? '提示词' : '节点';
      return '<div class="sr-item' + (i === 0 ? ' on' : '') + '" data-sr="' + i + '">' +
        '<span class="sr-k">' + esc(m.kicker || kind) + '</span>' +
        '<span class="sr-t">' + esc(m.label) + '</span>' +
        '<span class="sr-h">' + esc(hintFor(m, q)) + '</span></div>';
    }).join('');
  }

  function setSearchActive(idx) {
    var box = $('sr');
    if (!box) return;
    var items = box.querySelectorAll('.sr-item');
    searchActive = idx;
    for (var i = 0; i < items.length; i++) items[i].classList.toggle('on', i === idx);
    if (items[idx] && items[idx].scrollIntoView) items[idx].scrollIntoView({ block: 'nearest' });
  }

  function clearSearch(clearInput) {
    var input = $('search');
    var box = $('sr');
    if (clearInput) input.value = '';
    if (box) { box.hidden = true; box.innerHTML = ''; }
    searchItems = [];
    WB.Canvas.applySearch(null);
  }

  function chooseSearch(idx) {
    var item = searchItems[idx];
    if (!item) return;
    clearSearch(true);
    WB.selectNode(item.id, { center: true });
    var input = $('search');
    if (input) input.blur();
  }

  function bindSearch() {
    var input = $('search');
    var box = ensureSearchBox();
    input.addEventListener('input', runSearch);
    input.addEventListener('focus', function () { if (input.value.trim()) runSearch(); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (searchItems.length) setSearchActive((searchActive + 1) % searchItems.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (searchItems.length) setSearchActive((searchActive - 1 + searchItems.length) % searchItems.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (searchItems.length) chooseSearch(searchActive);
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (input.value) clearSearch(true);
        else { box.hidden = true; input.blur(); }
      }
    });
    box.addEventListener('mousedown', function (e) {
      var it = e.target.closest('.sr-item');
      if (!it) return;
      e.preventDefault();
      chooseSearch(Number(it.getAttribute('data-sr')));
    });
  }

  /* ---------- more menu ---------- */

  var menuActions = [];

  function menuItems() {
    return [
      { label: '定位选中节点', hint: '把选中节点移到画布中央', fn: function () { if (WB.selected) WB.Canvas.centerOnNode(WB.selected, true); else WB.toast('先选中一个节点'); } },
      { label: '适应画布', hint: '缩放并居中显示完整链路（0）', fn: function () { WB.Canvas.fit(true); } },
      { label: '重置节点布局', hint: '回到 data.js 里的默认坐标', fn: function () { resetLayout(); } },
      { sep: true },
      { label: '导入 JSON…', hint: 'nodes.json 或草稿备份，自动识别', fn: function () { $('fileInput').click(); } },
      { label: '导出 nodes.json', hint: '写回 gateway/internal/workflow/nodes.json', fn: function () { S.exportNodes(); } },
      { label: '复制 nodes.json 文本', hint: '整份文件内容进剪贴板', fn: function () { WB.copyText(serializeNodes(), '已复制 nodes.json'); } },
      { label: '导出草稿备份', hint: '提示词 · 样例 · 备注 · 布局', fn: function () { S.exportBackup(); } },
      { sep: true },
      { label: '恢复全部默认样例', hint: '清掉所有自定义样例值', fn: function () { resetSamples(); } },
      { label: '还原全部提示词', hint: '回到 nodes.json 基线版本', fn: function () { resetPrompts(); } },
      { sep: true },
      { label: '使用说明', hint: '规则与快捷键', fn: function () { S.openGuide(); } },
      { label: '清空本地草稿并重载', hint: '删除浏览器里的全部草稿', fn: function () { S.clearDraftAndReload(); } }
    ];
  }

  function resetLayout() {
    if (!Object.keys(WB.positions).length) { WB.toast('节点都还在默认位置'); return; }
    WB.positions = {};
    WB.Canvas.rebuild();
    WB.Canvas.applySearch(WB.Canvas.currentMatches || null);
    WB.Canvas.fit(true);
    WB.scheduleSave();
    WB.toast('节点布局已重置');
  }

  function resetSamples() {
    WB.confirm('恢复全部默认样例', '将清掉所有手改的样例输入，恢复为 data.js 里的默认样例；提示词、备注与布局不受影响。', function () {
      WB.samples = {};
      refreshEverything();
      WB.toast('已恢复全部默认样例');
    }, '恢复');
  }

  function resetPrompts() {
    WB.confirm('还原全部提示词', '将丢弃所有提示词与模型参数改动，回到 nodes.json 基线；样例、备注与布局保留。', function () {
      WB.prompts = WB.clone(WB.base);
      refreshEverything();
      WB.toast('已还原全部提示词');
    }, '还原全部');
  }

  function closeMenu() {
    var p = $('menuPanel');
    if (p) p.hidden = true;
  }

  function toggleMenu() {
    var p = $('menuPanel');
    if (!p.hidden) { p.hidden = true; return; }
    menuActions = menuItems();
    p.innerHTML = menuActions.map(function (it, i) {
      if (it.sep) return '<div class="menu-sep"></div>';
      return '<button type="button" class="menu-item" data-menu-idx="' + i + '">' +
        '<span class="mi-label">' + esc(it.label) + '</span>' +
        '<span class="mi-hint">' + esc(it.hint) + '</span></button>';
    }).join('');
    p.hidden = false;
    p.onclick = function (e) {
      var b = e.target.closest('[data-menu-idx]');
      if (!b) return;
      var item = menuActions[Number(b.getAttribute('data-menu-idx'))];
      p.hidden = true;
      if (item && item.fn) item.fn();
    };
  }

  /* ---------- shortcuts ---------- */

  function isTyping(e) {
    var t = e.target;
    if (!t) return false;
    var tag = t.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
  }

  function onKeyDown(e) {
    var mod = e.ctrlKey || e.metaKey;
    if (mod && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      var s = $('search');
      s.focus();
      s.select();
      return;
    }
    if (mod && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      WB.flushSave();
      WB.toast('草稿已保存到本地');
      return;
    }
    if (e.key === 'Escape') {
      if (WB.isModalOpen()) { WB.closeModal(); return; }
      var mp = $('menuPanel');
      if (mp && !mp.hidden) { mp.hidden = true; return; }
      var sr = $('sr');
      if (sr && !sr.hidden) {
        sr.hidden = true;
        if (document.activeElement === $('search')) $('search').blur();
        return;
      }
      if (WB.focus) { S.toggleFocus(false); return; }
      if (isTyping(e)) { e.target.blur(); return; }
      if (WB.selected) { WB.selectNode(null); return; }
      return;
    }
    if (isTyping(e) || WB.isModalOpen()) return;
    if (e.key === '+' || e.key === '=') { WB.Canvas.zoomAt(1.2, undefined, undefined, true); return; }
    if (e.key === '-' || e.key === '_') { WB.Canvas.zoomAt(1 / 1.2, undefined, undefined, true); return; }
    if (e.key === '0') { WB.Canvas.fit(true); return; }
    if (e.key === 'f' || e.key === 'F') {
      if (WB.selected) S.toggleFocus();
      return;
    }
    var dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    var d = dirs[e.key];
    if (d) {
      e.preventDefault();
      var next = WB.Canvas.neighbor(WB.selected, d[0], d[1]);
      if (next) WB.selectNode(next, { center: true });
    }
  }

  /* ---------- init ---------- */

  function bindResizer() {
    var insp = $('inspector');
    var rz = $('resizer');
    if (!insp || !rz) return;
    rz.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      var sx = e.clientX;
      var sw = insp.getBoundingClientRect().width;
      rz.classList.add('dragging');
      function move(ev) {
        var maxW = Math.min(window.innerWidth * 0.78, 1200);
        var w = Math.max(400, Math.min(maxW, sw + (sx - ev.clientX)));
        insp.style.width = w + 'px';
        WB.inspectorWidth = w;
      }
      function up() {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        rz.classList.remove('dragging');
        WB.scheduleSave();
      }
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  function bindFileInput() {
    var fi = $('fileInput');
    fi.addEventListener('change', function () {
      var f = fi.files && fi.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        fi.value = '';
        handleImport(String(reader.result || ''));
      };
      reader.readAsText(f, 'utf-8');
    });
  }

  function bindGlobal() {
    $('btnExport').addEventListener('click', function () { S.exportNodes(); });
    $('btnMore').addEventListener('click', function (e) { e.stopPropagation(); toggleMenu(); });
    $('dirtyCount').addEventListener('click', function () { S.openDirtySummary(); });
    $('modalClose').addEventListener('click', function () { WB.closeModal(); });
    $('modal').addEventListener('pointerdown', function (e) { if (e.target === $('modal')) WB.closeModal(); });
    $('banner').addEventListener('click', function (e) {
      var act = e.target.closest('[data-banner-act]');
      if (act) {
        var a = act.getAttribute('data-banner-act');
        if (a === 'clear') S.clearDraftAndReload();
        else if (a === 'goto') {
          var bad = badPlaceholderNodes();
          if (bad.length) {
            var id = bad[badCursor % bad.length];
            badCursor++;
            WB.selectNode(id, { center: true });
          }
        }
        return;
      }
      if (e.target.closest('[data-banner-close]')) {
        WB.session.dismissedWarnings = true;
        renderBanner();
      }
    });
    document.addEventListener('pointerdown', function (e) {
      var mp = $('menuPanel');
      if (mp && !mp.hidden && !e.target.closest('#menuPanel') && !e.target.closest('#btnMore')) mp.hidden = true;
      var sr = $('sr');
      if (sr && !sr.hidden && !e.target.closest('.search-wrap')) sr.hidden = true;
    });
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('pagehide', function () { WB.flushSave(); });
    window.addEventListener('beforeunload', function () { WB.flushSave(); });
    bindFileInput();
  }

  function init() {
    WB.loadDraft();
    var insp = $('inspector');
    if (insp && WB.inspectorWidth) {
      var maxW = Math.min(window.innerWidth * 0.78, 1200);
      WB.inspectorWidth = Math.max(400, Math.min(maxW, WB.inspectorWidth));
      insp.style.width = WB.inspectorWidth + 'px';
    }
    WB.Canvas.mount();
    WB.Canvas.bind();
    WB.Inspector.mount();
    bindResizer();
    bindSearch();
    bindGlobal();
    if (WB.draftMeta.savedAt) {
      WB.updateSaveState('本地草稿 · ' + WB.draftMeta.savedAt.slice(11), 'saved');
    } else {
      WB.updateSaveState('草稿未保存', '');
    }
    WB.Canvas.fit(false);
    var start = null;
    if (WB.metaById['scenario_pre_deduction']) start = 'scenario_pre_deduction';
    else {
      for (var i = 0; i < WB.metaList.length; i++) {
        if (WB.metaList[i].kind === 'llm') { start = WB.metaList[i].id; break; }
      }
    }
    WB.selectNode(start, { keepView: true });
    updateDirtyUI();
    renderBanner();
  }

  init();
})();
