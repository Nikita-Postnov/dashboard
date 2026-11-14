/* NPCore: самодиагностика с безопасной служебной SQLite-проверкой без пользовательских записей. */
(function () {
  'use strict';

  var state = {
    started:Date.now(),slowRequests:0,failedResponses:0,jsErrors:0,
    online:navigator.onLine !== false,lastCheck:0,lastLatency:null,
    healthy:null,consecutiveFailures:0,fullChecks:null,lastFull:0
  };
  var checking=null;
  var fullChecking=null;
  var mounted=null;

  function snapshot() {
    return {
      online:state.online,healthy:state.healthy,
      lastCheck:state.lastCheck,lastLatency:state.lastLatency,
      consecutiveFailures:state.consecutiveFailures,
      slowRequests:state.slowRequests,failedResponses:state.failedResponses,
      jsErrors:state.jsErrors,lastFull:state.lastFull,
      fullChecks:state.fullChecks ? state.fullChecks.map(function (entry) {
        return {id:entry.id,status:entry.status};
      }) : null
    };
  }

  function reportText() {
    var result=['Самодиагностика NPCore'];
    if (!state.lastFull || !state.fullChecks) {
      result.push('Полная проверка ещё не запускалась');
    } else {
      result.push('Проверено: '+new Date(state.lastFull).toLocaleString('ru-RU'));
      state.fullChecks.forEach(function (entry) {
        result.push(entry.label+': '+entry.message);
      });
    }
    result.push('Ошибки JavaScript: '+state.jsErrors);
    result.push('Медленные запросы: '+state.slowRequests);
    result.push('Ответы HTTP 5xx: '+state.failedResponses);
    return result.join('\n');
  }

  function render() {
    if (typeof currentTab === 'undefined' || currentTab !== 'system') return;
    var host=document.getElementById('system-list');
    if (!host) return;
    var root=document.getElementById('np-client-diagnostics');
    if (!root || !host.contains(root)) {
      root=document.createElement('section');
      root.id='np-client-diagnostics';
      root.style.cssText='padding:12px;margin:12px 0;border:1px solid var(--border);' +
        'border-radius:12px;background:var(--card);color:var(--text)';
      var title=document.createElement('strong');
      title.textContent='Диагностика MiniApp';
      var info=document.createElement('p');
      info.id='np-client-diagnostics-info';
      info.setAttribute('role','status');
      info.style.cssText='font-size:13px;white-space:pre-line;margin:10px 0';
      var report=document.createElement('div');
      report.id='np-client-diagnostics-report';
      report.setAttribute('aria-live','polite');
      report.style.cssText='font-size:13px;line-height:1.6;white-space:pre-line;margin:8px 0';
      var actions=document.createElement('div');
      actions.style.cssText='display:flex;gap:8px;flex-wrap:wrap';
      var check=document.createElement('button');
      check.type='button';
      check.id='np-client-diagnostics-check';
      check.textContent='Запустить самодиагностику';
      check.onclick=function () { runFull(); };
      var copy=document.createElement('button');
      copy.type='button';
      copy.id='np-client-diagnostics-copy';
      copy.textContent='Скопировать отчёт';
      copy.onclick=function () { copyReport(); };
      actions.append(check,copy);
      root.append(title,info,report,actions);
      host.prepend(root);
    }

    var label=document.getElementById('np-client-diagnostics-info');
    if (!label) return;
    var health=state.healthy === true ? 'сервер отвечает' :
      state.healthy === false ? 'нет подтверждённого ответа' : 'не проверен';
    var last=state.lastCheck ? new Date(state.lastCheck).toLocaleTimeString('ru-RU') : '—';
    label.textContent=[
      'Сеть: '+(state.online ? 'подключена' : 'нет соединения'),
      'Сервер: '+health+' · проверка '+last,
      'Ответ: '+(state.lastLatency === null ? '—' : state.lastLatency+' мс'),
      'Медленные запросы (>2,5 с): '+state.slowRequests,
      'Ошибки HTTP 5xx: '+state.failedResponses,
      'Ошибки JavaScript (с момента открытия): '+state.jsErrors
    ].join('\n');

    var detail=document.getElementById('np-client-diagnostics-report');
    if (detail) {
      if (fullChecking && !state.fullChecks) {
        detail.textContent='Проверяю интерфейс, авторизованный API и локальное сохранение…';
      } else if (!state.fullChecks) {
        detail.textContent='Полная проверка ещё не запускалась. Пользовательские записи не изменяются.';
      } else {
        var status={'ok':'✓','warning':'!','error':'✕','info':'·'};
        var verdict=state.fullChecks.some(function (entry) { return entry.status==='error'; })
          ? 'Обнаружены проблемы'
          : state.fullChecks.some(function (entry) { return entry.status==='warning'; })
            ? 'Есть предупреждения' : 'Доступные проверки пройдены';
        detail.textContent=verdict+'\n'+state.fullChecks.map(function (entry) {
          return (status[entry.status] || '?')+' '+entry.label+': '+entry.message;
        }).join('\n');
      }
    }
    var button=document.getElementById('np-client-diagnostics-check');
    if (button) button.disabled=!!fullChecking;
    mounted=root;
  }

  async function checkHealth() {
    if (checking) return checking;
    if (navigator.onLine === false) {
      state.online=false;
      state.healthy=false;
      state.consecutiveFailures++;
      state.lastCheck=Date.now();
      render();
      return false;
    }
    checking=(async function () {
      var controller=new AbortController();
      var timeout=setTimeout(function () { controller.abort(); },6500);
      var start=performance.now();
      try {
        var response=await fetch('/api/health',{
          cache:'no-store',signal:controller.signal
        });
        var data=await response.json();
        if (!response.ok || data.ok !== true) throw Error('Health response unavailable');
        state.online=true;
        state.healthy=true;
        state.consecutiveFailures=0;
        state.lastLatency=Math.round(performance.now()-start);
        return true;
      } catch (_) {
        state.healthy=false;
        state.lastLatency=null;
        state.consecutiveFailures++;
        return false;
      } finally {
        clearTimeout(timeout);
        state.lastCheck=Date.now();
      }
    })();
    try { return await checking; }
    finally { checking=null;render(); }
  }

  function checkStorage() {
    var name='npcore-diagnostic-'+Date.now()+'-'+Math.random().toString(36).slice(2);
    try {
      var storage=window.localStorage;
      storage.setItem(name,'test');
      var correct=storage.getItem(name)==='test';
      storage.removeItem(name);
      return correct;
    } catch (_) {
      try {window.localStorage.removeItem(name);} catch (ignored) {}
      return false;
    }
  }

  async function checkAuthorizedApi() {
    var controller=new AbortController();
    var timeout=setTimeout(function () {controller.abort();},6500);
    try {
      var response=await fetch('/api/counts',{
        method:'GET',cache:'no-store',signal:controller.signal
      });
      if (response.status===401 || response.status===403) {
        return {id:'api',label:'Вход и личный API',status:'error',
          message:'Не удалось подтвердить вход. Открой MiniApp заново из бота'};
      }
      if (!response.ok) throw Error('API not available');
      var data=await response.json();
      if (!data || typeof data!=='object' ||
          !Number.isFinite(data.reminders) || !Number.isFinite(data.todos)) {
        throw Error('Incorrect API shape');
      }
      return {id:'api',label:'Вход и личный API',status:'ok',
        message:'Доступ подтверждён, данные личного API доступны'};
    } catch (_) {
      return {id:'api',label:'Вход и личный API',status:'error',
        message:'Запрос не завершился. Проверь соединение и повтори'};
    } finally {
      clearTimeout(timeout);
    }
  }

  async function checkServerWrite() {
    var controller=new AbortController();
    var timeout=setTimeout(function () {controller.abort();},9500);
    try {
      // Создаётся только изолированная служебная запись. Сервер удаляет её.
      var response=await fetch('/api/diagnostics/storage-write',{
        method:'POST',cache:'no-store',
        headers:{'Content-Type':'application/json'},
        body:'{}',
        signal:controller.signal
      });
      if (response.status===401 || response.status===403) {
        return {id:'save',label:'Сохранение записей на сервере',status:'error',
          message:'Сессия недействительна. Открой MiniApp заново из бота'};
      }
      if (!response.ok) throw Error('storage unavailable');
      var data=await response.json();
      if (!data || data.ok!==true || data.write!==true ||
          data.read!==true || data.delete!==true) {
        throw Error('probe incomplete');
      }
      return {id:'save',label:'Сохранение записей на сервере',status:'ok',
        message:'Служебная запись создана, прочитана и удалена; личные данные не затронуты'};
    } catch (_) {
      return {id:'save',label:'Сохранение записей на сервере',status:'error',
        message:'Запись, чтение или удаление не подтверждены. Повтори проверку'};
    } finally {
      clearTimeout(timeout);
    }
  }

  async function runFull() {
    if (fullChecking) return fullChecking;
    fullChecking=(async function () {
      var rows=[];
      var mandatory=['today-list','reminders-list','todos-list','system-list'];
      var missing=mandatory.filter(function (id) {return !document.getElementById(id);});
      rows.push({id:'ui',label:'Загрузка интерфейса',
        status:missing.length ? 'error':'ok',
        message:missing.length ? 'Часть основных разделов отсутствует' : 'Основные разделы доступны'});

      var storageOk=checkStorage();
      rows.push({id:'storage',label:'Локальное сохранение',
        status:storageOk ? 'ok':'warning',
        message:storageOk ? 'Чтение и запись временной проверки работают' :
          'Хранилище браузера недоступно. Черновики могут не сохраняться'});

      var serverOk=await checkHealth();
      rows.push({id:'server',label:'Соединение с сервером',
        status:serverOk ? 'ok':'error',
        message:serverOk ? 'Сервер отвечает' : 'Сервер не подтвердил доступность'});

      var apiResult;
      if (navigator.onLine === false) {
        apiResult={id:'api',label:'Вход и личный API',status:'error',
          message:'Нет подключения к сети'};
      } else {
        apiResult=await checkAuthorizedApi();
      }
      rows.push(apiResult);

      rows.push({id:'js',label:'Ошибки JavaScript',
        status:state.jsErrors ? 'warning':'ok',
        message:state.jsErrors ?
          'Зафиксированы ошибки: '+state.jsErrors+'. Перезапусти MiniApp при повторении' :
          'С момента открытия ошибок не обнаружено'});

      if (!serverOk || apiResult.status!=='ok') {
        rows.push({id:'save',label:'Сохранение записей на сервере',
          status:'warning',message:'Пропущено: сначала восстанови соединение и авторизацию'});
      } else {
        rows.push(await checkServerWrite());
      }

      state.lastFull=Date.now();
      state.fullChecks=rows;
      return !rows.some(function (entry) {return entry.status==='error';});
    })();
    render();
    try {return await fullChecking;}
    finally {fullChecking=null;render();}
  }

  async function copyReport() {
    var button=document.getElementById('np-client-diagnostics-copy');
    try {
      if (!navigator.clipboard || !navigator.clipboard.writeText) throw Error('clipboard unavailable');
      await navigator.clipboard.writeText(reportText());
      if (button) button.textContent='Отчёт скопирован';
    } catch (_) {
      if (button) button.textContent='Копирование недоступно';
    }
  }

  window.NPDiagnostics={
    snapshot:snapshot,check:checkHealth,render:render,
    runFull:runFull,report:reportText,copyReport:copyReport
  };
  window.addEventListener('error',function () {state.jsErrors++;render();});
  window.addEventListener('unhandledrejection',function () {state.jsErrors++;render();});
  window.addEventListener('online',function () {state.online=true;checkHealth();});
  window.addEventListener('offline',function () {
    state.online=false;state.healthy=false;state.lastLatency=null;render();
  });
  if (typeof PerformanceObserver!=='undefined') {
    try {
      var observer=new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (entry) {
          try {
            var url=new URL(entry.name,location.href);
            if (url.origin!==location.origin || !url.pathname.startsWith('/api/')) return;
            if (entry.duration>2500) state.slowRequests++;
            if (entry.responseStatus>=500) state.failedResponses++;
          } catch (_) {}
        });
        if (mounted && mounted.isConnected) render();
      });
      observer.observe({type:'resource',buffered:true});
      window.addEventListener('pagehide',function () {observer.disconnect();});
    } catch (_) {}
  }
  document.addEventListener('click',function (event) {
    if (event.target && event.target.closest('.tab[data-tab="system"]')) {
      setTimeout(render,150);
      setTimeout(render,800);
    }
  });
  document.addEventListener('visibilitychange',function () {
    if (!document.hidden && Date.now()-state.lastCheck>60000) checkHealth();
    if (!document.hidden) render();
  });
  setInterval(function () {
    if (document.hidden) return;
    if (Date.now()-state.lastCheck>90000) checkHealth();
    render();
  },20000);
  setTimeout(function () {if (!document.hidden) checkHealth();},800);
})();
