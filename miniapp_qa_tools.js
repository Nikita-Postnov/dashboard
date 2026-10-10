function _pwParse(text) {
  var params = [];
  String(text || '').split('\n').forEach(function (line) {
    line = line.trim();
    if (!line) return;
    var ci = line.indexOf(':');
    if (ci < 0) return;
    var name = line.slice(0, ci).trim();
    var vals = line.slice(ci + 1).split(',')
      .map(function (v) { return v.trim(); })
      .filter(function (v) { return v.length; });
    if (name && vals.length) params.push({ name: name, vals: vals });
  });
  return params;
}

// Жадный pairwise со стартом от непокрытой пары: каждый тест покрывает
// как минимум одну новую пару, поэтому uncovered строго убывает.
function _pwGreedy(params) {
  var n = params.length;
  var key = function (i, vi, j, vj) { return i + ':' + vi + '|' + j + ':' + vj; };
  var uncovered = new Set();
  for (var i = 0; i < n; i++)
    for (var j = i + 1; j < n; j++)
      for (var a = 0; a < params[i].vals.length; a++)
        for (var b = 0; b < params[j].vals.length; b++)
          uncovered.add(key(i, a, j, b));

  var tests = [];
  var guard = 0;
  var maxGuard = uncovered.size + 5;
  while (uncovered.size > 0 && guard < maxGuard) {
    guard++;
    // 1) Берём любую ещё непокрытую пару как «зерно» теста.
    var seed = uncovered.values().next().value;   // "i:vi|j:vj"
    var lp = seed.split('|');
    var s1 = lp[0].split(':'), s2 = lp[1].split(':');
    var pi = +s1[0], vi = +s1[1], pj = +s2[0], vj = +s2[1];

    var test = new Array(n).fill(-1);
    test[pi] = vi;
    test[pj] = vj;

    // 2) Остальные параметры дожадничиваем: значение, покрывающее больше
    //    всего непокрытых пар с уже назначенными.
    for (var p = 0; p < n; p++) {
      if (test[p] >= 0) continue;
      var bestVal = 0, bestGain = -1;
      for (var v = 0; v < params[p].vals.length; v++) {
        var gain = 0;
        for (var q = 0; q < n; q++) {
          if (q === p || test[q] < 0) continue;
          var lo = Math.min(p, q), hi = Math.max(p, q);
          var loV = (lo === p) ? v : test[q];
          var hiV = (hi === p) ? v : test[q];
          if (uncovered.has(key(lo, loV, hi, hiV))) gain++;
        }
        if (gain > bestGain) { bestGain = gain; bestVal = v; }
      }
      test[p] = bestVal;
    }

    // 3) Снимаем все пары, покрытые этим тестом.
    for (var x = 0; x < n; x++)
      for (var y = x + 1; y < n; y++)
        uncovered.delete(key(x, test[x], y, test[y]));

    tests.push(test);
  }
  return tests;
}

// Разбор "Имя: min..max" построчно. Шаг = минимальный разряд (для дробных).
function _bvaParse(text) {
  var rows = [];
  String(text || '').split('\n').forEach(function (line) {
    line = line.trim();
    if (!line) return;
    var ci = line.indexOf(':');
    if (ci < 0) return;
    var name = line.slice(0, ci).trim();
    var rng = line.slice(ci + 1).trim();
    var m = rng.split('..');
    if (m.length !== 2) return;
    var lo = parseFloat(m[0].trim().replace(',', '.'));
    var hi = parseFloat(m[1].trim().replace(',', '.'));
    if (isNaN(lo) || isNaN(hi) || !name) return;
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    // Шаг: если оба целые -> 1, иначе минимальный десятичный разряд.
    var dec = function (s) {
      s = String(s); var d = s.indexOf('.'); return d < 0 ? 0 : (s.length - d - 1);
    };
    var dp = Math.max(dec(m[0].trim().replace(',', '.')), dec(m[1].trim().replace(',', '.')));
    var step = dp === 0 ? 1 : Math.pow(10, -dp);
    rows.push({ name: name, lo: lo, hi: hi, step: step, dp: dp });
  });
  return rows;
}

function _bvaFmt(v, dp) {
  return dp > 0 ? v.toFixed(dp) : String(Math.round(v));
}

