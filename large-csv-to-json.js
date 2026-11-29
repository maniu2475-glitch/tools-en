/* Large CSV to JSON 页面逻辑
 * 依赖：csv-stream-core.js（createCsvParser / csvRowToJson）
 * 核心：Blob.slice 分片读 → 逐行解析 → JSON 文本分块攒进 Blob parts → 一次下载
 */

(function () {
  'use strict';

  var CHUNK = 4 * 1024 * 1024;
  var MAX_PREVIEW_ROWS = 30;
  var PREVIEW_BYTES = 64 * 1024;   // 预览最多攒这么多字符

  var dropZone = document.getElementById('lc-drop');
  var fileInput = document.getElementById('lc-file');
  var delimSel = document.getElementById('lc-delim');
  var headerSel = document.getElementById('lc-header');
  var coerceBox = document.getElementById('lc-coerce');
  var demoBtn = document.getElementById('lc-demo');
  var cancelBtn = document.getElementById('lc-cancel');
  var progressBox = document.getElementById('lc-progress');
  var barFill = document.getElementById('lc-bar-fill');
  var progressText = document.getElementById('lc-progress-text');
  var resultBox = document.getElementById('lc-result');
  var previewWrap = document.getElementById('lc-preview-wrap');
  var previewEl = document.getElementById('lc-preview');
  var downloadBtn = document.getElementById('lc-download');
  var copyBtn = document.getElementById('lc-copy');

  var cancelled = false;
  var running = false;
  var outputParts = [];      // Blob 片段
  var outputSize = 0;
  var previewParts = [];
  var previewSize = 0;
  var previewCount = 0;
  var totalRows = 0;
  var startTime = 0;
  var outName = 'converted.json';

  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function show(el, on) {
    var e = typeof el === 'string' ? document.getElementById(el) : el;
    if (e) e.hidden = !on;
  }

  function setProgress(pct, text) {
    barFill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    progressText.textContent = text;
  }

  function reset() {
    show(progressBox, false);
    show(resultBox, false);
    show(previewWrap, false);
    resultBox.innerHTML = '';
    previewEl.textContent = '';
    barFill.style.width = '0%';
    progressText.textContent = '';
    cancelBtn.disabled = true;
    downloadBtn.disabled = true;
    copyBtn.disabled = true;
    outputParts = [];
    outputSize = 0;
    previewParts = [];
    previewSize = 0;
    previewCount = 0;
    totalRows = 0;
    running = false;
    cancelled = false;
  }

  function renderSummary(bytes, ms, err, headerInfo) {
    var html = '';
    if (err) {
      html += '<div class="lj-verdict lj-bad"><span class="lj-badge">✗</span> Conversion stopped</div>';
      html += '<div class="lj-meta">' + fmtBytes(bytes) + ' read before the error</div>';
      html += '<div class="lj-errmsg">' + esc(err) + '</div>';
    } else {
      html += '<div class="lj-verdict lj-ok"><span class="lj-badge">✓</span> Converted</div>';
      html += '<div class="lj-meta">' + fmtBytes(bytes) + ' in, ' + fmtBytes(outputSize) +
              ' out, ' + (ms / 1000).toFixed(2) + ' s</div>';
      html += '<table class="lj-stats"><tbody>';
      html += row('Rows converted', num(totalRows));
      if (headerInfo) html += row('Columns', num(headerInfo.cols));
      html += row('JSON size', fmtBytes(outputSize));
      html += row('Delimiter', esc(headerInfo ? headerInfo.delimName : ''));
      html += '</tbody></table>';
      html += '<p class="lj-note">The file was never uploaded. Download gives you the complete JSON.</p>';
    }
    resultBox.innerHTML = html;
    show(resultBox, true);
  }

  function row(k, v) { return '<tr><th>' + k + '</th><td>' + v + '</td></tr>'; }
  function num(n) { return n.toLocaleString('en-US'); }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function delimName(v) {
    if (v === ',') return 'Comma';
    if (v === ';') return 'Semicolon';
    if (v === '\t') return 'Tab';
    if (v === '|') return 'Pipe';
    return v;
  }

  /* 主流程 */
  function convert(file) {
    if (!file) return;
    reset();
    running = true;
    cancelBtn.disabled = false;
    startTime = performance.now();
    outName = (file.name || 'data').replace(/\.[^.]+$/, '') + '.json';

    var delim = delimSel.value;
    if (delim === '&#9;') delim = '\t';
    var hasHeader = headerSel.value === '1';
    var coerce = coerceBox.checked;

    var headers = null;
    var colCount = 0;
    var firstRowDone = false;
    var parseError = null;

    var parser = createCsvParser({
      delimiter: delim,
      onRow: function (fields, lineNo) {
        if (parseError) return;
        try {
          if (!firstRowDone) {
            firstRowDone = true;
            if (hasHeader) {
              headers = fields.map(function (k, i) {
                var t = k.replace(/^\uFEFF/, '').trim();
                return t === '' ? 'col' + (i + 1) : t;
              });
              colCount = headers.length;
              outputParts.push('[');
              return;   // 表头行不输出为数据
            }
            colCount = fields.length;
            headers = null;
            outputParts.push('[');
          }
          var json = csvRowToJson(fields, headers, { coerceNumbers: coerce });
          var piece = (totalRows ? ',' : '') + json;
          outputParts.push(piece);
          outputSize += piece.length;
          totalRows++;

          if (previewCount < MAX_PREVIEW_ROWS && previewSize < PREVIEW_BYTES) {
            previewParts.push((previewCount ? ',\n  ' : '  ') + json);
            previewSize += json.length;
            previewCount++;
          }
        } catch (e) {
          parseError = 'Row near line ' + lineNo + ': ' + e.message;
        }
      }
    });

    var offset = 0;
    var total = file.size;

    function nextSlice() {
      if (cancelled) {
        running = false;
        cancelBtn.disabled = true;
        setProgress(0, 'Cancelled');
        show(progressBox, false);
        return;
      }
      if (offset >= total) {
        finish();
        return;
      }
      var reader = new FileReader();
      reader.onload = function (ev) {
        parser.feed(ev.target.result);
        offset += CHUNK;
        var pct = total ? Math.min(100, (offset / total) * 100) : 100;
        setProgress(pct, fmtBytes(Math.min(offset, total)) + ' of ' + fmtBytes(total) +
                        '  (' + pct.toFixed(0) + '%)  ·  ' + num(totalRows) + ' rows');
        setTimeout(nextSlice, 0);
      };
      reader.onerror = function () {
        running = false;
        cancelBtn.disabled = true;
        show(progressBox, false);
        renderSummary(Math.min(offset, total), 0, 'The browser could not read the file.', null);
      };
      try {
        reader.readAsText(file.slice(offset, offset + CHUNK));
      } catch (e) {
        reader.onerror();
      }
    }

    function finish() {
      var res = parser.finish();
      var ms = performance.now() - startTime;
      running = false;
      cancelBtn.disabled = true;
      show(progressBox, false);

      if (!res.ok || parseError) {
        renderSummary(total, ms, parseError || res.error, null);
        return;
      }
      if (totalRows === 0) {
        renderSummary(total, ms, 'No data rows found. Check the delimiter setting.', null);
        return;
      }
      outputParts.push(']');
      outputSize += 1;

      renderSummary(total, ms, null, { cols: colCount, delimName: delimName(delim) });

      previewEl.textContent = '[\n' + previewParts.join('') +
        (totalRows > previewCount ? ',\n  … ' + num(totalRows - previewCount) + ' more rows' : '') +
        '\n]';
      show(previewWrap, true);
      downloadBtn.disabled = false;
      copyBtn.disabled = false;
    }

    setProgress(0, 'Reading…');
    show(progressBox, true);
    nextSlice();
  }

  /* 事件 */
  dropZone.addEventListener('click', function () { fileInput.click(); });
  dropZone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });
  fileInput.addEventListener('change', function () {
    if (fileInput.files && fileInput.files[0]) convert(fileInput.files[0]);
  });
  ['dragenter', 'dragover'].forEach(function (t) {
    dropZone.addEventListener(t, function (e) {
      e.preventDefault(); e.stopPropagation();
      dropZone.classList.add('lj-dragover');
    });
  });
  ['dragleave', 'drop'].forEach(function (t) {
    dropZone.addEventListener(t, function (e) {
      e.preventDefault(); e.stopPropagation();
      dropZone.classList.remove('lj-dragover');
    });
  });
  dropZone.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) convert(f);
  });
  cancelBtn.addEventListener('click', function () {
    cancelled = true;
    cancelBtn.disabled = true;
  });

  downloadBtn.addEventListener('click', function () {
    if (!outputParts.length) return;
    var blob = new Blob(outputParts, { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = outName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  });

  copyBtn.addEventListener('click', function () {
    var text = previewEl.textContent;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        copyBtn.textContent = 'Copied';
        setTimeout(function () { copyBtn.textContent = 'Copy preview'; }, 1400);
      });
    }
  });

  /* 5 MB 演示：真实生成 CSV，走同一条转换路径 */
  demoBtn.addEventListener('click', function () {
    reset();
    running = true;
    demoBtn.disabled = true;
    cancelBtn.disabled = false;
    show(progressBox, true);
    setProgress(0, 'Generating a 5 MB CSV…');

    var target = 5 * 1024 * 1024;
    var built = 0;
    var i = 0;
    var csvParts = ['id,name,active,score,note\n'];
    built += csvParts[0].length;

    function build() {
      var batch = [];
      for (var k = 0; k < 4000 && built < target; k++) {
        var line = i + ',name-' + i + ',' + (i % 2 === 0) + ',' + ((i % 97) / 10) + ',"note, with comma"\n';
        batch.push(line);
        built += line.length;
        i++;
      }
      csvParts.push(batch.join(''));
      setProgress((built / target) * 100, 'Generating ' + fmtBytes(built));
      if (built < target) {
        setTimeout(build, 0);
      } else {
        var text = csvParts.join('');
        csvParts = null;
        var total = text.length;
        outName = 'sample.json';
        startTime = performance.now();
        var delim = delimSel.value === '&#9;' ? '\t' : delimSel.value;
        var coerce = coerceBox.checked;
        var headers = null, colCount = 0, first = false, err = null;
        totalRows = 0; outputSize = 0; outputParts = []; previewCount = 0;
        previewParts = []; previewSize = 0;

        var parser = createCsvParser({
          delimiter: delim,
          onRow: function (fields, lineNo) {
            if (err) return;
            if (!first) {
              first = true;
              headers = fields.map(function (v, x) {
                var t = v.replace(/^\uFEFF/, '').trim();
                return t === '' ? 'col' + (x + 1) : t;
              });
              colCount = headers.length;
              outputParts.push('[');
              return;
            }
            var json = csvRowToJson(fields, headers, { coerceNumbers: coerce });
            var piece = (totalRows ? ',' : '') + json;
            outputParts.push(piece);
            outputSize += piece.length;
            totalRows++;
            if (previewCount < MAX_PREVIEW_ROWS && previewSize < PREVIEW_BYTES) {
              previewParts.push((previewCount ? ',\n  ' : '  ') + json);
              previewSize += json.length;
              previewCount++;
            }
          }
        });

        var off = 0;
        function feedDemo() {
          if (cancelled) {
            demoBtn.disabled = false; running = false; return;
          }
          parser.feed(text.slice(off, off + CHUNK));
          off += CHUNK;
          setProgress(Math.min(100, (off / total) * 100),
                      fmtBytes(Math.min(off, total)) + ' of ' + fmtBytes(total) +
                      '  ·  ' + num(totalRows) + ' rows');
          if (off < total) {
            setTimeout(feedDemo, 0);
          } else {
            var res = parser.finish();
            var ms = performance.now() - startTime;
            demoBtn.disabled = false;
            running = false;
            cancelBtn.disabled = true;
            show(progressBox, false);
            if (!res.ok) {
              renderSummary(total, ms, res.error, null);
              return;
            }
            outputParts.push(']');
            outputSize += 1;
            renderSummary(total, ms, null, { cols: colCount, delimName: delimName(delim) });
            previewEl.textContent = '[\n' + previewParts.join('') +
              (totalRows > previewCount ? ',\n  … ' + num(totalRows - previewCount) + ' more rows' : '') +
              '\n]';
            show(previewWrap, true);
            downloadBtn.disabled = false;
            copyBtn.disabled = false;
          }
        }
        feedDemo();
      }
    }
    build();
  });
})();
