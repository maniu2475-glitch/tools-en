/* 流式 CSV → JSON 核心逻辑
 *
 * 为什么需要（对比现有实现，2026-11-29 实测）：
 *   站内 csv-to-json-converter.html 的 parseCSV() 把整个文本切成二维数组
 *   rows[行][列]，再逐行建对象。50 MB CSV 会先产生一个巨大的二维数组
 *   （每格一个 JS 字符串，UTF-16 双字节），内存峰值是文件大小的数倍。
 *   而这个函数还被 textarea 约束着 —— 用户根本粘不进 50 MB 的文本。
 *
 * 这里改成：字符级状态机 + 逐行回调，不保留任何已处理的行。
 *   内存只跟「单行最长长度」和「列数」有关，与总行数无关。
 *
 * CSV 的坑（RFC 4180 + 现实世界的变体）：
 *   1. 引号字段里可以有分隔符、换行、双写引号转义（"" → "）
 *   2. 引号字段可以跨 chunk 边界 —— 必须把状态带过去，这是最容易写错的地方
 *   3. 行尾可能是 \n、\r\n 或 \r
 *   4. 字段首尾可能有空格（引号内的不能 trim）
 *   5. BOM 开头（UTF-8 BOM = EF BB BF，读出文本是 \uFEFF）
 *   6. 末尾可能有空行
 *
 * 导出为不依赖 DOM 的纯函数，便于 Node 侧用真 CSV 对照测试。
 */

'use strict';

/**
 * 创建流式 CSV 解析器。
 * @param {object} opts
 *   delimiter  分隔符，默认 ','
 *   onRow      每完成一行的回调 (fields: string[], lineNumber: number) => void
 * @returns {object} { feed(text), finish(), state }
 */
function createCsvParser(opts) {
  opts = opts || {};
  var delim = opts.delimiter || ',';
  var onRow = opts.onRow || function () {};

  var state = {
    fields: [],
    field: '',
    inQuotes: false,
    // 引号内刚遇到一个引号，等下一个字符判断是转义还是结束
    quotePending: false,
    line: 1,
    rows: 0,
    bytes: 0,
    crPending: false,
    first: true,
    error: null
  };

  function endField() {
    state.fields.push(state.field);
    state.field = '';
  }

  function endRow() {
    endField();
    // 跳过完全空的行（只有一个空字段），这是最常见的情况
    var isBlank = state.fields.length === 1 && state.fields[0] === '';
    if (!isBlank) {
      state.rows++;
      onRow(state.fields, state.line);
    }
    state.fields = [];
  }

  function feed(text) {
    if (state.error || !text) return;
    state.bytes += text.length;

    for (var i = 0; i < text.length; i++) {
      var c = text[i];

      // BOM 只在文件最开头处理
      if (state.first) {
        state.first = false;
        if (c === '\uFEFF') continue;
      }

      if (state.inQuotes) {
        if (state.quotePending) {
          state.quotePending = false;
          if (c === '"') {
            // "" → 一个字面引号
            state.field += '"';
            continue;
          }
          // 不是转义：引号字段结束，当前字符按普通字符处理
          state.inQuotes = false;
          // 落到下面的普通处理（不 continue）
        } else if (c === '"') {
          state.quotePending = true;
          continue;
        } else {
          // 引号内：分隔符和换行都是普通字符
          if (c === '\n') state.line++;
          state.field += c;
          continue;
        }
      }

      // 普通状态
      if (c === '"' && state.field === '') {
        // 只有字段开头才是引号字段（"a"b 这种按现实做法容忍）
        state.inQuotes = true;
        continue;
      }
      if (c === delim) {
        endField();
        continue;
      }
      if (c === '\r') {
        // 可能是 \r\n，先记下，等下一字符
        state.crPending = true;
        continue;
      }
      if (c === '\n') {
        endRow();
        state.line++;
        state.crPending = false;
        continue;
      }
      if (state.crPending) {
        // 上一个 \r 后面不是 \n → 单独的 \r 也是行尾
        state.crPending = false;
        endRow();
        state.line++;
      }
      state.field += c;
    }
  }

  function finish() {
    if (state.error) return { ok: false, error: state.error, rows: state.rows };
    // 收尾：未闭合的引号是错误
    if (state.inQuotes) {
      state.error = 'Unclosed quoted field starting near line ' + state.line;
      return { ok: false, error: state.error, rows: state.rows };
    }
    if (state.crPending) { state.crPending = false; endRow(); state.line++; }
    // 最后一行可能没有换行结尾
    if (state.field !== '' || state.fields.length) endRow();
    return { ok: true, rows: state.rows, bytes: state.bytes };
  }

  return { feed: feed, finish: finish, state: state };
}

/**
 * 把一行字段转成 JSON 对象文本（流式拼接，不保留对象引用）。
 * @param {string[]} fields 字段值
 * @param {string[]|null} headers 表头；为 null 时用 col1, col2...
 * @param {object} opts { coerceNumbers: boolean }
 * @returns {string} JSON 对象字符串
 */
function rowToJson(fields, headers, opts) {
  opts = opts || {};
  var coerce = opts.coerceNumbers !== false;
  var parts = [];
  var n = headers ? headers.length : fields.length;
  for (var i = 0; i < n; i++) {
    var key = headers ? headers[i] : 'col' + (i + 1);
    var raw = fields[i] === undefined ? '' : fields[i];
    var val;
    if (coerce && raw !== '' && /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(raw)) {
      val = raw;                        // 数字不加引号
    } else if (coerce && (raw === 'true' || raw === 'false')) {
      val = raw;
    } else if (coerce && raw === 'null') {
      val = 'null';
    } else {
      val = JSON.stringify(raw);
    }
    parts.push(JSON.stringify(key) + ':' + val);
  }
  return '{' + parts.join(',') + '}';
}

/** 人类可读字节数 */
function fmtBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createCsvParser: createCsvParser,
    rowToJson: rowToJson,
    fmtBytes: fmtBytes
  };
}
if (typeof window !== 'undefined') {
  window.createCsvParser = createCsvParser;
  window.csvRowToJson = rowToJson;
  window.csvFmtBytes = fmtBytes;
}