function bvaGenerate() {
  var el = document.getElementById('bva-result');
  if (!el) return;
  var rows = _bvaParse(document.getElementById('bva-input').value);
  if (!rows.length) {
    el.innerHTML = '<div class="pw-info">\u0424\u043e\u0440\u043c\u0430\u0442: \u0438\u043c\u044f: min..max (\u043d\u0430\u043f\u0440. \u0412\u043e\u0437\u0440\u0430\u0441\u0442: 18..60)</div>';
    return;
  }
  var out = [];
  rows.forEach(function (r) {
    // Робастный BVA: min-1(✗), min(✓), min+1(✓), max-1(✓), max(✓), max+1(✗)
    var s = r.step, dp = r.dp;
    out.push({ name: r.name, val: _bvaFmt(r.lo - s, dp), ok: false, edge: '\u043d\u0438\u0436\u043d\u044f\u044f' });
    out.push({ name: r.name, val: _bvaFmt(r.lo, dp), ok: true, edge: '\u043d\u0438\u0436\u043d\u044f\u044f' });
    out.push({ name: r.name, val: _bvaFmt(r.lo + s, dp), ok: true, edge: '\u043d\u0438\u0436\u043d\u044f\u044f' });
    out.push({ name: r.name, val: _bvaFmt(r.hi - s, dp), ok: true, edge: '\u0432\u0435\u0440\u0445\u043d\u044f\u044f' });
    out.push({ name: r.name, val: _bvaFmt(r.hi, dp), ok: true, edge: '\u0432\u0435\u0440\u0445\u043d\u044f\u044f' });
    out.push({ name: r.name, val: _bvaFmt(r.hi + s, dp), ok: false, edge: '\u0432\u0435\u0440\u0445\u043d\u044f\u044f' });
  });
  var h = '<table class="pw-table"><thead><tr><th>\u041f\u0430\u0440\u0430\u043c\u0435\u0442\u0440</th><th>\u0417\u043d\u0430\u0447\u0435\u043d\u0438\u0435</th><th>\u0422\u0438\u043f</th><th>\u0413\u0440\u0430\u043d\u0438\u0446\u0430</th></tr></thead><tbody>';
  out.forEach(function (o) {
    h += '<tr><td>' + escHtml(o.name) + '</td><td>' + escHtml(o.val) + '</td><td>'
      + (o.ok ? '\u2713' : '\u2717') + '</td><td>' + o.edge + '</td></tr>';
  });
  h += '</tbody></table>';
  h += '<div class="pw-info">' + out.length + ' \u0442\u043e\u0447\u0435\u043a \u043d\u0430 ' + rows.length + ' \u043f\u0430\u0440\u0430\u043c\u0435\u0442\u0440(\u043e\u0432).</div>';
  h += '<button onclick="bvaCopy()" style="width:100%;padding:8px;border-radius:8px;border:1px solid var(--btn);background:transparent;color:var(--btn);font-size:13px;cursor:pointer;">\u2398 \u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c (TSV)</button>';
  el.innerHTML = h;
  var tsv = ['\u041f\u0430\u0440\u0430\u043c\u0435\u0442\u0440\t\u0417\u043d\u0430\u0447\u0435\u043d\u0438\u0435\t\u0422\u0438\u043f\t\u0413\u0440\u0430\u043d\u0438\u0446\u0430'];
  out.forEach(function (o) {
    tsv.push(o.name + '\t' + o.val + '\t' + (o.ok ? 'valid' : 'invalid') + '\t' + o.edge);
  });
  el.dataset.tsv = tsv.join('\n');
}

function bvaCopy() {
  var el = document.getElementById('bva-result');
  var tsv = el ? (el.dataset.tsv || '') : '';
  if (!tsv) return;
  try {
    if (navigator.clipboard) navigator.clipboard.writeText(tsv);
    if (typeof toast === 'function') toast('\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d\u043e');
  } catch (e) {}
}

// Показ/скрытие полей границ в зависимости от типа поля.
function ecOnType() {
  var t = document.getElementById('ec-type').value;
  var nf = document.getElementById('ec-num-fields');
  var sf = document.getElementById('ec-str-fields');
  if (nf) nf.style.display = (t === 'number') ? 'flex' : 'none';
  if (sf) sf.style.display = (t === 'string') ? 'flex' : 'none';
}

