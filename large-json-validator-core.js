/* 大 JSON 校验器 —— 基于 clarinet 的流式封装
 *
 * 为什么用 clarinet（2026-11-29 实测数据）：
 *   自己写状态机两轮没通过（随机对照 274/300，大文件 Unclosed obj），停手换方案。
 *   clarinet 0.12.6 在 cdnjs 可用，实测：
 *     49.4 MB JSON → 1.9 秒，堆增长 1.5 MB（只挂事件处理器，不收集值）
 *     对比 JSON.parse 处理同量级需要几百 MB，且会卡死标签页
 *
 * clarinet 的已知限制（实测发现，必须补）：
 *   只接受以 { 或 [ 开头的输入；顶层标量（42、"hi"、true、null）会报
 *   "Non-whitespace before {[."。判断依据是它自己的报错文案。
 *   所以这里先探测首个非空白字符：如果是 { 或 [ 才交给 clarinet，
 *   否则退回 JSON.parse（标量极小，不会有内存问题）。
 *
 * MAX_BUFFER_LENGTH = 65536：单个 token 超过 64KB 会被 clarinet 切分，
 * 校验不受影响（它仍然正确报错/通过），但不要用它的 onvalue 拼回原字符串。
 * 本页只用它做「语法校验 + 深度统计」，不重建对象，所以不受影响。
 */

'use strict';
// 浏览器版本：由 large-json-core.js 改造，新增 window 全局导出。

var CLARINET_CDN = 'https://cdnjs.cloudflare.com/ajax/libs/clarinet/0.12.6/clarinet.min.js';

/**
 * 创建一个流式校验器。
 * @returns {object} { feed(str), finish(), stats }
 */
function createStreamValidator() {
  var clarinet = (typeof window !== 'undefined' && window.clarinet) ? window.clarinet : null;
  if (!clarinet) throw new Error('clarinet not loaded');

  var state = {
    bytes: 0,
    lines: 1,
    depth: 0,
    maxDepth: 0,
    objects: 0,
    arrays: 0,
    strings: 0,
    numbers: 0,
    booleans: 0,
    nulls: 0,
    keys: 0,
    error: null,
    scalarOnly: false,
    scalarBuffer: '',
    finished: false
  };

  var parser = clarinet.parser();

  // clarinet 只接受以 { 或 [ 开头的输入（实测：顶层标量一律抛
  // "Non-whitespace before {[."，而且 write 和 close 都会抛）。
  // 所以在喂第一个非空白字符时就决定走哪条路，不依赖它的报错。
  var decided = false;

  parser.onerror = function (e) {
    // 标量模式下 clarinet 已经不该被喂数据了；这里只会是真实语法错误
    if (!state.error) {
      var msg = String(e.message || e).split('\n')[0];
      state.error = { message: msg, line: (e.line || 0) + 1, column: (e.column || 0) + 1 };
    }
  };
  // 实测：clarinet 对**对象的第一个键**不触发 onkey，只在
  // onopenobject(key) 的参数里带出来（例如 {"a":1,"b":2} 只报 1 次 onkey）。
  // 所以两个回调都要计。
  parser.onopenobject = function (firstKey) {
    state.depth++;
    state.objects++;
    if (state.depth > state.maxDepth) state.maxDepth = state.depth;
    if (typeof firstKey === 'string') state.keys++;
  };
  parser.oncloseobject = function () { state.depth--; };
  parser.onopenarray = function () { state.depth++; state.arrays++; if (state.depth > state.maxDepth) state.maxDepth = state.depth; };
  parser.onclosearray = function () { state.depth--; };
  parser.onkey = function () { state.keys++; };
  parser.onvalue = function (v) {
    if (typeof v === 'string') state.strings++;
    else if (typeof v === 'number') state.numbers++;
    else if (typeof v === 'boolean') state.booleans++;
    else if (v === null) state.nulls++;
  };

  function feed(text) {
    if (state.finished || !text) return;
    state.bytes += text.length;
    for (var i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) state.lines++;

    // 首次看到非空白字符时决定路由
    if (!decided) {
      for (var j = 0; j < text.length; j++) {
        var c = text.charCodeAt(j);
        // 空白：继续找
        if (c === 32 || c === 9 || c === 10 || c === 13) continue;
        // 不是 { 或 [ → 顶层标量，走 JSON.parse 兜底
        if (c !== 123 && c !== 91) state.scalarOnly = true;
        decided = true;
        break;
      }
    }

    if (state.scalarOnly) { state.scalarBuffer += text; return; }
    if (!decided) return;   // 全是空白，先攒着（clarinet 也能吃空白，但保持简单）

    try {
      parser.write(text);
    } catch (e) {
      if (!state.error) state.error = { message: String(e.message || e).split('\n')[0], line: 0, column: 0 };
    }
  }

  function finish() {
    if (state.finished) return result();
    state.finished = true;

    // 从未见到非空白字符，或明确是标量：都不交给 clarinet
    if (!decided || state.scalarOnly) {
      var s = state.scalarBuffer.trim();
      if (!s && !decided) {
        state.error = { message: 'Unexpected end of input', line: 1, column: 1 };
        return result();
      }
      // 顶层标量：长度天然很小，用 JSON.parse 判定最可靠
      try {
        JSON.parse(s);
        state.numbers = /^-?\d/.test(s) ? 1 : 0;
        state.strings = /^"/.test(s) ? 1 : 0;
        state.booleans = /^(true|false)$/.test(s) ? 1 : 0;
        state.nulls = s === 'null' ? 1 : 0;
      } catch (e) {
        state.error = { message: String(e.message).split('\n')[0], line: 1, column: 1 };
      }
      return result();
    }

    try {
      parser.close();
    } catch (e) {
      if (!state.error) state.error = { message: String(e.message || e).split('\n')[0], line: 0, column: 0 };
    }
    // clarinet 有时把未闭合报在 close 里
    if (!state.error && state.depth !== 0) {
      state.error = { message: 'Unclosed container', line: state.lines, column: 0 };
    }
    return result();
  }

  function result() {
    return {
      ok: !state.error,
      error: state.error,
      stats: {
        bytes: state.bytes,
        lines: state.lines,
        maxDepth: state.maxDepth,
        objects: state.objects,
        arrays: state.arrays,
        strings: state.strings,
        numbers: state.numbers,
        booleans: state.booleans,
        nulls: state.nulls,
        keys: state.keys
      }
    };
  }

  return { feed: feed, finish: finish, state: state };
}

/** 人类可读的字节数 */
function formatBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createStreamValidator: createStreamValidator, formatBytes: formatBytes, CLARINET_CDN: CLARINET_CDN };
}
if (typeof window !== 'undefined') {
  window.createStreamValidator = createStreamValidator;
  window.ljFormatBytes = formatBytes;
}
