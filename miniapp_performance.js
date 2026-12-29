/* NPCore MiniApp diagnostics. Numbers and fixed categories in memory only. */
(function () {
  'use strict';
  var boot = typeof performance !== 'undefined' ? performance : null;
  var firstPaint = null, modules = Object.create(null);
  var root = null, observer = null, resourceObserver = null, renderPending = false;
  var scriptStats = transferStats(), apiStats = timing(), apiTransfer = transferStats(), groups = Object.create(null);
  var localReads = timing(), todayRender = timing(), switches = timing(), loaders = timing();
  var saves = {confirmed:timing(),queued:timing(),failed:timing()}, actions = {confirmed:timing(),queued:timing(),failed:timing()};
  var tabSequence = 0, lastTab = null;
  var moduleLabels = new Set(['Правописание','Финансы','Пароли','Команды и тестирование','Слежение','Словарь','Хранилище']);
  var tabs = {today:'Сегодня',dayplans:'Планы',reminders:'Напоминания',notes:'Заметки',inbox:'Входящие',memes:'Мемы',todos:'Задачи',
    checks:'Тренировка',checks2:'Чек-листы',calendar:'Календарь',search:'Поиск',birthdays:'Дни рождения',gifts:'Подарки',help:'Команды',
    qa:'Тестирование',dev:'Разработка',system:'Система',shop:'Купить',subs:'Подписки',expenses:'Расходы',meters:'Счётчики',shared:'Общие',
    colleagues:'Коллеги',watch:'Слежение',words:'Словарь',spell:'Правописание',translator:'Переводчик',vault:'Пароли',gpt:'GPT',storage:'Хранилище',
    map:'Карта',calculator:'Калькулятор'};
  function currentTab() { return window.document?.body?.dataset.npView; }
  function ms(value) { return Number.isFinite(value) && value >= 0 ? Math.round(value) : null; }
  function now() { return boot && typeof boot.now === 'function' ? boot.now() : null; }
  function timing() { return {count:0,total:0,max:0,last:null}; }
  function add(stat,value) {
    if (!stat || !Number.isFinite(value) || value < 0) return;
    stat.count++;stat.total+=value;stat.max=Math.max(stat.max,value);stat.last=value;
  }
  function summary(stat) {
    return {count:stat.count,avg:stat.count?ms(stat.total/stat.count):null,max:stat.count?ms(stat.max):null,last:ms(stat.last)};
  }
  function transferStats() { return {count:0,bytes:0,network:0,cached:0,unknown:0}; }
  function transfer(entry) {
    // transferSize includes response headers, including revalidation headers.
    // Zero with a decoded body is a browser cache hit; zero with no body-size
    // information cannot distinguish cache, unsupported timing or empty data.
    if (Number.isFinite(entry.transferSize) && entry.transferSize > 0) return {kind:'network',bytes:entry.transferSize};
    if (entry.transferSize === 0 && entry.decodedBodySize > 0) return {kind:'cached',bytes:0};
    return {kind:'unknown',bytes:null};
  }
  function addTransfer(stat, entry) {
    var result=transfer(entry);stat.count++;stat[result.kind]++;stat.bytes+=result.bytes || 0;
  }
  function category(path) {
    // Only fixed labels leave this function, never the path/query/record ID.
    if (/^\/api\/today$/.test(path)) return 'Сегодня';
    if (/^\/api\/(notes|todos|reminders)(?:\/|$)/.test(path)) return 'Заметки, задачи, напоминания';
    if (/^\/api\/workspace(?:\/|$)/.test(path)) return 'Синхронизация и отправка';
    if (/^\/api\/(shared|dayplans|calendar|records)(?:\/|$)/.test(path)) return 'Планы и списки';
    if (/^\/api\/(quick_parse|quick_assistant|gpt|translator)(?:\/|$)/.test(path)) return 'ИИ и перевод';
    if (/^\/api\/(system|metrics|counts|fx|weather)(?:\/|$)/.test(path)) return 'Сводки и система';
    return 'Другие API';
  }
  function resource(entry, script, api, traffic, perGroup) {
    var target;
    try {target=new URL(entry.name,location.href);}catch(_){return;}
    // Count only requests to the MiniApp's origin. Never retain the URL or
    // any request/response data. Exclude API paths opened as images/frames.
    if(target.origin!==location.origin)return;
    if(entry.initiatorType==='script') {addTransfer(script,entry);return;}
    if(!['fetch','xmlhttprequest'].includes(entry.initiatorType)||!target.pathname.startsWith('/api/'))return;
    // Intentional server wait is not API latency.
    if(/^\/api\/shared\/\d+\/changes$/.test(target.pathname))return;
    if(!Number.isFinite(entry.duration)||entry.duration<0)return;
    add(api,entry.duration);addTransfer(traffic,entry);
    var label=category(target.pathname);
    if(!perGroup[label])perGroup[label]=timing();
    add(perGroup[label],entry.duration);
  }
  function navigation() {
    try {return boot?.getEntriesByType('navigation')[0] || null;}catch(_){return null;}
  }
  function snapshot() {
    var nav=navigation(), scripts=scriptStats, api=apiStats, apiBytes=apiTransfer, perGroup=groups;
    // On older WebViews, read only the entries still held by the browser.
    // A buffered observer collects completed timings without growing our memory.
    if(!resourceObserver){
      scripts=transferStats();api=timing();apiBytes=transferStats();perGroup=Object.create(null);
      try {for(const item of boot?.getEntriesByType('resource') || [])resource(item,scripts,api,apiBytes,perGroup);}catch(_){}
    }else{
      // Include timings that have completed but whose observer callback has
      // not run yet (for example just after a save).
      try {for(const item of resourceObserver.takeRecords())resource(item,scripts,api,apiBytes,perGroup);}catch(_){}
    }
    var slow=Object.entries(perGroup).filter(pair=>pair[1].count).sort((a,b)=>b[1].max-a[1].max)[0];
    var today=window._npcoreTodayPerf;
    return {
      domReady:nav&&nav.domContentLoadedEventEnd>0?ms(nav.domContentLoadedEventEnd):null,
      loaded:nav&&nav.loadEventEnd>0?ms(nav.loadEventEnd):null,
      firstPaint:ms(firstPaint),todayReady:ms(today?.settled),todayRendered:ms(today?.render),
      html:nav?transfer(nav):{kind:'unknown',bytes:null},
      scripts:Object.assign({},scripts),api:Object.assign(summary(api),{traffic:Object.assign({},apiBytes),
        slow:slow?{label:slow[0],max:ms(slow[1].max)}:null,buffered:!!resourceObserver}),
      localReads:Object.assign(summary(localReads),{count:localReads.count+(window._npcoreEarlyCache||0)}),
      render:summary(todayRender),switches:summary(switches),loaders:summary(loaders),lastTab:lastTab?Object.assign({},lastTab):null,
      saves:Object.fromEntries(Object.entries(saves).map(([k,v])=>[k,summary(v)])),
      actions:Object.fromEntries(Object.entries(actions).map(([k,v])=>[k,summary(v)])),
      lazy:Object.assign({},modules)
    };
  }
  function fmt(value) { return value===null?'нет данных':value+' мс'; }
  function bytes(value) {
    if(value===null)return 'нет данных';
    if(value<1024)return value+' Б';
    return (value/1024).toLocaleString('ru-RU',{maximumFractionDigits:1})+' КиБ';
  }
  function stats(s) {
    return s.count?'посл. '+fmt(s.last)+' · сред. '+fmt(s.avg)+' · макс. '+fmt(s.max)+' ('+s.count+')':'нет замеров';
  }
  function render() {
    if(currentTab()!=='system')return;
    var host=document.getElementById('system-list');if(!host)return;
    if(!root || !host.contains(root)){
      root=document.createElement('section');root.id='np-startup-performance';
      root.style.cssText='margin:12px 0;padding:12px;border-radius:12px;background:var(--secondary);border:1px solid var(--border);color:var(--text);min-width:0;max-width:100%;box-sizing:border-box;overflow-wrap:anywhere';
      var title=document.createElement('strong');title.textContent='⚡ Скорость открытия MiniApp';
      var details=document.createElement('div');details.id='np-startup-performance-data';
      details.style.cssText='font-size:12px;line-height:1.55;min-width:0;overflow-wrap:anywhere';
      var help=document.createElement('div');
      help.textContent='Замеры браузера, не время CPU сервера. Передача включает заголовки; ноль без размера тела — нет данных. Только текущий сеанс, без текстов и адресов запросов. Данные никуда не отправляются.';
      help.style.cssText='font-size:11px;color:var(--hint);line-height:1.5;margin-top:8px';
      root.append(title,details,help);host.appendChild(root);
    }
    var data=snapshot(),content=root.querySelector('#np-startup-performance-data');
    var sections=[
      ['Открытие · от начала навигации',[
        'Готовность страницы (DOMContentLoaded): '+fmt(data.domReady),
        'Завершение загрузки (load): '+fmt(data.loaded),
        'Первое содержимое (FCP): '+fmt(data.firstPaint),
        data.todayReady===null?'«Сегодня»: нет замера открытия':(data.todayRendered===null?'«Сегодня» завершение попытки (без отрисовки): ':'«Сегодня» завершение отрисовки DOM: ')+fmt(data.todayReady),
        'HTML: '+(data.html.kind==='cached'?'кэш браузера · 0 Б':data.html.kind==='unknown'?'нет данных о передаче':bytes(data.html.bytes)+' по сети'),
        'JS с этого сервера · '+data.scripts.count+' загрузок · '+(data.scripts.unknown===data.scripts.count&&data.scripts.count?'нет размера передачи':'учтено '+bytes(data.scripts.bytes)),
        'JS: с передачей '+data.scripts.network+' · кэш '+data.scripts.cached+' · неизвестно '+data.scripts.unknown
      ]],
      ['HTTP API · от запроса до конца ответа',[
        'Запросы с измеренным временем: '+data.api.count+(data.api.buffered?'':' (доступные записи браузера)'),
        'Длительность: '+stats(data.api),
        'С передачей '+data.api.traffic.network+' · кэш браузера '+data.api.traffic.cached+' · неизвестно '+data.api.traffic.unknown,
        data.api.slow?'Самый долгий ответ: '+data.api.slow.label+' · '+fmt(data.api.slow.max):'Самый долгий ответ: нет данных',
        'Локальная копия после ошибки чтения: '+data.localReads.count+' · '+(data.localReads.last===null?'нет замера времени':'посл. чтение '+fmt(data.localReads.last))
      ]],
      ['Интерфейс · не время сети',[
        'Обновление DOM «Сегодня»: '+(data.render.count?stats(data.render):fmt(data.todayRendered)),
        'Логика переключения разделов и DOM: '+stats(data.switches),
        data.lastTab?'Последний переход: '+data.lastTab.label+' · '+fmt(data.lastTab.ms):'Последний переход: нет замера',
        'Завершение загрузчика от начала перехода: '+stats(data.loaders)+' (в том числе ошибки)'
      ]],
      ['Подтверждение действий · до ответа приложению',[
        'Записи, подтверждённые сервером: '+stats(data.saves.confirmed),
        'Записи в локальной очереди, ещё не подтверждены: '+stats(data.saves.queued),
        'Записи без подтверждения: '+stats(data.saves.failed),
        'Действия «Сегодня», подтверждённые сервером: '+stats(data.actions.confirmed),
        'Действия «Сегодня» в очереди: '+stats(data.actions.queued),
        'Действия «Сегодня» без подтверждения: '+stats(data.actions.failed)
      ]]
    ];
    var lazy=Object.entries(data.lazy).map(([name,value])=>'Модуль «'+name+'»: '+fmt(value));
    sections.push(['Модули по запросу · загрузка и инициализация',lazy.length?lazy:['Нет замеров в этом сеансе']]);
    // Do not rewrite the panel when the same metrics are already rendered.
    var signature=JSON.stringify(sections);
    if(content._npPerfSignature===signature)return;
    content._npPerfSignature=signature;
    var fragment=document.createDocumentFragment();
    for(var [label,lines] of sections){
      var heading=document.createElement('div');heading.textContent=label;heading.style.cssText='font-weight:600;margin:10px 0 3px;color:var(--text)';
      fragment.append(heading);
      for(var line of lines){var row=document.createElement('div');row.textContent=line;fragment.append(row);}
    }
    content.replaceChildren(fragment);
  }
  function refresh() {
    // Coalesce updates while visible. Do not schedule work on other tabs.
    if(currentTab()!=='system'||renderPending)return;
    renderPending=true;setTimeout(function(){renderPending=false;render();},100);
  }
  function moduleLoaded(name,duration) {
    if(!moduleLabels.has(name))return;
    var value=ms(duration);if(value!==null)modules[name]=value;refresh();
  }
  function tabStarted(tab) {
    if(!Object.hasOwn(tabs,tab)||!currentTab()||currentTab()===tab)return null;
    return {sequence:++tabSequence,tab:tab,time:now()};
  }
  function tabFinished(token, completion) {
    if(!token || token.sequence!==tabSequence || currentTab()!==token.tab || token.time===null)return;
    var elapsed=now()-token.time;add(switches,elapsed);lastTab={label:tabs[token.tab],ms:ms(elapsed)};
    if(completion&&typeof completion.then==='function'){
      var settle=function(){if(token.sequence===tabSequence&&currentTab()===token.tab){add(loaders,now()-token.time);refresh();}};
      completion.then(settle,settle);
    }
    refresh();
  }
  function outcome(group,status,duration){if(Object.hasOwn(group,status)){add(group[status],duration);refresh();}}
  window.NPMiniappPerformance={snapshot:snapshot,onTab:tab=>{if(tab==='system')render();},
    moduleLoaded:moduleLoaded,tabStarted:tabStarted,tabFinished:tabFinished,
    localRead:duration=>{add(localReads,duration);refresh();},todayRendered:duration=>{add(todayRender,duration);refresh();},
    saved:(status,duration)=>outcome(saves,status,duration),action:(status,duration)=>outcome(actions,status,duration)};
  if(Number.isFinite(window._npcoreTodayPerf?.render))add(todayRender,window._npcoreTodayPerf.render);
  for(var name of moduleLabels){const duration=ms(window._npcoreEarlyLazy?.[name]);if(duration!==null)modules[name]=duration;}
  try {
    var first=boot?.getEntriesByType('paint').find(entry=>entry.name==='first-contentful-paint');
    if(first)firstPaint=first.startTime;
  }catch(_){}
  if(typeof PerformanceObserver==='function'){
    try{
      var po=new PerformanceObserver(list=>{for(const entry of list.getEntries())if(entry.name==='first-contentful-paint')firstPaint=entry.startTime;refresh();});
      po.observe({type:'paint',buffered:true});
    }catch(_){}
    try{
      var ro=new PerformanceObserver(list=>{for(const entry of list.getEntries())resource(entry,scriptStats,apiStats,apiTransfer,groups);refresh();});
      if(!PerformanceObserver.supportedEntryTypes||PerformanceObserver.supportedEntryTypes.includes('resource')){ro.observe({type:'resource',buffered:true});resourceObserver=ro;}
    }catch(_){}
  }
  window.addEventListener('npcore-today-settled',refresh);
  function install(){
    var host=document.getElementById('system-list');
    if(host&&typeof MutationObserver==='function'){
      observer=new MutationObserver(records=>{if(records.some(r=>r.type==='childList'&&!r.target.closest?.('#np-startup-performance')))refresh();});
      observer.observe(host,{childList:true});
    }
    render();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',install,{once:true});else install();
  window.addEventListener('load',refresh);
})();
