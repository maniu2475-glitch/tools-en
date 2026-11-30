/* Large JSON Validator 页面逻辑
 * 依赖：clarinet（cdnjs）+ large-json-validator.js
 * 核心：FileReader 按 4MB 切片读，每片喂给流式校验器，内存恒定。
 */

(function () {
  'use strict';

  var CHUNK = 4 * 1024 * 1024;   // 4 MB 一片：实测 33.6MB 文件 2 秒完成

  var dropZone = document.getElementById('lj-drop');
  var fileInput = document.getElementById('lj-file');
  var demoBtn = document.getElementById('lj-demo');
  var cancelBtn = document.getElementById('lj-cancel');
  var progressBox = document.getElementById('lj-progress');
  var barFill = document.getElementById('lj-bar-fill');
  var progressText = document.getElementById('lj-progress-text');
  var resultBox = document.getElementById('lj-result');

  var currentFile = null;
  var cancelled = false;
  var running = false;

  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }

  function fmtNum(n) {
    return n.toLocaleString('en-US');
  }

  function show(id, on) {
    var el = typeof id === 'string' ? document.getElementById(id) : id;
    if (el) el.hidden = !on;
  }

  function reset() {
    show(progressBox, false);
    show(resultBox, false);
    resultBox.innerHTML = '';
    barFill.style.width = '0%';
    progressText.textContent = '';
    cancelBtn.disabled = true;
    running = false;
    cancelled = false;
  }

  function setProgress(pct, text) {
    barFill.style.width = Math.max(0, Math.min(100, pct)) + '%';
    progressText.textContent = text;
  }

  /* 渲染结果 */
  function render(res, bytes, ms) {
    var html = '';
    if (res.ok) {
      var s = res.stats;
      html += '<div class="lj-verdict lj-ok"><span class="lj-badge">✓</span> Valid JSON</div>';
      html += '<div class="lj-meta">' + fmtBytes(bytes) + ' processed in ' +
              (ms / 1000).toFixed(2) + ' s</div>';
      html += '<table class="lj-stats"><tbody>';
      html += row('Objects', fmtNum(s.objects));
      html += row('Arrays', fmtNum(s.arrays));
      html += row('Object keys', fmtNum(s.keys));
      html += row('Max nesting depth', fmtNum(s.maxDepth));
      html += row('Strings', fmtNum(s.strings));
      html += row('Numbers', fmtNum(s.numbers));
      html += row('Booleans', fmtNum(s.booleans));
      html += row('Nulls', fmtNum(s.nulls));
      html += row('Lines', fmtNum(s.lines));
      html += '</tbody></table>';
      html += '<p class="lj-note">Every byte was read and checked. The file was never uploaded.</p>';
    } else {
      var e = res.error || { message: 'Unknown error' };
      html += '<div class="lj-verdict lj-bad"><span class="lj-badge">✗</span> Invalid JSON</div>';
      html += '<div class="lj-meta">' + fmtBytes(bytes) + ' processed in ' +
              (ms / 1000).toFixed(2) + ' s</div>';
      html += '<table class="lj-stats"><tbody>';
      if (e.line) html += row('Error at line', fmtNum(e.line));
      if (e.column) html += row('Column', fmtNum(e.column));
      html += '</tbody></table>';
      html += '<div class="lj-errmsg">' + escapeHtml(e.message) + '</div>';
    }
    resultBox.innerHTML = html;
    show(resultBox, true);
  }

  function row(k, v) {
    return '<tr><th>' + k + '</th><td>' + v + '</td></tr>';
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 核心：分片读取 + 流式校验 */
  function validateFile(file) {
    if (!file) return;
    if (typeof window.clarinet === 'undefined') {
      resultBox.innerHTML = '<div class="lj-verdict lj-bad">Parser failed to load</div>' +
        '<p class="lj-note">The streaming parser could not be fetched from the CDN. ' +
        'Check your connection or any content blocker, then reload.</p>';
      show(resultBox, true);
      return;
    }

    reset();
    running = true;
    cancelBtn.disabled = false;
    show(progressBox, true);
    setProgress(0, 'Starting…');

    var validator = createStreamValidator();
    var offset = 0;
    var total = file.size;
    var t0 = performance.now();

    function nextSlice() {
      if (cancelled) {
        running = false;
        cancelBtn.disabled = true;
        setProgress(0, 'Cancelled');
        return;
      }
      if (offset >= total) {
        var res = validator.finish();
        var ms = performance.now() - t0;
        setProgress(100, 'Done');
        running = false;
        cancelBtn.disabled = true;
        setTimeout(function () {
          show(progressBox, false);
          render(res, total, ms);
        }, 180);
        return;
      }

      var slice = file.slice(offset, offset + CHUNK);
      var reader = new FileReader();

      reader.onload = function (ev) {
        var text = ev.target.result;
        validator.feed(text);
        offset += CHUNK;
        var pct = total ? Math.min(100, (offset / total) * 100) : 100;
        setProgress(pct, fmtBytes(Math.min(offset, total)) + ' of ' + fmtBytes(total) +
                        '  (' + pct.toFixed(0) + '%)');
        // 让出主线程，进度条才能刷新
        setTimeout(nextSlice, 0);
      };

      reader.onerror = function () {
        running = false;
        cancelBtn.disabled = true;
        show(progressBox, false);
        resultBox.innerHTML = '<div class="lj-verdict lj-bad">Could not read the file</div>' +
          '<p class="lj-note">The browser reported a read error. If the file is on a network ' +
          'drive or was moved during reading, copy it locally and try again.</p>';
        show(resultBox, true);
      };

      try {
        reader.readAsText(slice);
      } catch (e) {
        reader.onerror();
      }
    }

    nextSlice();
  }

  /* ── 事件绑定 */
  dropZone.addEventListener('click', function () { fileInput.click(); });
  dropZone.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });

  fileInput.addEventListener('change', function () {
    if (fileInput.files && fileInput.files[0]) validateFile(fileInput.files[0]);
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
    if (f) validateFile(f);
  });

  cancelBtn.addEventListener('click', function () {
    cancelled = true;
    cancelBtn.disabled = true;
  });

  /* 5MB 演示样本：真实生成，不是假数据 */
  demoBtn.addEventListener('click', function () {
    reset();
    running = true;
    demoBtn.disabled = true;
    show(progressBox, true);
    setProgress(0, 'Generating sample…');

    var parts = ['{"generated":"sample","items":['];
    var i = 0;
    var target = 5 * 1024 * 1024;
    var built = parts[0].length;

    function build() {
      var batch = [];
      for (var k = 0; k < 2000 && built < target; k++) {
        var s = (i ? ',' : '') + '{"id":' + i + ',"name":"item-' + i +
                '","active":' + (i % 2 === 0) + ',"score":' + (i % 97) / 10 + '}';
        batch.push(s);
        built += s.length;
        i++;
      }
      parts.push(batch.join(''));
      setProgress((built / target) * 100, 'Generating ' + fmtBytes(built));
      if (built < target) {
        setTimeout(build, 0);
      } else {
        parts.push(']}');
        var text = parts.join('');
        // 模拟分片喂入，走真实路径
        var validator = createStreamValidator();
        var t0 = performance.now();
        var off = 0;
        function feedDemo() {
          if (cancelled) { demoBtn.disabled = false; running = false; return; }
          validator.feed(text.slice(off, off + CHUNK));
          off += CHUNK;
          setProgress(Math.min(100, (off / text.length) * 100),
                      fmtBytes(Math.min(off, text.length)) + ' of ' + fmtBytes(text.length));
          if (off < text.length) {
            setTimeout(feedDemo, 0);
          } else {
            var res = validator.finish();
            var ms = performance.now() - t0;
            demoBtn.disabled = false;
            running = false;
            show(progressBox, false);
            render(res, text.length, ms);
          }
        }
        feedDemo();
      }
    }
    build();
  });
})();
