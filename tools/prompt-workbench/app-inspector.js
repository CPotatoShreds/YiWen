/* Prompt workbench inspector: layout, header, sections, editing, events. */
(function () {
  'use strict';

  var WB = window.WB;
  var esc = WB.esc;
  var I = WB.Inspector = {};
  var headEl = null;
  var bodyEl = null;
  var currentId = null;

  var KIND_LABEL = {
    llm: 'LLM 提示词节点',
    external: '外部 API · 直连',
    source: '输入源',
    process: '流程节点'
  };

  function kindLabel(kind) {
    return KIND_LABEL[kind] || kind;
  }

  function secKey(id, key) {
    return id + ':' + key;
  }

  function isCollapsed(id, key, openDefault) {
    var v = WB.collapsed[secKey(id, key)];
    if (v === undefined) return !openDefault;
    return !!v;
  }

  function section(id, key, title, count, bodyHtml, openDefault) {
    var col = isCollapsed(id, key, openDefault);
    var cls = 'sec' + (col ? ' collapsed' : '');
    var cnt = count ? '<span class="sec-count">' + esc(count) + '</span>' : '';
    return '<section class="' + cls + '" data-sec="' + esc(key) + '">' +
      '<button type="button" class="sec-head" data-sec-toggle="' + esc(key) + '">' +
      '<span class="chev">▾</span><span class="sec-title">' + esc(title) + '</span>' + cnt +
      '</button>' +
      '<div class="sec-body">' + bodyHtml + '</div>' +
      '</section>';
  }

  function kvRow(k, vHtml, mono) {
    return '<div class="kv-row"><div class="kv-key">' + esc(k) + '</div>' +
      '<div class="kv-val' + (mono ? ' mono' : '') + '">' + vHtml + '</div></div>';
  }

  function groupOf(meta) {
    return WB.groupsById[meta.group] || { title: meta.group || '' };
  }

  function toolOf(id) {
    var raw = WB.prompts[id];
    if (raw && raw.tool && raw.tool.function) return raw.tool.function;
    return null;
  }

  function statusHTML(id) {
    var m = WB.metaById[id];
    if (!m) return '';
    if (m.kind !== 'llm') {
      return '<span class="dot"></span>只读链路节点 · 规则以对应 gateway 代码为准';
    }
    var dirty = WB.isDirty(id);
    var raw = WB.prompts[id] || {};
    var msgs = raw.messages || [];
    var chars = 0;
    msgs.forEach(function (x) { chars += (x.content || '').length; });
    var v = WB.validation(id);
    var left = dirty
      ? '<span class="dot"></span>草稿已修改，尚未写回 nodes.json'
      : '<span class="dot"></span>与基线一致 · 未修改';
    return left + '<span class="spacer"></span>' +
      chars + ' 字 · ' + msgs.length + ' 条消息 · ' + v.declared.length + ' 个声明输入';
  }

  function headHTML(m) {
    var r = WB.Canvas.rectOf(m.id);
    var tool = m.kind === 'llm' ? toolOf(m.id) : null;
    var sub = '';
    if (m.kind === 'llm') {
      sub = tool ? 'tool ' + tool.name + ' · 非流式' : 'stream · 纯文本';
    } else {
      sub = m.sub || '';
    }
    sub += ' · 画布 ' + Math.round(r.x) + ',' + Math.round(r.y) + ' · ' + m.w + '×' + m.h;
    var actions = '';
    if (m.kind === 'llm') {
      actions += '<button class="btn small" type="button" id="btnFocus" title="全宽专注编辑（Esc 返回）">专注</button>';
      actions += '<button class="btn small" type="button" id="btnRestoreNode" title="还原该节点到基线版本">还原</button>';
    }
    actions += '<button class="btn small" type="button" id="btnCopyNode" title="复制该节点 JSON">复制</button>';
    return '<div class="ih-top">' +
      '<div class="ih-main">' +
        '<div class="ih-kicker"><span class="kind-tag k-' + m.kind + '">' + esc(kindLabel(m.kind)) + '</span>' +
        '<span class="sep">/</span>' + esc(groupOf(m).title) +
        '<span class="sep">/</span><span class="mono">' + esc(m.id) + '</span></div>' +
        '<div class="ih-title">' + esc(m.label) + '</div>' +
        '<div class="ih-subtitle">' + esc(sub) + '</div>' +
      '</div>' +
      '<div class="ih-actions">' + actions + '</div>' +
    '</div>' +
    '<div class="ih-summary">' + esc(m.summary || '') + '</div>' +
    '<div class="ih-status' + (m.kind === 'llm' && WB.isDirty(m.id) ? ' dirty' : '') + '" id="ihStatus">' + statusHTML(m.id) + '</div>';
  }

  function llmNodes() {
    return WB.metaList.filter(function (m) { return m.kind === 'llm'; });
  }

  function promptChars(id) {
    var n = 0;
    ((WB.prompts[id] || {}).messages || []).forEach(function (x) { n += (x.content || '').length; });
    return n;
  }

  function landingListHTML() {
    var rows = llmNodes().map(function (m) {
      var v = WB.validation(m.id);
      var badge = toolOf(m.id) ? toolOf(m.id).name : '纯文本 · 流式';
      var mod = WB.isDirty(m.id) ? ' · <em>已改</em>' : '';
      return '<button type="button" class="landing-node" data-goto="' + esc(m.id) + '">' +
        '<span class="ln-kicker">' + esc(m.kicker) + '</span>' +
        '<span class="ln-main"><span class="ln-label">' + esc(m.label) + '</span>' +
        '<span class="ln-id">' + esc(m.id) + '</span></span>' +
        '<span class="ln-meta">' + esc(badge) + ' · ' + promptChars(m.id) + ' 字 · ' + v.declared.length + ' 输入' + mod + '</span>' +
        '</button>';
    }).join('');
    return '<div class="landing-list">' + rows + '</div>';
  }

  function guideHTML() {
    return '<ul class="guide-list">' +
      '<li><b>读链路</b>：从左到右是数据流。灰褐实线是顺序，蓝灰虚线是数据/格式化输入，朱砂线是「仍有未决，降下一级」，墨绿线是已决分支汇入，琥珀虚线是线索回环。</li>' +
      '<li><b>改提示词</b>：选中 LLM 节点后在右侧直接编辑 system / user 正文；下方预览按样例输入实时渲染，替换进去的值会高亮，点击可跳到对应输入卡。</li>' +
      '<li><b>调样例</b>：每个「输入占位」卡片可改样例值、看格式化规则，只影响预览，不影响真实对局数据。</li>' +
      '<li><b>写回</b>：改动只保存在浏览器草稿；点右上角「导出 nodes.json」覆盖 gateway/internal/workflow/nodes.json，再重新编译 Go 网关才生效。</li>' +
      '<li><b>快捷键</b>：Ctrl/⌘+F 搜索，Ctrl/⌘+S 立即保存草稿，方向键切换节点，Esc 关闭弹层 / 退出专注，+ / - / 0 缩放与适应。</li>' +
      '</ul>';
  }

  I.renderEmpty = function () {
    currentId = null;
    var hash = esc(WB.D.sourceHash);
    var gen = esc(WB.D.generatedAt);
    headEl.innerHTML =
      '<div class="ih-kicker"><span class="kind-tag k-overview">概览</span><span class="sep">/</span>小天下集 · 现役链路</div>' +
      '<div class="ih-title">选择画布上的节点</div>' +
      '<div class="ih-subtitle">nodes.json ' + hash + ' · 生成于 ' + gen + '</div>';
    var nLlm = llmNodes().length;
    var statItems = [
      [nLlm, '提示词节点'],
      [WB.metaList.length, '链路节点'],
      [WB.edges.length, '连线'],
      [WB.groups.length, '分组']
    ];
    var stats = '<div class="stat-grid">' + statItems.map(function (it) {
      return '<div class="stat"><b>' + it[0] + '</b><span>' + it[1] + '</span></div>';
    }).join('') + '</div>';
    bodyEl.innerHTML =
      stats +
      section('_overview', 'nodes', '提示词节点（点击进入）', nLlm + ' 个', landingListHTML(), true) +
      section('_overview', 'howto', '怎么用', '', guideHTML(), true);
    bodyEl.scrollTop = 0;
  };

  function fieldHTML(key, label, value, hint, step) {
    var v = (value === null || value === undefined) ? '' : value;
    return '<div class="field"><label for="pf-' + key + '">' + esc(label) + '</label>' +
      '<input class="param-input" id="pf-' + key + '" data-field="' + key + '" type="number" step="' + step + '" value="' + esc(v) + '" placeholder="不传">' +
      '<span class="field-hint">' + esc(hint) + '</span></div>';
  }

  function paramsBody(id) {
    var raw = WB.prompts[id] || {};
    var tool = toolOf(id);
    var form = tool ? '非流式 · tool call' : '流式 · stream=true';
    var grid = '<div class="param-grid">' +
      fieldHTML('max_tokens', 'max_tokens', raw.max_tokens, '留空 = 不传该字段', '1') +
      fieldHTML('temperature', 'temperature', raw.temperature, '留空 = 不传该字段', '0.1') +
      '<div class="field"><label>出站形态</label><div class="field-static">' + esc(form) + '</div>' +
      '<span class="field-hint">由是否存在 tool 决定</span></div>' +
      '</div>';
    var toolHtml = '';
    if (tool) {
      toolHtml = '<div class="tool-block"><div class="tool-head"><span class="role-pill tool">tool</span>' +
        '<code class="mono">' + esc(tool.name) + '</code>' +
        '<span class="muted">tool_choice 固定 function · parallel_tool_calls=false</span></div>' +
        (tool.description ? '<div class="tool-desc">' + esc(tool.description) + '</div>' : '') +
        '<details class="schema"><summary>parameters JSON Schema（只读）</summary>' +
        '<pre class="code-block">' + esc(JSON.stringify(tool.parameters || {}, null, 2)) + '</pre></details></div>';
    } else {
      toolHtml = '<div class="tool-block"><span class="badge text">纯文本 · stream=true</span>' +
        '<span class="muted">无 tool 定义；Go Render 自动设置 stream=true，输出按纯文本流式消费。</span></div>';
    }
    return grid + toolHtml;
  }

  function msgFootHTML(id, i) {
    var msgs = (WB.prompts[id] || {}).messages || [];
    var names = WB.slotNames(msgs[i] ? msgs[i].content : '').names;
    if (!names.length) {
      return '<span class="muted">本条没有占位符；{{ 与 }} 仍按 Go 规则渲染为单个花括号。</span>';
    }
    var decl = WB.metaById[id].inputs || {};
    var html = '<span class="muted">占位符</span>';
    names.forEach(function (n) {
      var ok = Object.prototype.hasOwnProperty.call(decl, n);
      var cls = ok ? 'ph-chip' : 'ph-chip unknown';
      var title = ok ? '点击定位输入卡' : '未声明：Go Render 会报 missing prompt input';
      html += '<button type="button" class="' + cls + '" data-ph="' + esc(n) + '" title="' + title + '">' + esc(n) + '</button>';
    });
    return html;
  }

  function promptBody(id) {
    var msgs = (WB.prompts[id] || {}).messages || [];
    var baseMsgs = (WB.base[id] && WB.base[id].messages) || [];
    var tip = '<div class="sec-hint">直接修改正文。占位符须保持 {name} 形态（小写字母与下划线），{{ 与 }} 会渲染成单个花括号；下方「渲染预览」会随输入实时更新。</div>';
    var cards = msgs.map(function (msg, i) {
      var isSys = msg.role === 'system';
      var label = isSys ? '系统提示词' : '用户消息';
      var mod = JSON.stringify(msg) !== JSON.stringify(baseMsgs[i] || {});
      return '<div class="msg-card' + (mod ? ' modified' : '') + '" data-mid="' + i + '">' +
        '<div class="msg-head">' +
          '<span class="role-pill ' + esc(msg.role) + '">' + esc(msg.role) + '</span>' +
          '<span class="msg-label">' + label + '</span>' +
          '<span class="msg-count" data-mcount="' + i + '">' + esc(msg.content.length) + ' 字</span>' +
          '<span class="msg-mod" data-mmod="' + i + '"' + (mod ? '' : ' hidden') + '>已改</span>' +
          '<button type="button" class="mini-btn" data-msg-copy="' + i + '">复制</button>' +
          '<button type="button" class="mini-btn" data-msg-restore="' + i + '">还原</button>' +
        '</div>' +
        '<textarea class="prompt-input" data-mid="' + i + '" spellcheck="false">' + esc(msg.content) + '</textarea>' +
        '<div class="msg-foot" data-mfoot="' + i + '">' + msgFootHTML(id, i) + '</div>' +
      '</div>';
    }).join('');
    return tip + '<div class="prompt-alert" id="promptAlert" hidden></div>' + '<div class="msg-list">' + cards + '</div>';
  }

  function previewBody(id) {
    var msgs = (WB.prompts[id] || {}).messages || [];
    var tool = toolOf(id);
    var parts = msgs.map(function (msg, i) {
      var roleNote = (msg.role === 'user' && tool) ? ' · 经 tool 参数返回' : '';
      return '<div class="pv-msg">' +
        '<div class="pv-role">' + esc(msg.role) + roleNote + '</div>' +
        '<div class="pv-content" data-preview-mid="' + i + '">' + WB.renderHtml(msg.content, id) + '</div>' +
        '</div>';
    }).join('');
    return '<div class="preview-toolbar"><span class="muted">用当前样例输入模拟 Go workflow.Render 的结果</span>' +
      '<button type="button" class="mini-btn" data-copy-preview="1">复制渲染结果</button></div>' +
      '<div class="preview-box">' + parts + '</div>' +
      '<div class="preview-legend"><span class="ph-val">底色</span> 替换进去的输入值（点击定位） ' +
      '<span class="ph-val ph-empty">空</span> 空字符串 ' +
      '<span class="ph-missing">{name}</span> 未声明或缺失输入</div>';
  }

  function inputCard(id, ph, inp, cnt) {
    var val = WB.getSample(id, ph);
    if (val === undefined) val = '';
    var touched = WB.isSampleTouched(id, ph);
    var builder = inp.builder ? '<code>' + esc(inp.builder) + '</code>' : '';
    if (inp.ref) builder += ' <span class="ref">' + esc(inp.ref) + '</span>';
    var fmt = '<div class="fmt-text">' + esc(inp.format || '') + '</div>';
    var meta = kvRow('来源', esc(inp.origin || '')) +
      kvRow('格式化', builder) +
      kvRow('传入格式', fmt);
    var foot = '<span class="muted" data-incount="' + esc(ph) + '">' + val.length + ' 字符</span>';
    if (val === '') foot += '<span class="muted">空字符串：渲染后占位符直接消失</span>';
    return '<div class="in-card' + (touched ? ' touched' : '') + '" data-in="' + esc(ph) + '" id="in-' + esc(id) + '-' + esc(ph) + '">' +
      '<div class="in-head"><code class="ph-name">{' + esc(ph) + '}</code>' +
        '<span class="in-use">出现 ' + (cnt || 0) + ' 次</span>' +
        '<span class="in-flag" data-inflag="' + esc(ph) + '">' + (touched ? '已改样例' : '默认样例') + '</span>' +
        '<button type="button" class="mini-btn" data-in-reset="' + esc(ph) + '"' + (touched ? '' : ' disabled') + '>重置样例</button>' +
      '</div>' +
      '<div class="kv">' + meta + '</div>' +
      '<div class="in-sample"><div class="in-sample-label">样例输入 <span class="muted">送入此占位符的实际值，可编辑</span></div>' +
        '<textarea class="sample-input" data-ph="' + esc(ph) + '" rows="2" spellcheck="false">' + esc(val) + '</textarea>' +
        '<div class="in-sample-foot">' + foot + '</div>' +
      '</div>' +
    '</div>';
  }

  function inputsBody(id) {
    var meta = WB.metaById[id];
    var inputs = meta.inputs || {};
    var keys = Object.keys(inputs);
    var v = WB.validation(id);
    var hint = '<div class="sec-hint">共声明 ' + keys.length + ' 个输入占位。样例值只用于本工作台预览，不影响真实对局；修改会即时反映到提示词渲染与预览。</div>';
    return hint + keys.map(function (ph) {
      return inputCard(id, ph, inputs[ph], v.counts[ph] || 0);
    }).join('');
  }

  function outputBody(id) {
    var out = WB.metaById[id].output || {};
    var names = { parse: '解析', validate: '校验', normalize: '归一化', failure: '失败处理' };
    var rows = '';
    ['parse', 'validate', 'normalize', 'failure'].forEach(function (k) {
      if (out[k]) rows += kvRow(names[k], esc(out[k]));
    });
    var cons = '';
    if (out.consumers && out.consumers.length) {
      cons = '<div class="sub-h">下游消费</div>' + out.consumers.map(function (c) {
        var tm = WB.metaById[c.node];
        var label = tm ? tm.label : c.node;
        return '<div class="consumer"><button type="button" class="jump-link" data-goto="' + esc(c.node) + '">' + esc(label) + '</button>' +
          '<span class="consumer-how">' + esc(c.how || '') + '</span></div>';
      }).join('');
    }
    return '<div class="kv">' + rows + '</div>' + cons;
  }

  function scheduleBody(id) {
    var list = WB.metaById[id].schedule || [];
    if (!list.length) return '<div class="muted">无编排说明。</div>';
    return '<div class="kv">' + list.map(function (pair) {
      return kvRow(pair[0], esc(pair[1]));
    }).join('') + '</div>';
  }

  var EDGE_LABEL = { main: '主流程', data: '数据', branch: '未决分支', resolved: '已决汇入', loop: '回环' };

  function connRow(e, otherId, arrow) {
    var tm = WB.metaById[otherId];
    var label = tm ? tm.label : otherId;
    var kind = e.kind || 'main';
    var edgeText = e.label ? '<span class="conn-label">' + esc(e.label) + '</span>' : '';
    return '<div class="conn">' +
      '<span class="conn-arrow ' + kind + '">' + arrow + '</span>' +
      '<button type="button" class="jump-link conn-chip" data-goto="' + esc(otherId) + '">' + esc(label) + '</button>' +
      edgeText +
      '<span class="conn-kind">' + esc(EDGE_LABEL[kind] || kind) + '</span>' +
      '</div>';
  }

  function connectionsHTML(id) {
    var ins = [];
    var outs = [];
    WB.edges.forEach(function (e) {
      if (e.to === id) ins.push(connRow(e, e.from, '←'));
      if (e.from === id) outs.push(connRow(e, e.to, '→'));
    });
    var html = '';
    html += '<div class="sub-h">上游输入</div>' + (ins.length ? ins.join('') : '<div class="muted">起点节点，无上游。</div>');
    html += '<div class="sub-h">下游去向</div>' + (outs.length ? outs.join('') : '<div class="muted">终点节点，无下游。</div>');
    return html;
  }

  function codeBlock(label, text) {
    return '<div class="code-wrap"><div class="code-head"><span>' + esc(label) + '</span>' +
      '<button type="button" class="mini-btn" data-copy-code="1">复制</button></div>' +
      '<pre class="code-block">' + esc(text) + '</pre></div>';
  }

  function notesBody(id, meta) {
    var html = '';
    if (meta.promptNote) html += '<div class="callout">' + esc(meta.promptNote) + '</div>';
    html += '<div class="in-sample-label">本地备注 <span class="muted">只保存在浏览器草稿，不随 nodes.json 导出</span></div>' +
      '<textarea class="note-area" id="noteArea" rows="3" spellcheck="false" placeholder="记录改写思路、疑问、待确认事项…">' + esc(WB.notes[id] || '') + '</textarea>';
    return html;
  }

  function infoBody(meta) {
    var info = meta.info || {};
    var html = '';
    if (info.lines && info.lines.length) {
      html += '<div class="kv">' + info.lines.map(function (l) {
        return kvRow(l.k, esc(l.v || ''));
      }).join('') + '</div>';
    }
    if (info.code) html += codeBlock('代码位置', info.code);
    var inLabel = meta.kind === 'external' ? '请求体 · 格式化输入' : '输入示例 · 格式化输入';
    var outLabel = meta.kind === 'external' ? '响应体 · 格式化输出' : '输出示例 · 格式化输出';
    if (info.request) html += codeBlock(inLabel, info.request);
    if (info.response) html += codeBlock(outLabel, info.response);    if (info.note) html += '<div class="callout">' + esc(info.note) + '</div>';
    return html;
  }

  function nonLlmBody(m) {
    var id = m.id;
    var noteCount = WB.notes[id] ? '有备注' : '';
    return section(id, 'info', '节点说明', '', infoBody(m), true) +
      section(id, 'conn', '链路连接', '', connectionsHTML(id), true) +
      section(id, 'note', '备注', noteCount, notesBody(id, m), true);
  }

  function llmBody(m) {
    var id = m.id;
    var raw = WB.prompts[id] || {};
    var msgs = raw.messages || [];
    var v = WB.validation(id);
    var tool = toolOf(id);
    var noteCount = WB.notes[id] ? '有备注' : '';
    var out = '';
    out += section(id, 'params', '模型参数与工具', tool ? 'tool' : 'stream', paramsBody(id), true);
    out += section(id, 'prompt', '提示词', msgs.length + ' 条消息', promptBody(id), true);
    out += section(id, 'preview', '渲染预览', '实时', previewBody(id), true);
    out += section(id, 'inputs', '输入占位与格式化', v.declared.length + ' 个', inputsBody(id), true);
    out += section(id, 'output', '输出 · 校验 · 下游', '', outputBody(id), true);
    out += section(id, 'schedule', '编排时机', '', scheduleBody(id), false);
    out += section(id, 'conn', '链路连接', '', connectionsHTML(id), false);
    out += section(id, 'note', '备注', noteCount, notesBody(id, m), false);
    return out;
  }

  function autoGrow(el) {
    if (!el || !el.style) return;
    el.style.height = 'auto';
    var max = 20000;
    el.style.height = Math.min(el.scrollHeight + 2, max) + 'px';
  }

  function autoGrowAll() {
    bodyEl.querySelectorAll('textarea').forEach(function (el) {
      if (el.classList.contains('note-area')) return;
      autoGrow(el);
    });
  }

  I.updateHeader = function (id) {
    var m = WB.metaById[id];
    if (!m) return;
    var st = document.getElementById('ihStatus');
    if (st) {
      st.innerHTML = statusHTML(id);
      st.className = 'ih-status' + (m.kind === 'llm' && WB.isDirty(id) ? ' dirty' : '');
    }
    var restore = document.getElementById('btnRestoreNode');
    if (restore) restore.disabled = !WB.isDirty(id);
    var focus = document.getElementById('btnFocus');
    if (focus) focus.textContent = WB.focus ? '返回画布' : '专注';
    var copy = document.getElementById('btnCopyNode');
    if (copy) copy.textContent = '复制';
  };

  I.render = function (id) {
    headEl = headEl || document.getElementById('inspectorHead');
    bodyEl = bodyEl || document.getElementById('inspectorBody');
    currentId = id;
    if (!id || !WB.metaById[id]) {
      I.renderEmpty();
      return;
    }
    var m = WB.metaById[id];
    headEl.innerHTML = headHTML(m);
    bodyEl.innerHTML = (m.kind === 'llm') ? llmBody(m) : nonLlmBody(m);
    bodyEl.scrollTop = 0;
    autoGrowAll();
    I.updateHeader(id);
    I.updatePromptAlert(id);
  };

  function refreshPreviews(id) {
    var msgs = (WB.prompts[id] || {}).messages || [];
    msgs.forEach(function (msg, i) {
      var el = bodyEl.querySelector('[data-preview-mid="' + i + '"]');
      if (el) el.innerHTML = WB.renderHtml(msg.content, id);
    });
  }

  I.updatePromptAlert = function (id) {
    var el = document.getElementById('promptAlert');
    if (!el) return;
    var v = WB.validation(id);
    var parts = [];
    if (v.unknown.length) {
      parts.push('<div class="alert-line danger"><b>未声明占位符：</b>' +
        v.unknown.map(function (n) { return '{' + esc(n) + '}'; }).join(' ') +
        '。Go Render 会返回 missing prompt input，使该节点请求失败。</div>');
    }
    if (v.unused.length) {
      parts.push('<div class="alert-line warn"><b>已声明但正文未使用：</b>' +
        v.unused.map(function (n) { return '{' + esc(n) + '}'; }).join(' ') + '（不会报错，只是冗余输入）。</div>');
    }
    if (!parts.length) {
      el.hidden = true;
      el.innerHTML = '';
    } else {
      el.hidden = false;
      el.innerHTML = parts.join('');
    }
  };

  function updateMsgMeta(id, i) {
    var msgs = (WB.prompts[id] || {}).messages || [];
    var baseMsgs = (WB.base[id] && WB.base[id].messages) || [];
    var msg = msgs[i];
    if (!msg) return;
    var mod = JSON.stringify(msg) !== JSON.stringify(baseMsgs[i] || {});
    var card = bodyEl.querySelector('.msg-card[data-mid="' + i + '"]');
    if (card) card.classList.toggle('modified', mod);
    var cnt = bodyEl.querySelector('[data-mcount="' + i + '"]');
    if (cnt) cnt.textContent = (msg.content || '').length + ' 字';
    var modEl = bodyEl.querySelector('[data-mmod="' + i + '"]');
    if (modEl) modEl.hidden = !mod;
    var foot = bodyEl.querySelector('[data-mfoot="' + i + '"]');
    if (foot) foot.innerHTML = msgFootHTML(id, i);
  }

  function focusInput(ph) {
    var card = bodyEl.querySelector('.in-card[data-in="' + ph + '"]');
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
    setTimeout(function () { card.classList.remove('flash'); }, 1300);
  }

  function updateInputCard(id, ph) {
    var val = WB.getSample(id, ph);
    if (val === undefined) val = '';
    var touched = WB.isSampleTouched(id, ph);
    var card = bodyEl.querySelector('.in-card[data-in="' + ph + '"]');
    if (!card) return;
    card.classList.toggle('touched', touched);
    var flag = card.querySelector('[data-inflag="' + ph + '"]');
    if (flag) flag.textContent = touched ? '已改样例' : '默认样例';
    var reset = card.querySelector('[data-in-reset="' + ph + '"]');
    if (reset) reset.disabled = !touched;
    var cnt = card.querySelector('[data-incount="' + ph + '"]');
    if (cnt) cnt.textContent = val.length + ' 字符';
    var foot = card.querySelector('.in-sample-foot');
    if (foot) {
      var extra = val === '' ? '<span class="muted">空字符串：渲染后占位符直接消失</span>' : '';
      foot.innerHTML = '<span class="muted" data-incount="' + esc(ph) + '">' + val.length + ' 字符</span>' + extra;
    }
  }

  function onInput(e) {
    var t = e.target;
    var id = currentId;
    if (!id) return;
    if (t.classList.contains('prompt-input')) {
      var i = Number(t.getAttribute('data-mid'));
      var msgs = (WB.prompts[id] || {}).messages || [];
      if (!msgs[i]) return;
      msgs[i].content = t.value;
      autoGrow(t);
      updateMsgMeta(id, i);
      refreshPreviews(id);
      I.updatePromptAlert(id);
      WB.notifyPromptChange(id);
      I.updateHeader(id);
      return;
    }
    if (t.classList.contains('sample-input')) {
      var ph = t.getAttribute('data-ph');
      WB.setSample(id, ph, t.value);
      autoGrow(t);
      updateInputCard(id, ph);
      refreshPreviews(id);
      WB.scheduleSave();
      return;
    }
    if (t.classList.contains('param-input')) {
      var field = t.getAttribute('data-field');
      var raw = WB.prompts[id];
      if (!raw) return;
      var txt = t.value.trim();
      var next;
      if (txt === '') next = null;
      else {
        var n = Number(txt);
        if (!isFinite(n)) return;
        next = field === 'max_tokens' ? Math.round(n) : n;
      }
      if (raw[field] === next) return;
      raw[field] = next;
      WB.notifyPromptChange(id);
      I.updateHeader(id);
      return;
    }
    if (t.classList.contains('note-area')) {
      WB.notes[id] = t.value;
      var sec = t.closest('.sec');
      if (sec) {
        var c = sec.querySelector('.sec-count');
        if (!c && t.value) {
          var head = sec.querySelector('.sec-head');
          if (head) {
            c = document.createElement('span');
            c.className = 'sec-count';
            head.appendChild(c);
          }
        }
        if (c) c.textContent = t.value ? '有备注' : '';
      }
      WB.scheduleSave();
    }
  }

  function gotoNode(id) {
    if (!id || !WB.metaById[id]) return;
    WB.selectNode(id, { center: true });
  }

  function previewText(id) {
    var msgs = (WB.prompts[id] || {}).messages || [];
    return msgs.map(function (m) {
      return '[' + m.role + ']\n' + WB.renderRaw(m.content, id);
    }).join('\n\n');
  }

  function onClick(e) {
    var t = e.target;
    var id = currentId;
    var toggle = t.closest('[data-sec-toggle]');
    if (toggle) {
      var sec = toggle.closest('.sec');
      if (sec) {
        var wasCol = sec.classList.contains('collapsed');
        sec.classList.toggle('collapsed');
        WB.collapsed[secKey(id || '_overview', toggle.getAttribute('data-sec-toggle'))] = !wasCol;
        WB.scheduleSave();
      }
      return;
    }
    var go = t.closest('[data-goto]');
    if (go) {
      gotoNode(go.getAttribute('data-goto'));
      return;
    }
    if (!id) return;
    var chip = t.closest('.ph-chip');
    if (chip) {
      focusInput(chip.getAttribute('data-ph'));
      return;
    }
    var pv = t.closest('.pv-content .ph-val');
    if (pv) {
      focusInput(pv.getAttribute('data-ph'));
      return;
    }
    var reset = t.closest('[data-in-reset]');
    if (reset) {
      var ph = reset.getAttribute('data-in-reset');
      WB.resetSample(id, ph);
      var ta = bodyEl.querySelector('.sample-input[data-ph="' + ph + '"]');
      if (ta) { ta.value = WB.defaultSample(id, ph); autoGrow(ta); }
      updateInputCard(id, ph);
      refreshPreviews(id);
      WB.scheduleSave();
      return;
    }
    var mCopy = t.closest('[data-msg-copy]');
    if (mCopy) {
      var ci = Number(mCopy.getAttribute('data-msg-copy'));
      var msgs = (WB.prompts[id] || {}).messages || [];
      if (msgs[ci]) WB.copyText(msgs[ci].content, '已复制本条原文');
      return;
    }
    var mRestore = t.closest('[data-msg-restore]');
    if (mRestore) {
      var ri = Number(mRestore.getAttribute('data-msg-restore'));
      var baseMsg = ((WB.base[id] && WB.base[id].messages) || [])[ri];
      var curMsgs = (WB.prompts[id] || {}).messages || [];
      if (!baseMsg || !curMsgs[ri]) return;
      curMsgs[ri] = WB.clone(baseMsg);
      var st = bodyEl.scrollTop;
      I.render(id);
      bodyEl.scrollTop = st;
      WB.notifyPromptChange(id);
      WB.toast('已还原本条消息');
      return;
    }
    if (t.closest('[data-copy-preview]')) {
      WB.copyText(previewText(id), '已复制渲染结果');
      return;
    }
    var codeBtn = t.closest('[data-copy-code]');
    if (codeBtn) {
      var wrap = codeBtn.closest('.code-wrap');
      var pre = wrap ? wrap.querySelector('pre') : null;
      if (pre) WB.copyText(pre.textContent, '已复制');
      return;
    }
  }

  function onHeadClick(e) {
    var id = currentId;
    if (!id) return;
    var t = e.target;
    if (t.closest('#btnFocus')) {
      if (WB.Shell) WB.Shell.toggleFocus();
      return;
    }
    if (t.closest('#btnRestoreNode')) {
      if (!WB.isDirty(id)) return;
      var m = WB.metaById[id];
      WB.confirm('还原节点提示词',
        '将把 <b>' + esc(m ? m.label : id) + '</b> 的提示词与模型参数还原为 nodes.json 基线版本；输入样例与本地备注保留。',
        function () {
          WB.prompts[id] = WB.clone(WB.base[id]);
          I.render(id);
          WB.notifyPromptChange(id);
          WB.toast('已还原为基线版本');
        }, '还原');
      return;
    }
    if (t.closest('#btnCopyNode')) {
      WB.copyText(JSON.stringify(WB.prompts[id], null, 2), '已复制节点 JSON');
      return;
    }
  }

  I.mount = function () {
    headEl = document.getElementById('inspectorHead');
    bodyEl = document.getElementById('inspectorBody');
    headEl.addEventListener('click', onHeadClick);
    bodyEl.addEventListener('click', onClick);
    bodyEl.addEventListener('input', onInput);
  };
})();