// Возвращает массив классов [{cls, ok, ex}] для выбранного типа.
function _ecClasses(t) {
  if (t === 'email') {
    return [
      { cls: '\u041a\u043e\u0440\u0440\u0435\u043a\u0442\u043d\u044b\u0439 email', ok: true, ex: 'user@example.com' },
      { cls: '\u0411\u0435\u0437 @', ok: false, ex: 'userexample.com' },
      { cls: '\u0411\u0435\u0437 \u0434\u043e\u043c\u0435\u043d\u0430', ok: false, ex: 'user@' },
      { cls: '\u0411\u0435\u0437 \u0438\u043c\u0435\u043d\u0438', ok: false, ex: '@example.com' },
      { cls: '\u0414\u0432\u043e\u0439\u043d\u043e\u0439 @', ok: false, ex: 'user@@example.com' },
      { cls: '\u041f\u0440\u043e\u0431\u0435\u043b \u0432\u043d\u0443\u0442\u0440\u0438', ok: false, ex: 'us er@example.com' },
      { cls: '\u041f\u0443\u0441\u0442\u043e', ok: false, ex: '(\u043f\u0443\u0441\u0442\u043e)' }
    ];
  }
  if (t === 'phone') {
    return [
      { cls: '\u041a\u043e\u0440\u0440\u0435\u043a\u0442\u043d\u044b\u0439 \u0442\u0435\u043b\u0435\u0444\u043e\u043d', ok: true, ex: '+79991234567' },
      { cls: '\u0411\u0443\u043a\u0432\u044b', ok: false, ex: '+7999abc4567' },
      { cls: '\u041c\u0430\u043b\u043e \u0446\u0438\u0444\u0440', ok: false, ex: '+7999123' },
      { cls: '\u041c\u043d\u043e\u0433\u043e \u0446\u0438\u0444\u0440', ok: false, ex: '+799912345678901' },
      { cls: '\u0421\u043f\u0435\u0446\u0441\u0438\u043c\u0432\u043e\u043b\u044b', ok: false, ex: '+7(999)123-45-67#' },
      { cls: '\u041f\u0443\u0441\u0442\u043e', ok: false, ex: '(\u043f\u0443\u0441\u0442\u043e)' }
    ];
  }
  if (t === 'date') {
    return [
      { cls: '\u041a\u043e\u0440\u0440\u0435\u043a\u0442\u043d\u0430\u044f \u0434\u0430\u0442\u0430', ok: true, ex: '15.03.2024' },
      { cls: '\u041d\u0435\u0432\u0435\u0440\u043d\u044b\u0439 \u0444\u043e\u0440\u043c\u0430\u0442', ok: false, ex: '2024-03-15' },
      { cls: '\u041d\u0435\u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044e\u0449\u0430\u044f', ok: false, ex: '32.13.2024' },
      { cls: '\u0411\u0443\u043a\u0432\u044b', ok: false, ex: 'aa.bb.cccc' },
      { cls: '\u041f\u0443\u0441\u0442\u043e', ok: false, ex: '(\u043f\u0443\u0441\u0442\u043e)' }
    ];
  }
  if (t === 'number') {
    var mn = document.getElementById('ec-min').value;
    var mx = document.getElementById('ec-max').value;
    var lo = mn === '' ? 1 : parseFloat(mn);
    var hi = mx === '' ? 100 : parseFloat(mx);
    if (isNaN(lo)) lo = 1;
    if (isNaN(hi)) hi = 100;
    var mid = Math.round((lo + hi) / 2);
    return [
      { cls: '\u0412 \u0434\u0438\u0430\u043f\u0430\u0437\u043e\u043d\u0435', ok: true, ex: String(mid) },
      { cls: '\u041c\u0438\u043d\u0438\u043c\u0443\u043c', ok: true, ex: String(lo) },
      { cls: '\u041c\u0430\u043a\u0441\u0438\u043c\u0443\u043c', ok: true, ex: String(hi) },
      { cls: '\u041d\u0438\u0436\u0435 min', ok: false, ex: String(lo - 1) },
      { cls: '\u0412\u044b\u0448\u0435 max', ok: false, ex: String(hi + 1) },
      { cls: '\u041d\u0435 \u0447\u0438\u0441\u043b\u043e', ok: false, ex: 'abc' },
      { cls: '\u041f\u0443\u0441\u0442\u043e', ok: false, ex: '(\u043f\u0443\u0441\u0442\u043e)' }
    ];
  }
  if (t === 'string') {
    var mnl = document.getElementById('ec-minlen').value;
    var mxl = document.getElementById('ec-maxlen').value;
    var lol = mnl === '' ? 1 : parseInt(mnl, 10);
    var hil = mxl === '' ? 20 : parseInt(mxl, 10);
    if (isNaN(lol) || lol < 0) lol = 1;
    if (isNaN(hil) || hil < lol) hil = lol + 19;
    var midl = Math.round((lol + hil) / 2);
    var rep = function (n) { return n > 0 ? 'x'.repeat(n) : ''; };
    return [
      { cls: '\u0412 \u043f\u0440\u0435\u0434\u0435\u043b\u0430\u0445 (' + midl + ')', ok: true, ex: rep(midl) },
      { cls: '\u041c\u0438\u043d \u0434\u043b\u0438\u043d\u0430 (' + lol + ')', ok: true, ex: rep(lol) },
      { cls: '\u041c\u0430\u043a\u0441 \u0434\u043b\u0438\u043d\u0430 (' + hil + ')', ok: true, ex: rep(hil) },
      { cls: '\u041a\u043e\u0440\u043e\u0447\u0435 min (' + (lol - 1) + ')', ok: false, ex: rep(lol - 1) || '(\u043f\u0443\u0441\u0442\u043e)' },
      { cls: '\u0414\u043b\u0438\u043d\u043d\u0435\u0435 max (' + (hil + 1) + ')', ok: false, ex: rep(hil + 1) },
      { cls: '\u0422\u043e\u043b\u044c\u043a\u043e \u043f\u0440\u043e\u0431\u0435\u043b\u044b', ok: false, ex: '   ' },
      { cls: '\u041f\u0443\u0441\u0442\u043e', ok: false, ex: '(\u043f\u0443\u0441\u0442\u043e)' }
    ];
  }
  return [];
}

