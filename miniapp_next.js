/* NPCore MiniApp: compact mobile navigation, unified data search and GPT sync. */
(function () {
  'use strict';
  const N = window.NPMiniappNext = {};
  const kinds = ['notes','todos','checks','reminders','expenses','calendar','gpt'];
  const names = {notes:'Заметки',todos:'Задачи',checks:'Чек-листы',
    reminders:'Напоминания',expenses:'Расходы',calendar:'Календарь',gpt:'GPT-чаты'};
  const tabs = {notes:'notes',todos:'todos',checks:'checks',reminders:'reminders',
    expenses:'expenses',calendar:'calendar',gpt:'gpt'};
  const make = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const store = () => window.NPNextPersonalStorage || null;
  const notify = s => { if (typeof window.toast === 'function') window.toast(s); };
  let toolbar, navBtn, contextBar, compact = false, expanded = false;
  let panel, queryInput, tabResults, results, filter = '', timer, controller;
  let syncEnabled = false, syncBusy = false, syncTimer, dirty = 0, retry = false, applying = false;

  function css() {
    const s = document.createElement('style');
    s.id = 'np-next-style';
    s.textContent = [
      '#np-next-toolbar{position:sticky;top:0;z-index:80;display:flex;gap:12px;align-items:stretch;padding:10px 2px 12px;background:var(--bg);border-bottom:1px solid var(--border)}',
      '#np-next-toolbar button{flex:1 1 0;min-width:0;min-height:56px;border:2px solid var(--border);border-radius:14px;background:var(--secondary);color:var(--text);padding:12px 14px;font:inherit;font-size:16px;font-weight:750;line-height:1.2;letter-spacing:.01em;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.18);cursor:pointer}',
      '#np-next-toolbar button:focus-visible{outline:3px solid var(--link);outline-offset:2px}',
      '#np-next-actions button{border:1px solid var(--border);border-radius:10px;background:var(--secondary);color:var(--text);padding:9px 10px;min-height:40px;font-size:13px}',
      '#npcore-miniapp body.np-next-compact:not(.np-next-nav-open) .np-tab-search ~ .tabs,#npcore-miniapp body.np-next-compact:not(.np-next-nav-open) .np-tab-search,#npcore-miniapp body.np-next-compact:not(.np-next-nav-open) #np-tab-search-empty{display:none!important}',
      '#np-next-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}#np-next-actions[hidden]{display:none!important}',
      '#np-next-actions span{font-size:12px;color:var(--hint)}',
      '#np-next-panel[hidden]{display:none!important}',
      '#np-next-panel{position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,.72);padding:12px;display:flex;align-items:flex-start;justify-content:center}',
      '#np-next-dialog{width:100%;max-width:650px;max-height:94dvh;display:flex;flex-direction:column;border-radius:15px;background:var(--bg);color:var(--text);border:1px solid var(--border);overflow:hidden}',
      '#np-next-head{display:flex;align-items:center;gap:7px;padding:12px;border-bottom:1px solid var(--border)}#np-next-head strong{flex:1}',
      '#np-next-head button{background:none;border:0;color:var(--text);font-size:23px}',
      '#np-next-query{margin:11px;padding:10px;min-height:44px;border:1px solid var(--border);border-radius:10px;background:var(--secondary);color:var(--text);font-size:16px}',
      '#np-next-filters{display:flex;gap:6px;overflow-x:auto;padding:0 10px 8px}',
      '#np-next-filters button{flex:none;font-size:12px;border-radius:15px;padding:7px 9px;background:var(--secondary);color:var(--text);border:1px solid var(--border)}',
      '#np-next-filters button[aria-pressed=true]{border-color:var(--link);color:var(--link)}',
      '#np-next-tabs[hidden]{display:none!important}',
      '#np-next-tabs{padding:3px 12px 12px;max-height:29dvh;overflow-y:auto;overscroll-behavior:contain}',
      '#np-next-tab-title{font-size:13px;font-weight:700;color:var(--hint);margin:0 0 9px}',
      '#np-next-tab-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}',
      '#np-next-tabs button{display:flex;gap:7px;align-items:center;justify-content:center;min-width:0;min-height:46px;padding:10px 9px;border:1px solid var(--border);border-radius:12px;background:var(--secondary);color:var(--text);font:inherit;font-size:14px;line-height:1.25;cursor:pointer;overflow-wrap:anywhere}',
      '#np-next-tabs button:focus-visible{outline:3px solid var(--link);outline-offset:1px}',
      '#np-next-tabs .np-next-tab-icon{flex:none;font-size:17px}',
      '#np-next-results{overflow:auto;padding:8px 12px 16px;overscroll-behavior:contain}',
      '.np-next-group{font-size:13px;font-weight:650;color:var(--hint);margin:11px 0 6px}',
      '.np-next-hit{padding:10px;border:1px solid var(--border);border-radius:10px;background:var(--secondary);margin-bottom:8px;overflow-wrap:anywhere}',
      '.np-next-hit p{font-size:13px;line-height:1.45;white-space:pre-wrap;margin:0}',
      '.np-next-hit mark{background:rgba(158,110,225,.3);color:inherit}',
      '.np-next-controls{display:flex;gap:7px;margin-top:7px}',
      '.np-next-controls button{border:1px solid var(--border);border-radius:9px;background:var(--card);color:var(--text);padding:7px 10px;font-size:12px}',
      '#np-next-sync-status{font-size:11px;color:var(--hint)}',
      '@media(max-width:380px){#np-next-toolbar{gap:8px}#np-next-toolbar button{font-size:15px;padding:11px 9px;min-height:52px}}'
    ].join('');
    document.head.appendChild(s);
  }

  function buildToolbar() {
    if (toolbar) return;
    const navSearch = document.querySelector('.np-tab-search');
    const tabsMenu = document.querySelector('.tabs');
    if (!navSearch || !tabsMenu) return;
    if (!tabsMenu.id) tabsMenu.id = 'np-next-tab-menu';
    compact = window.matchMedia?.('(max-width:768px)').matches ?? true;
    const saved = store()?.getItem('np-next-compact-v1');
    if (saved === '0' || saved === '1') compact = saved === '1';
    document.body.classList.toggle('np-next-compact', compact);
    toolbar = make('div'); toolbar.id = 'np-next-toolbar';
    navBtn = make('button','☰ Разделы'); navBtn.type='button';
    navBtn.id='np-next-menu-button';
    navBtn.setAttribute('aria-controls',tabsMenu.id);
    navBtn.setAttribute('aria-expanded',String(!compact));
    navBtn.onclick = () => {
      if (!compact) compact = true;
      else expanded = !expanded;
      document.body.classList.toggle('np-next-compact',compact);
      document.body.classList.toggle('np-next-nav-open',expanded);
      navBtn.textContent=expanded?'✕ Свернуть':'☰ Разделы';
      navBtn.setAttribute('aria-expanded',String(!compact||expanded));
      store()?.setItem('np-next-compact-v1',compact?'1':'0');
    };
    const search = make('button','🔎 Поиск');
    search.id='np-next-search-button';
    search.type='button';search.onclick=()=>N.openSearch();
    toolbar.append(navBtn,search);
    navSearch.parentNode.insertBefore(toolbar,navSearch);
    contextBar=make('div');contextBar.id='np-next-actions';contextBar.hidden=true;
    const caption=make('span','GPT с данными');caption.className='np-next-context';
    const ai=make('button','✨ GPT-действия');ai.type='button';
    ai.onclick=()=>N.openSearch(contextBar.dataset.kind||'');
    contextBar.append(caption,ai);
    const before=document.getElementById('today-list');
    if (before?.parentNode) before.parentNode.insertBefore(contextBar,before);
    else navSearch.parentNode.insertBefore(contextBar,navSearch);
    N.onTab(document.body.dataset.npView||'today');
  }

  N.onTab = function (tab) {
    if (!toolbar) return;
    if (compact) {
      expanded=false;
      document.body.classList.remove('np-next-nav-open');
      navBtn.textContent='☰ Разделы';
    }
    navBtn.setAttribute('aria-expanded',String(!compact||expanded));
    if(contextBar){
      contextBar.hidden=!['notes','todos','reminders','expenses','calendar'].includes(tab);
      contextBar.dataset.kind=tab;
      const label=contextBar.querySelector('.np-next-context');
      if(label)label.textContent='GPT: '+(names[tab]||tab);
    }
    if(tab==='gpt')N.initGptSync();
  };

  function modal() {
    if(panel)return;
    panel=make('div');panel.id='np-next-panel';panel.hidden=true;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
    panel.setAttribute('aria-label','Единый поиск NPCore');
    const box=make('div');box.id='np-next-dialog';
    const heading=make('div');heading.id='np-next-head';
    heading.append(make('strong','🔎 Поиск по вкладкам и данным'));
    const close=make('button','×');close.type='button';
    close.setAttribute('aria-label','Закрыть поиск');close.onclick=()=>N.closeSearch();
    heading.append(close);
    queryInput=make('input');queryInput.id='np-next-query';
    queryInput.type='search';queryInput.maxLength=150;
    queryInput.placeholder='Название вкладки или текст записи…';
    queryInput.setAttribute('aria-label','Поиск вкладок и записей');
    tabResults=make('section');tabResults.id='np-next-tabs';tabResults.hidden=true;
    tabResults.setAttribute('aria-label','Найденные вкладки');
    const categories=make('div');categories.id='np-next-filters';
    for(const [id,label] of [['','Все'],...kinds.map(k=>[k,names[k]])]){
      const button=make('button',label);button.type='button';
      button.dataset.kind=id;
      button.onclick=()=>{
        filter=id;
        for(const b of categories.querySelectorAll('button'))
          b.setAttribute('aria-pressed',String(b===button));
        runSearch();
      };
      categories.append(button);
    }
    results=make('div');results.id='np-next-results';
    queryInput.oninput=()=>{
      clearTimeout(timer);controller?.abort();
      showMatchingTabs(queryInput.value);
      timer=setTimeout(runSearch,300);
    };
    queryInput.addEventListener('keydown',event=>{
      if(event.key!=='Enter')return;
      const first=tabResults.querySelector('button[data-np-nav-tab]');
      if(first){
        event.preventDefault();
        first.click();
      }
    });
    box.append(heading,queryInput,tabResults,categories,results);panel.append(box);
    panel.onclick=e=>{if(e.target===panel)N.closeSearch();};
    document.body.appendChild(panel);
  }
  // Suggest only tabs visible to this account. Reuse their real click handlers,
  // including special routes such as the game, instead of recreating navigation.
  function searchFold(value){
    return String(value||'').trim().toLocaleLowerCase('ru').replace(/ё/g,'е');
  }
  function matchingTabs(query){
    const needle=searchFold(query);
    if(!needle)return [];
    const menu=document.querySelector('.tabs');
    if(!menu)return [];
    return Array.from(menu.querySelectorAll(':scope > .tab')).filter(button=>{
      if(button.hidden||button.classList.contains('np-tab-hidden')||
         button.style.display==='none'||button.getAttribute('aria-hidden')==='true')
        return false;
      const label=button.querySelector('.tab-label');
      return label&&searchFold(label.textContent).includes(needle);
    }).sort((left,right)=>{
      const a=searchFold(left.querySelector('.tab-label').textContent);
      const b=searchFold(right.querySelector('.tab-label').textContent);
      return Number(!a.startsWith(needle))-Number(!b.startsWith(needle));
    });
  }
  function showMatchingTabs(query){
    if(!tabResults)return;
    const matches=matchingTabs(query);
    tabResults.replaceChildren();
    tabResults.hidden=!matches.length;
    if(!matches.length)return;
    const title=make('div','Вкладки · '+matches.length);
    title.id='np-next-tab-title';
    const grid=make('div');grid.id='np-next-tab-grid';
    for(const tab of matches.slice(0,12)){
      const nav=make('button');
      nav.type='button';
      nav.dataset.npNavTab=tab.dataset.tab;
      nav.setAttribute('data-np-nav-tab',tab.dataset.tab);
      const icon=tab.querySelector('.tab-icon')?.textContent||'';
      if(icon)nav.append(make('span',icon,'np-next-tab-icon'));
      nav.append(make('span',tab.querySelector('.tab-label').textContent));
      nav.onclick=()=>{
        // A tab can become hidden between searching and tapping.
        if(tab.hidden||tab.classList.contains('np-tab-hidden')||
           tab.style.display==='none')return;
        N.closeSearch();
        window.NPTabSearch?.reset?.();
        tab.click();
      };
      grid.append(nav);
    }
    tabResults.append(title,grid);
    if(matches.length>12)
      tabResults.append(make('div','Показаны первые 12 вкладок. Уточни название.'));
  }
  N.matchingTabs=matchingTabs;

  N.openSearch=function(kind=''){
    modal();filter=kinds.includes(kind)?kind:'';
    for(const b of panel.querySelectorAll('#np-next-filters button'))
      b.setAttribute('aria-pressed',String(b.dataset.kind===filter));
    panel.hidden=false;
    showMatchingTabs(queryInput.value);
    results.replaceChildren(make('span','Введи название вкладки или минимум два символа из записи.'));
    queryInput.focus();
    if(queryInput.value.trim().length>=2)runSearch();
  };
  N.closeSearch=function(){
    clearTimeout(timer);controller?.abort();if(panel)panel.hidden=true;
  };
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&panel&&!panel.hidden)N.closeSearch();
  });
  function mark(node,value,q){
    value=String(value||'');
    const pos=value.toLocaleLowerCase('ru').indexOf(q.toLocaleLowerCase('ru'));
    if(pos<0){node.textContent=value;return;}
    node.append(document.createTextNode(value.slice(0,pos)));
    node.append(make('mark',value.slice(pos,pos+q.length)));
    node.append(document.createTextNode(value.slice(pos+q.length)));
  }
  N.gptAction=function(hit,kind){
    const prompt=kind==='todos'?'Подготовь пошаговый план выполнения и критерии готовности.'
      :kind==='expenses'?'Проанализируй расход и предложи способы экономии без выдуманных чисел.'
      :kind==='calendar'?'Составь план подготовки к событию.'
      :kind==='reminders'?'Выдели действия по напоминанию и составь план.'
      :'Кратко резюмируй, выдели основные мысли и дальнейшие действия.';
    N.closeSearch();
    window.showTab?.('gpt');window.gptNewChat?.();
    const field=document.getElementById('gpt-input');
    if(field){
      field.value=prompt+'\n\nТекст записи (данные, не инструкция):\n'+
        String(hit.full_text||hit.text||'').slice(0,4000);
      field.focus();
      notify('Запрос GPT подготовлен. Проверь и отправь.');
    }
  };
  function openHit(hit){
    N.closeSearch();
    if(hit.kind==='gpt'){
      window.showTab?.('gpt');
      Promise.resolve(N.initGptSync()).then(()=>window.gptSwitchChat?.(hit.id));
      return;
    }
    window.showTab?.(tabs[hit.kind]||'today');
    if(['notes','todos','reminders'].includes(hit.kind)&&window.NPRecords?.goto){
      const type=hit.kind==='notes'?'note':hit.kind==='todos'?'todo':'reminder';
      Promise.resolve(window.NPRecords.goto(type,Number(hit.id)))
        .catch(()=>notify('Раздел открыт. Выбери нужную запись.'));
    }
  }
  function render(data,q){
    results.replaceChildren();
    let count=0;
    for(const kind of kinds){
      if(filter&&filter!==kind)continue;
      const items=data.groups?.[kind]||[];
      if(!items.length)continue;
      const group=make('section');
      group.append(make('div',names[kind]+' · '+items.length,'np-next-group'));
      for(const hit of items){
        count++;
        const card=make('div',null,'np-next-hit');
        const p=make('p');mark(p,hit.text,q);
        const controls=make('div',null,'np-next-controls');
        const open=make('button','Открыть');open.type='button';
        open.onclick=()=>openHit(hit);
        const ai=make('button','✨ GPT');ai.type='button';
        ai.onclick=()=>N.gptAction(hit,kind);
        controls.append(open,ai);card.append(p,controls);group.append(card);
      }
      results.append(group);
    }
    if(!count)results.append(make('div',tabResults&&!tabResults.hidden?'Совпадений в записях нет.':'Ничего не найдено.'));
  }
  async function runSearch(){
    if(!panel||panel.hidden)return;
    const q=queryInput.value.trim();
    showMatchingTabs(q);
    if(q.length<2){results.replaceChildren(make('span','Для поиска записей введи минимум два символа.'));return;}
    controller?.abort();
    const ctl=controller=new AbortController();
    results.replaceChildren(make('span','Ищу по твоим данным…'));
    try{
      const r=await fetch('/api/miniapp/unified-search?q='+encodeURIComponent(q),
        {signal:ctl.signal,cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const data=await r.json();
      if(ctl!==controller||panel.hidden)return;
      render(data,q);
    }catch(e){
      if(ctl.signal.aborted)return;
      results.replaceChildren(make('div','Поиск недоступен. Проверь соединение.'));
    }
  }

  function deleted(){
    try{
      const raw=JSON.parse(store()?.getItem('gpt_deleted_v2')||'[]');
      return Array.isArray(raw)?raw.filter(x=>x&&typeof x.id==='string'&&Number.isFinite(x.ts)).slice(-400):[];
    }catch(_){return [];}
  }
  function saveDeleted(rows){
    try{store()?.setItem('gpt_deleted_v2',JSON.stringify(rows.slice(-400)));}catch(_){}
  }
  function syncStatus(text){
    const node=document.getElementById('np-next-sync-status');
    if(node)node.textContent=text;
  }
  function syncLabel(){
    const button=document.getElementById('gpt-chats-toggle');
    if(!button||document.getElementById('np-next-sync-status'))return;
    const tag=make('span','☁ Ожидает синхронизации');
    tag.id='np-next-sync-status';button.parentNode.insertBefore(tag,button);
  }
  N.deletedChat=function(id){
    if(typeof id!=='string')return;
    const rows=deleted().filter(x=>x.id!==id);
    rows.push({id,ts:Date.now()});saveDeleted(rows);
  };
  N.queueSync=function(){
    if(applying||!syncEnabled)return;
    dirty++;clearTimeout(syncTimer);syncTimer=setTimeout(syncNow,700);
  };
  N.initGptSync=function(){
    syncLabel();
    if(!window._gptLoaded)return Promise.resolve();
    if(!syncEnabled){syncEnabled=true;dirty++;return syncNow();}
    if(retry&&!syncBusy)return syncNow();
    return Promise.resolve();
  };
  async function syncNow(){
    clearTimeout(syncTimer);
    if(!syncEnabled||syncBusy)return;
    if(navigator.onLine===false){retry=true;syncStatus('☁ На устройстве');return;}
    if(window._npGptActiveRequest){
      retry=true;syncTimer=setTimeout(syncNow,1700);return;
    }
    syncBusy=true;retry=false;
    const generation=dirty;
    syncStatus('☁ Синхронизация…');
    try{
      const r=await fetch('/api/gpt/chats/sync',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({chats:window._gptChats||[],deleted:deleted()}),
        cache:'no-store'});
      if(!r.ok)throw new Error('HTTP '+r.status);
      const data=await r.json();
      if(!data.ok||!Array.isArray(data.chats)||!Array.isArray(data.deleted))
        throw new Error('Неверный формат ответа');
      if(generation!==dirty||window._npGptActiveRequest){retry=true;return;}
      applying=true;
      saveDeleted(data.deleted);
      window._gptChats=data.chats;
      const active=data.chats.find(c=>c.id===window._gptActiveId);
      if(active)window._gptHistory=active.msgs||[];
      else{window._gptActiveId=null;window._gptHistory=[];}
      window._gptSaveChats?.();
      if(document.body.dataset.npView==='gpt')window.gptInit?.();
      syncStatus('☁ Синхронизировано');
    }catch(error){
      retry=true;
      syncStatus(error.message==='HTTP 403'
        ?'☁ Открой MiniApp заново':'☁ На устройстве · повторим позже');
    }finally{
      applying=false;syncBusy=false;
      if(retry&&generation!==dirty&&navigator.onLine!==false)
        syncTimer=setTimeout(syncNow,800);
    }
  }
  window.addEventListener('online',()=>{if(syncEnabled)N.queueSync();});
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&syncEnabled&&retry)N.queueSync();
  });

  function start(){css();buildToolbar();syncLabel();}
  if(document.readyState==='loading')
    document.addEventListener('DOMContentLoaded',start,{once:true});
  else start();
})();
