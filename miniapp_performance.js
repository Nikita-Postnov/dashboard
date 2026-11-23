/* NPCore MiniApp startup and on-demand loading diagnostics, local-only. */
(function () {
  'use strict';
  var boot = typeof performance !== 'undefined' ? performance : null;
  var firstPaint = 0, todayReady = 0, modules = Object.create(null);
  var root = null, observer = null;
  function currentTab() {
    return document.body && document.body.dataset.npView;
  }
  function milliseconds(value) {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  }
  function navigation() {
    if (!boot || typeof boot.getEntriesByType !== 'function') return null;
    try { return boot.getEntriesByType('navigation')[0] || null; }
    catch (_) { return null; }
  }
  function snapshot() {
    var nav = navigation();
    var resources = boot && typeof boot.getEntriesByType === 'function'
      ? boot.getEntriesByType('resource') : [];
    var js = resources.filter(function (item) {
      return /^https?:/.test(item.name) && /\.js(?:\?|$)/.test(item.name);
    });
    return {
      domReady: nav ? milliseconds(nav.domContentLoadedEventEnd) : null,
      loaded: nav ? milliseconds(nav.loadEventEnd) : null,
      firstPaint: milliseconds(firstPaint),
      todayReady: milliseconds(todayReady),
      pageTransferKb: nav && nav.transferSize ? Math.round(nav.transferSize / 1024) : null,
      scripts: js.length,
      scriptTransferKb: Math.round(js.reduce(function (sum, item) {
        return sum + (item.transferSize || 0);
      }, 0) / 1024),
      lazy: Object.assign({}, modules)
    };
  }
  function format(value) {
    return value === null ? 'нет данных' : value + ' мс';
  }
  function render() {
    if (currentTab() !== 'system') return;
    var host = document.getElementById('system-list');
    if (!host) return;
    if (!root || !host.contains(root)) {
      root = document.createElement('section');
      root.id = 'np-startup-performance';
      root.style.cssText = 'margin:12px 0;padding:12px;border-radius:12px;' +
        'background:var(--secondary);border:1px solid var(--border);color:var(--text)';
      var title = document.createElement('strong');
      title.textContent = '⚡ Скорость открытия MiniApp';
      var details = document.createElement('p');
      details.id = 'np-startup-performance-data';
      details.style.cssText = 'font-size:12px;line-height:1.7;white-space:pre-line;margin:7px 0';
      var help = document.createElement('div');
      help.textContent = 'Замеры сделаны на этом устройстве. Данные никуда не отправляются.';
      help.style.cssText = 'font-size:11px;opacity:.75';
      root.append(title, details, help);
      host.appendChild(root);
    }
    var data = snapshot();
    var lines = [
      'Готовность страницы: ' + format(data.domReady),
      'Завершение загрузки: ' + format(data.loaded),
      'Первая отрисовка: ' + format(data.firstPaint),
      'Готовность «Сегодня»: ' + format(data.todayReady),
      'HTML по сети: ' + (data.pageTransferKb === null ? 'из кэша / нет данных' : data.pageTransferKb + ' КБ'),
      'JS-запросов: ' + data.scripts + ', получено: ' + data.scriptTransferKb + ' КБ'
    ];
    Object.keys(data.lazy).forEach(function (name) {
      lines.push('Модуль «' + name + '»: ' + format(data.lazy[name]));
    });
    root.querySelector('#np-startup-performance-data').textContent = lines.join('\n');
  }
  function onTab(tab) {
    if (tab === 'system') render();
  }
  function moduleLoaded(name, duration) {
    if (!/^(Правописание|Финансы)$/.test(name)) return;
    var value = milliseconds(duration);
    if (value !== null) modules[name] = value;
    render();
  }
  window.NPMiniappPerformance = {snapshot:snapshot, onTab:onTab, moduleLoaded:moduleLoaded};
  if (boot && typeof boot.getEntriesByType === 'function') {
    try {
      var paints = boot.getEntriesByType('paint');
      var first = paints.find(function (entry) { return entry.name === 'first-contentful-paint'; });
      if (first) firstPaint = first.startTime;
    } catch (_) {}
  }
  if (typeof PerformanceObserver === 'function') {
    try {
      var po = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (entry) {
          if (entry.name === 'first-contentful-paint') firstPaint = entry.startTime;
        });
        render();
      });
      po.observe({type:'paint', buffered:true});
    } catch (_) {}
  }
  window.addEventListener('npcore-today-settled',function () {
    if (!todayReady && boot) todayReady = boot.now();
    render();
  });
  if (window._npcoreTodaySettled && boot) todayReady = boot.now();
  function install() {
    var host = document.getElementById('system-list');
    if (host && typeof MutationObserver === 'function') {
      observer = new MutationObserver(function (records) {
        if (records.some(function (record) {
          return record.type === 'childList' && !record.target.closest?.('#np-startup-performance');
        })) render();
      });
      observer.observe(host, {childList:true});
    }
    render();
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded',install,{once:true});
  else install();
  window.addEventListener('load',render);
})();