function ecGenerate() {
  var el = document.getElementById('ec-result');
  if (!el) return;
  var t = document.getElementById('ec-type').value;
  var cls = _ecClasses(t);
  if (!cls.length) { el.innerHTML = ''; return; }
  var h = '<table class="pw-table"><thead><tr><th>\u041a\u043b\u0430\u0441\u0441</th><th>\u0422\u0438\u043f</th><th>\u041f\u0440\u0438\u043c\u0435\u0440</th></tr></thead><tbody>';
  cls.forEach(function (c) {
    h += '<tr><td>' + escHtml(c.cls) + '</td><td>' + (c.ok ? '\u2713' : '\u2717') + '</td><td>' + escHtml(c.ex) + '</td></tr>';
  });
  h += '</tbody></table>';
  var vc = cls.filter(function (c) { return c.ok; }).length;
  h += '<div class="pw-info">' + vc + ' \u0432\u0430\u043b\u0438\u0434\u043d\u044b\u0445, ' + (cls.length - vc) + ' \u043d\u0435\u0432\u0430\u043b\u0438\u0434\u043d\u044b\u0445.</div>';
  h += '<button onclick="ecCopy()" style="width:100%;padding:8px;border-radius:8px;border:1px solid var(--btn);background:transparent;color:var(--btn);font-size:13px;cursor:pointer;">\u2398 \u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c (TSV)</button>';
  el.innerHTML = h;
  var tsv = ['\u041a\u043b\u0430\u0441\u0441\t\u0422\u0438\u043f\t\u041f\u0440\u0438\u043c\u0435\u0440'];
  cls.forEach(function (c) { tsv.push(c.cls + '\t' + (c.ok ? 'valid' : 'invalid') + '\t' + c.ex); });
  el.dataset.tsv = tsv.join('\n');
}

function ecCopy() {
  var el = document.getElementById('ec-result');
  var tsv = el ? (el.dataset.tsv || '') : '';
  if (!tsv) return;
  try {
    if (navigator.clipboard) navigator.clipboard.writeText(tsv);
    if (typeof toast === 'function') toast('\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d\u043e');
  } catch (e) {}
}

