/* NPCore: private, lightweight client diagnostics without payloads or identifiers. */
(function () {
  'use strict';
  var state = {
    started:Date.now(), slowRequests:0, failedResponses:0, jsErrors:0,
    online:navigator.onLine !== false, lastCheck:0, lastLatency:null,
    healthy:null, consecutiveFailures:0
  };
  var checking = null;
  var mounted = null;
  function snapshot() {
    return {
      online:state.online, healthy:state.healthy,
      lastCheck:state.lastCheck, lastLatency:state.lastLatency,
      consecutiveFailures:state.consecutiveFailures,
      slowRequests:state.slowRequests, failedResponses:state.failedResponses,
      jsErrors:state.jsErrors
    };
  }
  function render() {
    if (typeof currentTab === 'undefined' || currentTab !== 'system') return;
    var host = document.getElementById('system-list');
    if (!host) return;
    var root = document.getElementById('np-client-diagnostics');
    if (!root) {
      root = document.createElement('section');
      root.id = 'np-client-diagnostics';
      root.style.cssText = 'padding:12px;margin:12px 0;border:1px solid var(--border);' +
        'border-radius:12px;background:var(--card);color:var(--text)';
      var title = document.createElement('strong');
      title.textContent = 'Диагностика MiniApp';
      var info = document.createElement('p');
      info.id = 'np-client-diagnostics-info';
      info.setAttribute('role','status');
      info.style.cssText = 'font-size:13px;white-space:pre-line;margin:10px 0';
      var check = document.createElement('button');
      check.type = 'button';
      check.id = 'np-client-diagnostics-check';
      check.textContent = 'Проверить соединение';
      check.onclick = function () { checkHealth(); };
      root.append(title,info,check);
      host.prepend(root);
    }
    var label = document.getElementById('np-client-diagnostics-info');
    if (!label) return;
    var health = state.healthy === true ? 'сервер отвечает' :
      state.healthy === false ? 'нет подтверждённого ответа' : 'не проверен';
    var last = state.lastCheck ? new Date(state.lastCheck).toLocaleTimeString('ru-RU') : '—';
    label.textContent = [
      'Сеть: ' + (state.online ? 'подключена' : 'нет соединения'),
      'Сервер: ' + health + ' · проверка ' + last,
      'Ответ: ' + (state.lastLatency === null ? '—' : state.lastLatency + ' мс'),
      'Медленные запросы (>2,5 с): ' + state.slowRequests,
      'Ошибки HTTP 5xx: ' + state.failedResponses,
      'Ошибки JavaScript (с момента открытия): ' + state.jsErrors
    ].join('\n');
    var button = document.getElementById('np-client-diagnostics-check');
    if (button) button.disabled = !!checking;
    mounted = root;
  }
  async function checkHealth() {
    if (checking) return checking;
    if (navigator.onLine === false) {
      state.online = false;
      state.healthy = false;
      state.consecutiveFailures++;
      state.lastCheck = Date.now();
      render();
      return false;
    }
    checking = (async function () {
      var controller = new AbortController();
      var timeout = setTimeout(function () { controller.abort(); },6500);
      var start = performance.now();
      try {
        var response = await fetch('/api/health', {
          cache:'no-store',signal:controller.signal
        });
        var data = await response.json();
        if (!response.ok || data.ok !== true) throw Error('Health response unavailable');
        state.online = true;
        state.healthy = true;
        state.consecutiveFailures = 0;
        state.lastLatency = Math.round(performance.now() - start);
        return true;
      } catch (_) {
        state.healthy = false;
        state.lastLatency = null;
        state.consecutiveFailures++;
        return false;
      } finally {
        clearTimeout(timeout);
        state.lastCheck = Date.now();
      }
    })();
    try { return await checking; }
    finally { checking = null; render(); }
  }
  window.NPDiagnostics = {snapshot:snapshot,check:checkHealth,render:render};
  window.addEventListener('error',function () { state.jsErrors++; render(); });
  window.addEventListener('unhandledrejection',function () { state.jsErrors++; render(); });
  window.addEventListener('online',function () { state.online = true; checkHealth(); });
  window.addEventListener('offline',function () {
    state.online = false;
    state.healthy = false;
    state.lastLatency = null;
    render();
  });
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      var observer = new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (entry) {
          try {
            var url = new URL(entry.name,location.href);
            if (url.origin !== location.origin || !url.pathname.startsWith('/api/')) return;
            if (entry.duration > 2500) state.slowRequests++;
            if (entry.responseStatus >= 500) state.failedResponses++;
          } catch (_) {}
        });
        if (mounted && mounted.isConnected) render();
      });
      observer.observe({type:'resource',buffered:true});
      window.addEventListener('pagehide',function () { observer.disconnect(); });
    } catch (_) {}
  }
  document.addEventListener('click',function (event) {
    if (event.target && event.target.closest('.tab[data-tab="system"]')) {
      setTimeout(render,150);
      setTimeout(render,800);
    }
  });
  document.addEventListener('visibilitychange',function () {
    if (!document.hidden && Date.now()-state.lastCheck > 60000) checkHealth();
    if (!document.hidden) render();
  });
  setInterval(function () {
    if (document.hidden) return;
    if (Date.now()-state.lastCheck > 90000) checkHealth();
    render();
  },20000);
  setTimeout(function () { if (!document.hidden) checkHealth(); },800);
})();