// Наборы «злых» тест-данных по категориям.
var _TD_DATA = {
  attack: [
    { v: "' OR '1'='1", d: 'SQL-\u0438\u043d\u044a\u0435\u043a\u0446\u0438\u044f' },
    { v: '\'; DROP TABLE users; --', d: 'SQL drop' },
    { v: '<script>alert(1)<\/script>', d: 'XSS' },
    { v: '<img src=x onerror=alert(1)>', d: 'XSS \u0447\u0435\u0440\u0435\u0437 img' },
    { v: '{{7*7}}', d: '\u0428\u0430\u0431\u043b\u043e\u043d\u043d\u0430\u044f \u0438\u043d\u044a\u0435\u043a\u0446\u0438\u044f' },
    { v: '../../../../etc/passwd', d: 'Path traversal' },
    { v: '\u0000', d: '\u041d\u0443\u043b\u0435\u0432\u043e\u0439 \u0431\u0430\u0439\u0442' },
    { v: '\u202eabc', d: 'RTL override' },
    { v: '\ud83d\ude00\ud83d\udd25\u2764\ufe0f', d: 'Emoji' },
    { v: '   \u043f\u0440\u043e\u0431\u0435\u043b\u044b   ', d: '\u041f\u0440\u043e\u0431\u0435\u043b\u044b \u043f\u043e \u043a\u0440\u0430\u044f\u043c' },
    { v: 'A'.repeat(1000), d: '1000 \u0441\u0438\u043c\u0432\u043e\u043b\u043e\u0432' }
  ],
  number: [
    { v: '0', d: '\u041d\u043e\u043b\u044c' },
    { v: '-1', d: '\u041e\u0442\u0440\u0438\u0446\u0430\u0442\u0435\u043b\u044c\u043d\u043e\u0435' },
    { v: '2147483647', d: 'MAX_INT (32)' },
    { v: '2147483648', d: 'MAX_INT + 1 (overflow)' },
    { v: '9999999999999999', d: '\u0417\u0430 \u043f\u0440\u0435\u0434\u0435\u043b\u043e\u043c double' },
    { v: '3.14159', d: '\u0414\u0440\u043e\u0431\u043d\u043e\u0435' },
    { v: '1e10', d: '\u042d\u043a\u0441\u043f\u043e\u043d\u0435\u043d\u0442\u0430' },
    { v: '007', d: '\u0412\u0435\u0434\u0443\u0449\u0438\u0435 \u043d\u0443\u043b\u0438' },
    { v: '-0', d: '\u041c\u0438\u043d\u0443\u0441 \u043d\u043e\u043b\u044c' },
    { v: '1,000', d: '\u0421 \u0440\u0430\u0437\u0434\u0435\u043b\u0438\u0442\u0435\u043b\u0435\u043c' },
    { v: '0x1F', d: '\u0428\u0435\u0441\u0442\u043d\u0430\u0434\u0446\u0430\u0442\u0435\u0440\u0438\u0447\u043d\u043e\u0435' }
  ],
  email: [
    { v: 'a+tag@sub.example.co.uk', d: '\u0412\u0430\u043b\u0438\u0434 (+ \u0438 \u043f\u043e\u0434\u0434\u043e\u043c\u0435\u043d)' },
    { v: '"quoted"@example.com', d: '\u0412\u0430\u043b\u0438\u0434 (\u043a\u0430\u0432\u044b\u0447\u043a\u0438)' },
    { v: 'userexample.com', d: '\u041d\u0435\u0432\u0430\u043b\u0438\u0434: \u0431\u0435\u0437 @' },
    { v: 'user@', d: '\u041d\u0435\u0432\u0430\u043b\u0438\u0434: \u0431\u0435\u0437 \u0434\u043e\u043c\u0435\u043d\u0430' },
    { v: '@example.com', d: '\u041d\u0435\u0432\u0430\u043b\u0438\u0434: \u0431\u0435\u0437 \u0438\u043c\u0435\u043d\u0438' },
    { v: 'user@@example.com', d: '\u041d\u0435\u0432\u0430\u043b\u0438\u0434: \u0434\u0432\u043e\u0439\u043d\u043e\u0439 @' },
    { v: 'user@example', d: '\u041d\u0435\u0432\u0430\u043b\u0438\u0434: \u0431\u0435\u0437 TLD' },
    { v: 'user name@example.com', d: '\u041d\u0435\u0432\u0430\u043b\u0438\u0434: \u043f\u0440\u043e\u0431\u0435\u043b' }
  ],
  date: [
    { v: '29.02.2024', d: '29 \u0444\u0435\u0432 (\u0432\u0438\u0441\u043e\u043a\u043e\u0441\u043d\u044b\u0439)' },
    { v: '29.02.2023', d: '29 \u0444\u0435\u0432 (\u043d\u0435\u0432\u0438\u0441\u043e\u043a\u043e\u0441\u043d\u044b\u0439) \u2717' },
    { v: '31.04.2024', d: '31 \u0430\u043f\u0440\u0435\u043b\u044f \u2717' },
    { v: '32.13.2024', d: '\u041d\u0435\u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u044e\u0449\u0430\u044f \u2717' },
    { v: '00.00.0000', d: '\u041d\u0443\u043b\u0435\u0432\u0430\u044f \u2717' },
    { v: '2024-03-15', d: '\u0414\u0440\u0443\u0433\u043e\u0439 \u0444\u043e\u0440\u043c\u0430\u0442' },
    { v: '01.01.1900', d: '\u0414\u0430\u043b\u0451\u043a\u043e\u0435 \u043f\u0440\u043e\u0448\u043b\u043e\u0435' },
    { v: '31.12.9999', d: '\u0414\u0430\u043b\u0451\u043a\u043e\u0435 \u0431\u0443\u0434\u0443\u0449\u0435\u0435' }
  ],
  empty: [
    { v: '', d: '\u041f\u0443\u0441\u0442\u0430\u044f \u0441\u0442\u0440\u043e\u043a\u0430' },
    { v: ' ', d: '\u041e\u0434\u0438\u043d \u043f\u0440\u043e\u0431\u0435\u043b' },
    { v: '\t', d: '\u0422\u0430\u0431\u0443\u043b\u044f\u0446\u0438\u044f' },
    { v: '\n', d: '\u041f\u0435\u0440\u0435\u0432\u043e\u0434 \u0441\u0442\u0440\u043e\u043a\u0438' },
    { v: 'null', d: '\u0421\u0442\u0440\u043e\u043a\u0430 null' },
    { v: 'undefined', d: '\u0421\u0442\u0440\u043e\u043a\u0430 undefined' },
    { v: 'NaN', d: '\u0421\u0442\u0440\u043e\u043a\u0430 NaN' },
    { v: '\u00a0', d: '\u041d\u0435\u0440\u0430\u0437\u0440\u044b\u0432\u043d\u044b\u0439 \u043f\u0440\u043e\u0431\u0435\u043b' }
  ]
};
var _tdCurrent = [];

function tdShow() {
  var el = document.getElementById('td-result');
  if (!el) return;
  var cat = document.getElementById('td-cat').value;
  _tdCurrent = _TD_DATA[cat] || [];
  var h = '<table class="pw-table"><thead><tr><th>\u041e\u043f\u0438\u0441\u0430\u043d\u0438\u0435</th><th>\u0417\u043d\u0430\u0447\u0435\u043d\u0438\u0435</th><th></th></tr></thead><tbody>';
  _tdCurrent.forEach(function (item, idx) {
    var shown = item.v === '' ? '(\u043f\u0443\u0441\u0442\u043e)' : item.v;
    // Обрезаем очень длинные для показа, но копируется полное.
    if (shown.length > 60) shown = shown.slice(0, 57) + '\u2026';
    h += '<tr><td>' + escHtml(item.d) + '</td><td style="font-family:monospace;word-break:break-all;">'
      + escHtml(shown) + '</td>'
      + '<td><button onclick="tdCopyOne(' + idx + ')" title="\u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c" '
      + 'style="padding:3px 8px;border-radius:6px;border:1px solid var(--btn);background:transparent;color:var(--btn);font-size:13px;cursor:pointer;">\u2398</button></td></tr>';
  });
  h += '</tbody></table>';
  h += '<div class="pw-info">' + _tdCurrent.length + ' \u0437\u043d\u0430\u0447\u0435\u043d\u0438\u0439. \u041a\u043d\u043e\u043f\u043a\u0430 \u2398 \u043a\u043e\u043f\u0438\u0440\u0443\u0435\u0442 \u0441\u044b\u0440\u043e\u0435 \u0437\u043d\u0430\u0447\u0435\u043d\u0438\u0435.</div>';
  el.innerHTML = h;
}

// Копируем СЫРОЕ значение из массива по индексу (не из DOM — иначе
// спецсимволы/HTML исказятся при чтении из разметки).
function tdCopyOne(idx) {
  var item = _tdCurrent[idx];
  if (!item) return;
  try {
    if (navigator.clipboard) navigator.clipboard.writeText(item.v);
    if (typeof toast === 'function') toast('\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d\u043e');
  } catch (e) {}
}

// Таблица решений: условия -> все 2^N комбинаций Да/Нет.
function dtGenerate() {
  var el = document.getElementById('dt-result');
  if (!el) return;
  var conds = String(document.getElementById('dt-input').value || '')
    .split('\n').map(function (s) { return s.trim(); })
    .filter(function (s) { return s.length; });
  if (conds.length < 1) {
    el.innerHTML = '<div class="pw-info">\u0412\u0432\u0435\u0441\u0442\u0438 \u0445\u043e\u0442\u044f \u0431\u044b 1 \u0443\u0441\u043b\u043e\u0432\u0438\u0435 (\u043f\u043e \u0441\u0442\u0440\u043e\u043a\u0435).</div>';
    return;
  }
  if (conds.length > 6) {
    el.innerHTML = '<div class="pw-info">\u0421\u043b\u0438\u0448\u043a\u043e\u043c \u043c\u043d\u043e\u0433\u043e \u0443\u0441\u043b\u043e\u0432\u0438\u0439 (' + conds.length + ' \u2192 ' + Math.pow(2, conds.length) + ' \u043a\u043e\u043b\u043e\u043d\u043e\u043a). \u041c\u0430\u043a\u0441\u0438\u043c\u0443\u043c 6.</div>';
    return;
  }
  var n = conds.length;
  var cols = Math.pow(2, n);
  var YES = '\u0414\u0430', NO = '\u041d\u0435\u0442';
  // Заголовок: номера правил.
  var h = '<table class="pw-table"><thead><tr><th>\u0423\u0441\u043b\u043e\u0432\u0438\u0435</th>';
  for (var c = 0; c < cols; c++) h += '<th>' + (c + 1) + '</th>';
  h += '</tr></thead><tbody>';
  // Строки условий: бит j значения c (старший бит = первое условие).
  for (var i = 0; i < n; i++) {
    h += '<tr><td style="text-align:left;">' + escHtml(conds[i]) + '</td>';
    for (var cc = 0; cc < cols; cc++) {
      var bit = (cc >> (n - 1 - i)) & 1;
      h += '<td>' + (bit ? YES : NO) + '</td>';
    }
    h += '</tr>';
  }
  // Строка «Действие» — редактируемые ячейки (клик → ввод текста).
  h += '<tr><td style="text-align:left;font-weight:600;">\u0414\u0435\u0439\u0441\u0442\u0432\u0438\u0435</td>';
  for (var k = 0; k < cols; k++) {
    h += '<td class="dt-act" data-col="' + k + '" contenteditable="true" '
      + 'style="min-width:70px;color:var(--text);cursor:text;outline:none;"></td>';
  }
  h += '</tr></tbody></table>';
  h += '<div class="pw-info">' + n + ' \u0443\u0441\u043b\u043e\u0432\u0438\u0439 \u2192 ' + cols + ' \u043f\u0440\u0430\u0432\u0438\u043b. \u0417\u0430\u043f\u043e\u043b\u043d\u0438 \u0441\u0442\u0440\u043e\u043a\u0443 \xab\u0414\u0435\u0439\u0441\u0442\u0432\u0438\u0435\xbb.</div>';
  h += '<button onclick="dtCopy()" style="width:100%;padding:8px;border-radius:8px;border:1px solid var(--btn);background:transparent;color:var(--btn);font-size:13px;cursor:pointer;">\u2398 \u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c (TSV)</button>';
  el.innerHTML = h;
  // Условия сохраняем в dataset — dtCopy соберёт TSV с актуальными
  // действиями (читает их из редактируемых ячеек при копировании).
  el.dataset.conds = JSON.stringify(conds);
}

function dtCopy() {
  var el = document.getElementById('dt-result');
  if (!el) return;
  var conds;
  try { conds = JSON.parse(el.dataset.conds || '[]'); } catch (e) { conds = []; }
  if (!conds.length) return;
  var n = conds.length, cols = Math.pow(2, n);
  var YES = '\u0414\u0430', NO = '\u041d\u0435\u0442';
  var tsv = [];
  var hdr = ['\u0423\u0441\u043b\u043e\u0432\u0438\u0435'];
  for (var t = 0; t < cols; t++) hdr.push(String(t + 1));
  tsv.push(hdr.join('\t'));
  for (var ri = 0; ri < n; ri++) {
    var row = [conds[ri]];
    for (var rc = 0; rc < cols; rc++) {
      row.push(((rc >> (n - 1 - ri)) & 1) ? YES : NO);
    }
    tsv.push(row.join('\t'));
  }
  // Действия — из редактируемых ячеек (пусто -> "?").
  var act = ['\u0414\u0435\u0439\u0441\u0442\u0432\u0438\u0435'];
  var cells = el.querySelectorAll('.dt-act');
  for (var a = 0; a < cols; a++) {
    var cell = cells[a];
    var txt = cell ? (cell.textContent || '').trim() : '';
    act.push(txt || '?');
  }
  tsv.push(act.join('\t'));
  try {
    if (navigator.clipboard) navigator.clipboard.writeText(tsv.join('\n'));
    if (typeof toast === 'function') toast('\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d\u043e');
  } catch (e) {}
}

function pwGenerate() {
  var el = document.getElementById('pw-result');
  if (!el) return;
  var params = _pwParse(document.getElementById('pw-input').value);
  if (params.length < 2) {
    el.innerHTML = '<div class="pw-info">\u041d\u0443\u0436\u043d\u043e \u043c\u0438\u043d\u0438\u043c\u0443\u043c 2 \u043f\u0430\u0440\u0430\u043c\u0435\u0442\u0440\u0430 \u0441 \u0437\u043d\u0430\u0447\u0435\u043d\u0438\u044f\u043c\u0438.</div>';
    return;
  }
  var tests = _pwGreedy(params);
  var full = params.reduce(function (acc, p) { return acc * p.vals.length; }, 1);
  // Таблица
  var h = '<table class="pw-table"><thead><tr><th>#</th>';
  params.forEach(function (p) { h += '<th>' + escHtml(p.name) + '</th>'; });
  h += '</tr></thead><tbody>';
  tests.forEach(function (t, idx) {
    h += '<tr><td>' + (idx + 1) + '</td>';
    t.forEach(function (vi, pi) { h += '<td>' + escHtml(params[pi].vals[vi]) + '</td>'; });
    h += '</tr>';
  });
  h += '</tbody></table>';
  h += '<div class="pw-info">' + tests.length + ' \u0442\u0435\u0441\u0442\u043e\u0432 \u0432\u043c\u0435\u0441\u0442\u043e ' + full + ' \u043f\u043e\u043b\u043d\u044b\u0445 \u043a\u043e\u043c\u0431\u0438\u043d\u0430\u0446\u0438\u0439.</div>';
  h += '<button onclick="pwCopy()" style="width:100%;padding:8px;border-radius:8px;border:1px solid var(--btn);background:transparent;color:var(--btn);font-size:13px;cursor:pointer;">\u2398 \u041a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u0442\u044c (TSV)</button>';
  el.innerHTML = h;
  // Сохраняем TSV для копирования
  var tsv = ['#\t' + params.map(function (p) { return p.name; }).join('\t')];
  tests.forEach(function (t, idx) {
    tsv.push((idx + 1) + '\t' + t.map(function (vi, pi) { return params[pi].vals[vi]; }).join('\t'));
  });
  el.dataset.tsv = tsv.join('\n');
}

function pwCopy() {
  var el = document.getElementById('pw-result');
  var tsv = el ? (el.dataset.tsv || '') : '';
  if (!tsv) return;
  try {
    if (navigator.clipboard) navigator.clipboard.writeText(tsv);
    if (typeof toast === 'function') toast('\u0421\u043a\u043e\u043f\u0438\u0440\u043e\u0432\u0430\u043d\u043e');
  } catch (e) {}
}
