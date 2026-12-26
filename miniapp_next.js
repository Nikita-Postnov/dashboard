/* NPCore MiniApp: compact mobile navigation, unified data search and GPT sync. */
(function () {
  'use strict';
  const N = window.NPMiniappNext = {};
  const kinds = ['notes','todos','checks','reminders','expenses','calendar','gpt','subs','colleagues'];
  const names = {notes:'Заметки',todos:'Задачи',checks:'Чек-листы',
    reminders:'Напоминания',expenses:'Расходы',calendar:'Календарь',gpt:'GPT-чаты',subs:'Подписки',colleagues:'Коллеги'};
  const tabs = {notes:'notes',todos:'todos',checks:'checks',reminders:'reminders',
    expenses:'expenses',calendar:'calendar',gpt:'gpt',subs:'subs',colleagues:'colleagues'};
  const make = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = String(text);
    if (cls) n.className = cls;
    return n;
  };
  const store = () => window.NPNextPersonalStorage || null;
  const notify = s => { if (typeof window.toast === 'function') window.toast(s); };
  const recentTabPrefix = 'recent_tab_v1:', recentTabLimit = 8;
  const visitTimes = new Map();
  let visitOwner, lastVisitTime = 0, activeTab = 'today';
  let toolbar, navBtn, contextBar, expanded = false;
  let panel, queryInput, tabResults, commandResults, categories, results, filter = '', timer, controller;
  let dateFilters, dateSummary, afterInput, beforeInput;
  let startupFocusPending = false, startupFocusTimers = [], startupFocusScheduled = false;
  let syncEnabled = false, syncBusy = false, syncTimer, dirty = 0, retry = false, applying = false;

  function css() {
    const s = document.createElement('style');
    s.id = 'np-next-style';
    s.textContent = [
      '#np-next-toolbar{position:sticky;top:0;z-index:80;display:flex;gap:12px;align-items:stretch;padding:10px 2px 12px;background:var(--bg);border-bottom:1px solid var(--border)}',
      // Floating quick actions must paint above sticky navigation, but below the search dialog.
      '#npcore-miniapp body > :is(#fab,#qadd-fab){z-index:90}',
      '#np-next-toolbar button{flex:1 1 0;min-width:0;min-height:56px;border:2px solid var(--border);border-radius:14px;background:var(--secondary);color:var(--text);padding:12px 14px;font:inherit;font-size:16px;font-weight:750;line-height:1.2;letter-spacing:.01em;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.18);cursor:pointer}',
      '#np-next-toolbar button:focus-visible{outline:3px solid var(--link);outline-offset:2px}',
      '#np-next-actions button{border:1px solid var(--border);border-radius:10px;background:var(--secondary);color:var(--text);padding:9px 10px;min-height:40px;font-size:13px}',
      '#np-next-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0}#np-next-actions[hidden]{display:none!important}',
      '#np-next-actions span{font-size:12px;color:var(--hint)}',
      '#np-next-panel[hidden]{display:none!important}',
      '#np-next-panel{position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,.72);padding:12px;display:flex;align-items:flex-start;justify-content:center}',
      '#np-next-dialog{width:100%;max-width:650px;max-height:94dvh;min-height:0;display:flex;flex-direction:column;border-radius:15px;background:var(--bg);color:var(--text);border:1px solid var(--border);overflow:hidden}',
      '#np-next-head{display:flex;align-items:center;gap:7px;padding:12px;border-bottom:1px solid var(--border)}#np-next-head strong{flex:1}',
      '#np-next-head button{background:none;border:0;color:var(--text);font-size:23px}',
      '#np-next-query{margin:11px;padding:10px;min-height:44px;border:1px solid var(--border);border-radius:10px;background:var(--secondary);color:var(--text);font-size:16px}',
      '#np-next-filters{display:flex;flex:0 0 auto;gap:6px;overflow-x:auto;padding:0 10px 8px}',
      '#np-next-filters[hidden]{display:none!important}',
      '#np-next-filters button{flex:none;font-size:12px;border-radius:15px;padding:7px 9px;background:var(--secondary);color:var(--text);border:1px solid var(--border)}',
      '#np-next-filters button[aria-pressed=true]{border-color:var(--link);color:var(--link)}',
      '#np-next-commands[hidden]{display:none!important}',
      '#np-next-commands{flex:0 0 auto;padding:0 12px 8px;min-height:0;max-height:26dvh;overflow-y:auto}',
      '#np-next-command-title{font-size:13px;font-weight:700;color:var(--hint);margin:3px 0 7px}',
      '#np-next-command-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}',
      '#np-next-command-grid button{min-width:0;min-height:43px;padding:8px 9px;text-align:left;' +
      'border-radius:9px;background:var(--secondary);border:1px solid var(--border);' +
      'color:var(--text);font:inherit;font-size:13px;overflow-wrap:anywhere;cursor:pointer}',
      '#np-next-tabs[hidden]{display:none!important}',
      '#np-next-tabs{flex:0 0 auto;min-height:0;padding:3px 12px 12px;max-height:29dvh;overflow-y:auto;overscroll-behavior:contain}',
      '#np-next-tab-title{font-size:13px;font-weight:700;color:var(--hint);margin:0 0 9px}',
      '#np-next-tab-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}',
      '#np-next-tabs button{display:flex;gap:7px;align-items:center;justify-content:center;min-width:0;min-height:46px;padding:10px 9px;border:1px solid var(--border);border-radius:12px;background:var(--secondary);color:var(--text);font:inherit;font-size:14px;line-height:1.25;cursor:pointer;overflow-wrap:anywhere}',
      '#np-next-tabs.np-recent{max-height:none;overflow:visible;padding-bottom:6px}#np-next-tabs.np-recent #np-next-tab-title{margin-bottom:5px}',
      '#np-next-tabs.np-recent #np-next-tab-grid{gap:4px}#np-next-tabs.np-recent button{box-sizing:border-box;min-height:40px;padding:3px 5px;gap:4px;font-size:13px;line-height:1.2;border-radius:9px;white-space:normal}#np-next-tabs.np-recent button span:last-child{min-width:0;overflow-wrap:anywhere}',
      '#np-next-tabs.np-recent .np-next-tab-icon{font-size:15px}@media(min-width:700px){#np-next-tabs.np-recent #np-next-tab-grid{grid-template-columns:repeat(4,minmax(0,1fr))}}',
      '#np-next-dialog.np-show-recent{overflow-y:auto;max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px)}#np-next-dialog.np-show-recent > *{flex-shrink:0}#np-next-dialog.np-show-recent #np-next-results{overflow:visible}',
      '#np-next-tabs button:focus-visible{outline:3px solid var(--link);outline-offset:1px}',
      '#np-next-tabs .np-next-tab-icon{flex:none;font-size:17px}',
      '#np-next-results{flex:1 1 auto;min-height:0;overflow-y:auto;padding:8px 12px 16px;overscroll-behavior:contain}',
      '.np-next-group{font-size:13px;font-weight:650;color:var(--hint);margin:11px 0 6px}',
      '.np-next-hit{padding:10px;border:1px solid var(--border);border-radius:10px;background:var(--secondary);margin-bottom:8px;overflow-wrap:anywhere}',
      '.np-next-hit p{font-size:13px;line-height:1.45;white-space:pre-wrap;margin:0}',
      '.np-next-hit mark{background:rgba(158,110,225,.3);color:inherit}',
      '.np-next-controls{display:flex;gap:7px;margin-top:7px}',
      '.np-next-controls button{border:1px solid var(--border);border-radius:9px;background:var(--card);color:var(--text);padding:7px 10px;font-size:12px}',
      '#np-next-sync-status{font-size:11px;color:var(--hint)}',
      '@media(max-width:380px){#np-next-toolbar{gap:8px}#np-next-toolbar button{font-size:15px;padding:11px 9px;min-height:52px}}'
      ,'#np-next-dates{padding:0 12px 8px;font-size:13px;flex:none}#np-next-dates label{display:inline-flex;align-items:center;gap:4px;margin:6px 8px 0 0}#np-next-dates input{max-width:145px;color:var(--text);background:var(--secondary)}#np-next-pins{display:flex;gap:6px;overflow-x:auto;padding:6px 0}#np-next-pins button{flex:none;padding:9px;border:1px solid var(--border);border-radius:10px;background:var(--secondary);color:var(--text);min-height:40px}#np-next-pins button[aria-pressed=true]{border-color:var(--link);color:var(--link)}#np-ux-sheet{width:min(92vw,480px);max-height:85dvh;overflow:auto;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:14px;padding:16px}#np-ux-sheet::backdrop{background:#0009}#np-ux-sheet>button{display:block;width:100%;margin:7px 0;min-height:42px}#np-ux-sheet .np-ux-row{display:flex;align-items:center;gap:6px;margin:6px 0}#np-ux-sheet label{flex:1}#np-next-toolbar button{min-width:0;padding:8px;font-size:14px;white-space:normal}#np-next-continue[hidden]{display:none!important}@media(min-width:900px){#np-next-pins{flex-wrap:wrap;overflow-x:visible}#np-next-toolbar button{min-height:44px;font-size:15px}}@media(max-width:420px){#np-next-toolbar{gap:5px}#np-next-toolbar button{padding:8px 4px;font-size:13px}}'
      ,'#np-trash-sheet{width:min(94vw,640px);max-height:85dvh;overflow:auto;background:var(--bg);color:var(--text);border:1px solid var(--border);border-radius:14px;padding:14px}#np-trash-sheet::backdrop{background:#0009}#np-trash-sheet>input,#np-trash-sheet>select{display:block;width:100%;margin:8px 0;min-height:44px;background:var(--secondary);color:var(--text);box-sizing:border-box}#np-trash-sheet .np-trash-controls{display:flex;flex-wrap:wrap;gap:6px;margin:10px 0}#np-trash-sheet button{min-height:44px;color:var(--text);background:var(--secondary);border:1px solid var(--border);border-radius:8px;padding:8px}#np-trash-sheet .np-trash-card{display:flex;align-items:flex-start;gap:10px;border:1px solid var(--border);border-radius:10px;padding:10px;margin:8px 0;overflow-wrap:anywhere}#np-trash-sheet .np-trash-card input{flex:none;width:20px;height:20px}#np-trash-sheet .np-trash-card div{min-width:0}#np-trash-sheet small{display:block;color:var(--hint);margin-top:5px}'
    ].join('');
    s.textContent+=`
#npcore-miniapp body[data-np-ux] #np-next-pins{display:flex;flex-wrap:wrap;overflow-x:visible;gap:6px;max-width:100%;min-width:0}
#npcore-miniapp body[data-np-ux] :is(#np-next-toolbar,#np-next-pins) button{min-width:0;max-width:100%;box-sizing:border-box;min-height:var(--np-nav-height,44px)!important;font-size:var(--np-nav-font,14px)!important;padding:6px 9px!important;white-space:normal;overflow-wrap:anywhere;line-height:1.25}
#npcore-miniapp body[data-np-ux] #np-next-toolbar button{flex:1 1 0}
#npcore-miniapp body[data-np-ux] #np-next-pins button{flex:0 1 auto;display:inline-flex;align-items:center;justify-content:center;gap:5px}
#npcore-miniapp body[data-np-ux] #np-next-pins button[aria-pressed=true]{--np-control-background:var(--np-nav-accent,var(--btn));--np-control-foreground:var(--np-nav-accent-fg,var(--btn-text,#fff));border-color:var(--np-nav-accent,var(--btn));background:var(--np-nav-accent,var(--btn))!important;color:var(--np-nav-accent-fg,var(--btn-text,#fff))!important}
#npcore-miniapp body[data-np-ux] .np-nav-count{display:inline-flex;justify-content:center;align-items:center;flex:none;border-radius:20px;min-width:18px;padding:2px 5px;background:var(--np-nav-accent,#315c90);color:#fff;font-size:11px;line-height:1.3;font-variant-numeric:tabular-nums}
#npcore-miniapp body[data-np-ux] .np-nav-count[hidden]{display:none!important}
#npcore-miniapp body[data-np-ux="compact"] #np-next-toolbar{gap:5px;padding:5px 0 7px}
#npcore-miniapp body[data-np-ux="compact"] #np-next-pins{padding:5px 0;gap:5px}
#npcore-miniapp body[data-np-ux="compact"] #np-android-telegram-entry{width:100%;margin:4px 0!important;min-height:var(--np-nav-height,44px)!important;padding:5px 9px!important}
#npcore-miniapp body[data-np-ux="compact"] #today-timer-host .tm-box{padding:7px;margin:6px 0}
#npcore-miniapp body[data-np-ux="compact"] #today-quick-entry{gap:5px;margin:5px 0}
#npcore-miniapp body[data-np-ux="compact"] #today-quick-entry>:is(#np-actions-trigger,#np-next-continue){grid-column:auto!important;min-width:0;min-height:var(--np-nav-height,44px)!important;padding:5px 8px!important;font-size:var(--np-nav-font,14px)!important}
#npcore-miniapp body[data-np-ux="compact"] #today-quick-entry:has(#np-next-continue[hidden]) #np-actions-trigger{grid-column:1/-1!important}
#npcore-miniapp body[data-np-ux] :is(#np-next-toolbar,#np-next-pins) button:focus-visible{outline:2px solid var(--np-nav-accent,var(--link));outline-offset:2px}
#npcore-miniapp body[data-np-ux="compact"] #workspace-today-settings{margin:0 0 5px;min-height:var(--np-nav-height,44px)!important;padding:5px 8px!important;font-size:var(--np-nav-font,14px)!important}
#npcore-miniapp body[data-np-ux] :is(.today-card,.card) :is(.text,.todo-text,.rem-text),#npcore-miniapp body[data-np-ux] .today-list-label{font-size:var(--np-record-font,15px)!important}
#np-ux-sheet .np-ux-field{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:9px 0;min-height:44px}
#np-ux-sheet .np-ux-field select{max-width:58%;min-height:44px;font:inherit;color:var(--text);background:var(--secondary);border:1px solid var(--border);border-radius:8px}
#np-ux-sheet .np-ux-field input[type=checkbox]{width:22px;height:22px;flex:none}
#np-ux-sheet .np-ux-note{font-size:12px;color:var(--hint);line-height:1.4}
`;
    document.head.appendChild(s);
  }

  function buildToolbar() {
    if (toolbar) return;
    const tabsMenu = document.querySelector('.tabs');
    if (!tabsMenu || !tabsMenu.parentNode) return;
    if (!tabsMenu.id) tabsMenu.id = 'np-next-tab-menu';
    // Choosing the already open section is a visit too. Background refreshes are not.
    tabsMenu.addEventListener('click', event => {
      const tab = event.target.closest('.tab[data-tab]');
      if (tab && tab.dataset.tab === activeTab && availableTab(tab)) N.recordTabVisit(activeTab);
    }, true);
    // The HTML and critical CSS hide tabs from the first paint.
    // Never restore an expanded state from an older session.
    expanded = false;
    document.body.classList.add('np-next-compact');
    document.body.classList.remove('np-next-nav-open');
    toolbar = make('div'); toolbar.id = 'np-next-toolbar';
    navBtn = make('button','☰ Разделы'); navBtn.type='button';
    navBtn.id='np-next-menu-button';
    navBtn.setAttribute('aria-controls',tabsMenu.id);
    navBtn.setAttribute('aria-expanded','false');
    navBtn.onclick = () => {
      expanded = !expanded;
      document.body.classList.toggle('np-next-nav-open',expanded);
      navBtn.textContent=expanded?'✕ Свернуть':'☰ Разделы';
      navBtn.setAttribute('aria-expanded',String(expanded));
    };
    const search = make('button','🔎 Поиск');
    search.id='np-next-search-button';
    search.type='button';search.onclick=()=>N.openSearch();
    const add=make('button','＋ Добавить');add.type='button';add.id='np-next-add-button';add.onclick=()=>N.openAdd();
    toolbar.append(navBtn,search,add);
    const pins=make('div');pins.id='np-next-pins';
    tabsMenu.parentNode.insertBefore(pins,tabsMenu);
    N.refreshPins();
    if(typeof window.MutationObserver==='function')new window.MutationObserver(()=>{if(!window.document)return;N.refreshPins();N.refreshContinue();}).observe(tabsMenu,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','disabled','aria-hidden']});
    tabsMenu.parentNode.insertBefore(toolbar,pins);
    contextBar=make('div');contextBar.id='np-next-actions';contextBar.hidden=true;
    const caption=make('span','GPT с данными');caption.className='np-next-context';
    const ai=make('button','✨ GPT-действия');ai.type='button';
    ai.onclick=()=>N.openSearch(contextBar.dataset.kind||'');
    contextBar.append(caption,ai);
    const before=document.getElementById('today-list');
    if (before?.parentNode) before.parentNode.insertBefore(contextBar,before);
    else tabsMenu.parentNode.insertBefore(contextBar,tabsMenu);
    N.onTab(document.body.dataset.npView||'today');
  }

  function collapseNavigation() {
    expanded=false;
    document.body.classList.add('np-next-compact');
    document.body.classList.remove('np-next-nav-open');
    if(navBtn){
      navBtn.textContent='☰ Разделы';
      navBtn.setAttribute('aria-expanded','false');
    }
  }

  N.onTab = function (tab) {
    if (tab !== activeTab) N.recordTabVisit(tab);
    activeTab = tab;
    if (!toolbar) return;
    collapseNavigation();
    N.refreshPins();
    N.refreshContinue();
    if(contextBar){
      contextBar.hidden=!['notes','todos','reminders','expenses','calendar'].includes(tab);
      contextBar.dataset.kind=tab;
      const label=contextBar.querySelector('.np-next-context');
      if(label)label.textContent='GPT: '+(names[tab]||tab);
    }
    if(tab!=='today')cancelStartupFocus();
    if(tab==='gpt')N.initGptSync();
  };

  function modal() {
    if(panel)return;
    panel=make('div');panel.id='np-next-panel';panel.hidden=true;
    panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
    panel.setAttribute('aria-label','Единый поиск NPCore');
    const box=make('div');box.id='np-next-dialog';
    const heading=make('div');heading.id='np-next-head';
    heading.append(make('strong','🔎 Поиск по действиям и записям'));
    const close=make('button','×');close.type='button';
    close.setAttribute('aria-label','Закрыть поиск');close.onclick=()=>N.closeSearch();
    heading.append(close);
    queryInput=make('input');queryInput.id='np-next-query';
    queryInput.type='search';queryInput.maxLength=150;
    queryInput.setAttribute('inputmode','search');
    queryInput.setAttribute('enterkeyhint','search');
    queryInput.placeholder='Текст, #тег, 26.12.2026…';
    queryInput.setAttribute('aria-label','Единый поиск по действиям, разделам и записям');
    commandResults=make('section');commandResults.id='np-next-commands';commandResults.hidden=true;
    commandResults.setAttribute('aria-label','Действия по запросу');
    tabResults=make('section');tabResults.id='np-next-tabs';tabResults.hidden=true;
    tabResults.setAttribute('aria-labelledby','np-next-tab-title');
    categories=make('div');categories.id='np-next-filters';
    for(const [id,label] of [['','Все'],...kinds.map(k=>[k,names[k]])]){
      const button=make('button',label);button.type='button';
      button.dataset.kind=id;
      button.onclick=()=>{
        filter=id;
        for(const b of categories.querySelectorAll('button'))
          b.setAttribute('aria-pressed',String(b===button));
        updateSearch();
      };
      categories.append(button);
    }
    dateFilters=make('details');dateFilters.id='np-next-dates';dateSummary=make('summary','Фильтр по датам');dateFilters.append(dateSummary);
    for(const [name,label] of [['after','С даты'],['before','По дату']]){
      const wrap=make('label',label+' '),input=make('input');input.type='date';input.setAttribute('aria-label',label);
      if(name==='after')afterInput=input;else beforeInput=input;
      input.onchange=()=>updateSearch();wrap.append(input);dateFilters.append(wrap);
    }
    const clearDates=make('button','Сбросить даты');clearDates.type='button';clearDates.onclick=()=>{afterInput.value='';beforeInput.value='';updateSearch();};dateFilters.append(clearDates,make('div','Дата создания, срок/дата плана или события; у записей без даты нет совпадений.','np-next-group'));
    results=make('div');results.id='np-next-results';
    queryInput.oninput=()=>updateSearch(300);
    queryInput.addEventListener('keydown',event=>{
      if(event.key!=='Enter')return;
      const first=commandResults.querySelector('button[data-np-action]') ||
        tabResults.querySelector('button[data-np-nav-tab]');
      if(first){
        event.preventDefault();
        first.click();
      }
    });
    box.append(heading,queryInput,commandResults,tabResults,categories,dateFilters,results);panel.append(box);
    panel.onclick=e=>{if(e.target===panel)N.closeSearch();};
    document.body.appendChild(panel);
  }
  // Suggest only tabs visible to this account. Reuse their real click handlers,
  // including special routes such as the game, instead of recreating navigation.
  function searchFold(value){
    return String(value||'').trim().toLocaleLowerCase('ru').replace(/ё/g,'е');
  }
  const enKeys="qwertyuiop[]asdfghjkl;'zxcvbnm,.";
  const ruKeys='йцукенгшщзхъфывапролджэячсмитьбю';
  function searchForms(value){
    const original=searchFold(value);
    const latin=(original.match(/[a-z]/g)||[]).length;
    const russian=(original.match(/[а-я]/g)||[]).length;
    let converted=original;
    if(latin>=2&&latin>russian)
      converted=Array.from(original,ch=>{
        const at=enKeys.indexOf(ch);return at<0?ch:ruKeys[at];
      }).join('');
    else if(russian>=2&&russian>latin)
      converted=Array.from(original,ch=>{
        const at=ruKeys.indexOf(ch);return at<0?ch:enKeys[at];
      }).join('');
    return converted!==original?[original,converted]:[original];
  }
  function nearWord(source,target){
    if(source.length<4||target.length<4||Math.max(source.length,target.length)>32||
       !/^[a-zа-я]+$/.test(source)||!/^[a-zа-я]+$/.test(target))return false;
    const allowed=Math.max(source.length,target.length)<=5?1:2;
    if(Math.abs(source.length-target.length)>allowed)return false;
    let previous=Array.from({length:target.length+1},(_,i)=>i);
    let before=null;
    for(let i=1;i<=source.length;i++){
      const current=[i];
      for(let j=1;j<=target.length;j++){
        let distance=Math.min(current[j-1]+1,previous[j]+1,
                              previous[j-1]+Number(source[i-1]!==target[j-1]));
        if(before&&i>1&&j>1&&source[i-1]===target[j-2]&&source[i-2]===target[j-1])
          distance=Math.min(distance,before[j-2]+1);
        current.push(distance);
      }
      if(Math.min(...current)>allowed)return false;
      before=previous;previous=current;
    }
    return previous[target.length]<=allowed;
  }
  function searchScore(label,forms){
    const hay=searchFold(label);
    for(let i=0;i<forms.length;i++)if(hay.includes(forms[i]))return 100-i*10;
    const words=hay.match(/[a-zа-я0-9]+/g)||[];
    for(let i=0;i<forms.length;i++){
      const parts=forms[i].match(/[a-zа-я0-9]+/g)||[];
      if(parts.length&&parts.every(p=>words.some(word=>word.includes(p))))
        return 75-i*10;
    }
    for(let i=0;i<forms.length;i++){
      const parts=forms[i].match(/[a-zа-я0-9]+/g)||[];
      if(parts.length&&parts.every(p=>words.some(word=>word.includes(p)||nearWord(p,word))))
        return 35-i*5;
    }
    return 0;
  }
  function androidOwner(){
    const uid=window.NPCoreAndroidUid;
    return Number.isSafeInteger(uid)&&uid>0?uid:null;
  }
  function sessionVisits(){
    const uid=androidOwner();
    const owner=uid===null?'web:'+String(window.Telegram?.WebApp?.initDataUnsafe?.user?.id??''):'android:'+uid;
    if(owner!==visitOwner){visitOwner=owner;visitTimes.clear();lastVisitTime=0;}
    return visitTimes;
  }
  function personalVisit(id){
    try{const value=Number(store()?.getItem(recentTabPrefix+id));return Number.isFinite(value)&&value>0?value:0;}catch(_){return 0;}
  }
  function androidVisit(button){
    const uid=androidOwner();
    if(uid===null||button.dataset.tab!=='android-telegram')return 0;
    let stored=0;
    try{stored=Number(window.localStorage.getItem('personal_v2:'+uid+':'+recentTabPrefix+'android-telegram'));}catch(_){}
    const live=button.dataset.npVisitOwner===String(uid)?Number(button.dataset.npLastVisit):0;
    return Math.max(Number.isFinite(stored)?stored:0,Number.isFinite(live)?live:0);
  }
  N.recordTabVisit=function(id){
    const visits=sessionVisits();
    const chat=id==='android-telegram'?searchableTabs().find(b=>b.dataset.tab===id):null;
    if(id==='android-telegram'&&!chat)return 0;
    lastVisitTime=Math.max(Date.now(),lastVisitTime+1,personalVisit(id)+1,chat?androidVisit(chat)+1:0);
    visits.set(id,lastVisitTime);
    try{store()?.setItem(recentTabPrefix+id,String(lastVisitTime));}catch(_){}
    return lastVisitTime;
  };
  function availableTab(button){
    return !button.disabled&&!button.hidden&&!button.classList.contains('np-tab-hidden')&&
      button.style.display!=='none'&&button.getAttribute('aria-hidden')!=='true';
  }
  function availableTabs(){
    const menu=document.querySelector('.tabs');
    return menu?Array.from(menu.querySelectorAll(':scope > .tab')).filter(availableTab):[];
  }
  function searchableTabs(){
    const buttons=availableTabs();
    // Android Telegram UI is an owner-only deferred script, not a regular tab.
    // Include only its existing live entry; never fetch dialogs for global search.
    const chat=document.getElementById('np-android-telegram-entry');
    const uid=androidOwner();
    if(uid!==null&&chat?.dataset.tab==='android-telegram'&&
       (!chat.dataset.npAndroidOwner||chat.dataset.npAndroidOwner===String(uid))&&
       chat.querySelector('.tab-label')&&availableTab(chat))
      buttons.push(chat);
    return buttons;
  }
  function matchingTabs(query){
    const forms=searchForms(query);
    const buttons=searchableTabs();
    if(!forms[0]){
      const visits=sessionVisits();
      return buttons.map(button=>{
        const id=button.dataset.tab;
        const saved=personalVisit(id);
        const native=androidVisit(button);
        return {button,at:Math.max(visits.get(id)||0,saved,native)};
      }).filter(item=>item.at>0).sort((a,b)=>b.at-a.at)
        .slice(0,recentTabLimit).map(item=>item.button);
    }
    return buttons
      .map(button=>({button,score:Math.max(searchScore(button.querySelector('.tab-label')?.textContent||'',forms),searchScore(button.dataset.searchAliases||'',forms))}))
      .filter(item=>item.score>0)
      .sort((a,b)=>b.score-a.score)
      .map(item=>item.button);
  }
  function showMatchingTabs(query){
    if(!tabResults)return;
    const matches=matchingTabs(query);
    tabResults.replaceChildren();
    tabResults.hidden=!matches.length;
    const recent=matches.length>0&&!query.trim();
    tabResults.classList.toggle('np-recent',recent);
    tabResults.parentElement.classList.toggle('np-show-recent',recent);
    if(!matches.length)return;
    const title=make('div',query.trim()?'Вкладки · '+matches.length:'Недавние разделы');
    title.id='np-next-tab-title';
    const grid=make('div');grid.id='np-next-tab-grid';
    for(const tab of matches.slice(0,12)){
      const nav=make('button');
      nav.type='button';
      nav.dataset.npNavTab=tab.dataset.tab;
      nav.setAttribute('data-np-nav-tab',tab.dataset.tab);
      const icon=tab.querySelector('.tab-icon')?.textContent||'';
      if(icon){
        const symbol=make('span',icon,'np-next-tab-icon');
        symbol.setAttribute('aria-hidden','true');nav.append(symbol);
      }
      nav.append(make('span',tab.querySelector('.tab-label').textContent));
      nav.onclick=()=>{
        const target=searchableTabs().find(button=>button.dataset.tab===nav.dataset.npNavTab);
        if(!target){updateSearch();return;}
        N.closeSearch();
        target.click();
      };
      grid.append(nav);
    }
    tabResults.append(title,grid);
    if(matches.length>12)
      tabResults.append(make('div','Показаны первые 12 вкладок. Уточни название.'));
  }
  N.matchingTabs=matchingTabs;
  N.refreshExternalTabs=function(){
    if(panel&&!panel.hidden&&queryInput)showMatchingTabs(queryInput.value.trim());
    N.refreshPins?.();N.refreshContinue?.();renderCounts();
  };
  document.addEventListener('np-android-telegram-navigation',()=>N.refreshExternalTabs());
  // The same search engine is now used by the top toolbar and All Actions.
  // Commands are real available actions, not a second hard-coded catalogue.
  function matchingCommands(query) {
    const forms=searchForms(query);
    const api=window.NPMiniappOverview;
    if(!forms[0]||!api||typeof api.listActions!=='function')return [];
    return api.listActions()
      .filter(item=>!item.id.startsWith('tab:'))
      .map(item=>({item,score:searchScore(item.title,forms)}))
      .filter(entry=>entry.score>0)
      .sort((a,b)=>b.score-a.score)
      .map(entry=>entry.item);
  }
  function showMatchingCommands(query) {
    if(!commandResults)return;
    const found=matchingCommands(query);
    commandResults.replaceChildren();
    commandResults.hidden=!found.length;
    if(!found.length)return;
    const heading=make('div','Действия · '+found.length);
    heading.id='np-next-command-title';
    const grid=make('div');grid.id='np-next-command-grid';
    for(const item of found.slice(0,12)){
      const button=make('button',item.title);
      button.type='button';
      button.dataset.npAction=item.id;
      button.onclick=()=>{
        if(window.NPMiniappOverview?.action(item.id)){
          N.closeSearch();
        }
      };
      grid.append(button);
    }
    commandResults.append(heading,grid);
    if(found.length>12)
      commandResults.append(make('div','Показаны первые 12 действий. Уточни запрос.'));
  }
  N.matchingCommands=matchingCommands;

  N.openSearch=function(kind='',initialQuery){
    modal();filter=kinds.includes(kind)?kind:'';
    queryInput.value=typeof initialQuery==='string'?initialQuery.slice(0,150):'';
    afterInput.value='';beforeInput.value='';dateFilters.open=false;
    for(const b of panel.querySelectorAll('#np-next-filters button'))
      b.setAttribute('aria-pressed',String(b.dataset.kind===filter));
    panel.hidden=false;
    updateSearch();
    if(startupFocusPending)N.focusStartupSearch();
    else focusQuery();
  };
  N.closeSearch=function(){
    cancelStartupFocus();
    clearTimeout(timer);controller?.abort();if(panel)panel.hidden=true;
  };
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&panel&&!panel.hidden)N.closeSearch();
    if((e.ctrlKey||e.metaKey)&&!e.altKey&&e.key.toLowerCase()==='k'&&!e.isComposing){
      e.preventDefault();N.openSearch();
    }
  });
  function mark(node,value,q){
    value=String(value||'');
    const pos=value.toLocaleLowerCase('ru').replace(/ё/g,'е').indexOf(String(q||'').toLocaleLowerCase('ru').replace(/ё/g,'е'));
    if(!q){node.textContent=value;return;}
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
    if(hit.kind==='checks'&&typeof window.gotoSrCard==='function'){window.gotoSrCard('checks',String(hit.list||hit.id));return;}
    if(hit.kind==='colleagues'){window.revealLinkedColleague?.(Number(hit.id));return;}
    if(hit.kind==='subs'){window.subsEdit?.(Number(hit.id));return;}
    if(hit.kind==='calendar'){window.revealLinkedCalendarEvent?.(Number(hit.id),String(hit.date||'').replace(' ','T').slice(0,16));return;}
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
        if(hit.date)card.append(make('small',(hit.date_label?hit.date_label+': ':'')+String(hit.date)));
        if(hit.list)card.append(make('small',String(hit.list)));
        if(Array.isArray(hit.tags)&&hit.tags.length)card.append(make('small',hit.tags.map(t=>'#'+String(t).replace(/^#/, '')).join(' ')));
        const controls=make('div',null,'np-next-controls');
        const open=make('button','Открыть');open.type='button';
        open.onclick=()=>openHit(hit);
        const ai=make('button','✨ GPT');ai.type='button';
        ai.onclick=()=>N.gptAction(hit,kind);
        controls.append(open,ai);card.prepend(p);card.append(controls);group.append(card);
      }
      results.append(group);
    }
    if(!count)results.append(make('div',tabResults&&!tabResults.hidden?'Совпадений в записях нет.':'Ничего не найдено.'));
  }
  function updateSearch(delay=0){
    clearTimeout(timer);controller?.abort();
    if(!panel||panel.hidden)return;
    const q=queryInput.value.trim();
    showMatchingCommands(q);
    showMatchingTabs(q);
    categories.hidden=false;
    dateFilters.hidden=false;
    const hasFilters=Boolean(filter||afterInput.value||beforeInput.value);
    dateSummary.textContent=(afterInput.value||beforeInput.value)?'Даты: '+(afterInput.value||'…')+' — '+(beforeInput.value||'…'):'Фильтр по датам';
    if(q.length<2&&!hasFilters){
      if(!q){
        let history=[];try{history=JSON.parse(store()?.getItem('ux_search_history_v1')||'[]');}catch(_){}
        if(Array.isArray(history)&&history.length){
          results.replaceChildren(make('div','Недавние запросы','np-next-group'));
          for(const value of history.filter(x=>typeof x==='string').slice(0,6)){
            const b=make('button',value,'np-next-hit');b.type='button';b.onclick=()=>{queryInput.value=value;updateSearch();};results.append(b);
          }
          const clear=make('button','Очистить историю');clear.type='button';clear.onclick=()=>{store()?.removeItem('ux_search_history_v1');updateSearch();};results.append(clear);return;
        }
      }
      const hint=!q&&tabResults.hidden?'Здесь появятся разделы, которые ты открывал. ':'';
      results.replaceChildren(make('span',hint+'Введи минимум два символа или выбери тип/дату.'));
      return;
    }
    if(afterInput.value&&beforeInput.value&&afterInput.value>beforeInput.value){results.replaceChildren(make('div','Начальная дата позже конечной'));return;}
    results.replaceChildren(make('span','Ищу по твоим данным…'));
    if(delay)timer=setTimeout(()=>runSearch(q),delay);
    else runSearch(q);
  }
  async function runSearch(q){
    const ctl=controller=new AbortController();
    const owner=ownerId();
    try{
      const params=new URLSearchParams({q,after:afterInput.value,before:beforeInput.value,kind:filter});
      const r=await fetch('/api/miniapp/unified-search?'+params,
        {signal:ctl.signal,cache:'no-store'});
      if(!r.ok){const error=await r.json().catch(()=>({}));throw new Error(typeof error.detail==='string'?error.detail:'Поиск недоступен. Проверь соединение.');}
      const data=await r.json();
      if(ctl.signal.aborted||ctl!==controller||panel.hidden||ownerId()!==owner)return;
      render(data,q);
      if(data.total>0&&q){
        try{const p=store(),old=JSON.parse(p?.getItem('ux_search_history_v1')||'[]');p?.setItem('ux_search_history_v1',JSON.stringify([q,...(Array.isArray(old)?old:[]).filter(x=>x!==q)].slice(0,6)));}catch(_){}
      }
    }catch(e){
      if(ctl.signal.aborted||ctl!==controller||panel.hidden||ownerId()!==owner)return;
      results.replaceChildren(make('div',e.message||'Поиск недоступен. Проверь соединение.'));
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
  window.addEventListener('pageshow', event => {
    if (event.persisted) collapseNavigation();
  });
  window.addEventListener('online',()=>{if(syncEnabled)N.queueSync();});
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&syncEnabled&&retry)N.queueSync();
  });

  function focusQuery(){
    if(!queryInput||!panel||panel.hidden)return;
    try{queryInput.focus({preventScroll:true});}
    catch(_){try{queryInput.focus();}catch(__){}}
  }
  function cancelStartupFocus(){
    startupFocusPending=false;
    startupFocusScheduled=false;
    startupFocusTimers.forEach(clearTimeout);
    startupFocusTimers=[];
    queryInput?.removeAttribute('autofocus');
  }
  function attemptStartupFocus(){
    if(!startupFocusPending)return;
    if(!panel||panel.hidden||document.body.dataset.npView!=='today'){
      cancelStartupFocus();return;
    }
    const active=document.activeElement;
    if(active&&active!==document.body&&active!==document.documentElement&&active!==queryInput){
      cancelStartupFocus();return;
    }
    if(document.documentElement.classList.contains('np-first-frame-pending'))return;
    focusQuery();
  }
  // НП: Android WebView может принять focus() только после показа страницы.
  // Повторяем ограниченно после первого кадра; не перехватываем ручной ввод.
  N.focusStartupSearch=function(){
    if(!startupFocusPending||document.documentElement.classList.contains('np-first-frame-pending'))return;
    attemptStartupFocus();
    if(!startupFocusPending||startupFocusScheduled)return;
    startupFocusScheduled=true;
    for(const delay of [60,180,400,800,1500]){
      startupFocusTimers.push(setTimeout(()=>{
        attemptStartupFocus();
        if(delay===1500)cancelStartupFocus();
      },delay));
    }
  };
  document.addEventListener('pointerdown',cancelStartupFocus,true);
  document.addEventListener('touchstart',cancelStartupFocus,true);
  document.addEventListener('keydown',cancelStartupFocus,true);
  document.addEventListener('focusin',event=>{
    if(event.target!==queryInput&&event.target!==document.body&&event.target!==document.documentElement)
      cancelStartupFocus();
  },true);
  window.addEventListener('focus',attemptStartupFocus);
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden)attemptStartupFocus();
  });
  const PIN_LIMIT=12, UX_KEY='ux_navigation_appearance_v1', SYNC_KEY='ux_pin_sync_v1', SHARED_KEY='ux_synced_pins_v1';
  const UX_DEFAULT={density:'compact',buttons:'normal',text:'normal',accent:'theme',counts:true,continue:true};
  const ACCENTS={blue:'#315c90',purple:'#69489b',green:'#246e58',orange:'#a04d18'};
  const ownerId=()=>String(androidOwner()??window.Telegram?.WebApp?.initDataUnsafe?.user?.id??'');
  function loadPref(key,fallback){try{const raw=store()?.getItem(key);return raw==null?fallback:JSON.parse(raw);}catch(_){return fallback;}}
  function savePref(key,value){const personal=store(),raw=JSON.stringify(value);if(!personal||!ownerId())throw Error('storage');personal.setItem(key,raw);if(personal.getItem(key)!==raw)throw Error('storage');}
  function cleanUX(value){
    const x=value&&typeof value==='object'?value:{};
    const select=(key,values)=>values.includes(x[key])?x[key]:UX_DEFAULT[key];
    return {density:select('density',['compact','normal']),buttons:select('buttons',['normal','large']),
      text:select('text',['normal','large','xlarge']),accent:select('accent',['theme',...Object.keys(ACCENTS)]),
      counts:typeof x.counts==='boolean'?x.counts:true,continue:typeof x.continue==='boolean'?x.continue:true};
  }
  function appearance(){return cleanUX(loadPref(UX_KEY,null));}
  function applyAppearance(){
    const body=document.body;if(!body)return;
    const a=appearance();body.dataset.npUx=a.density;
    body.style.setProperty('--np-nav-height',a.buttons==='large'?'54px':a.density==='compact'?'44px':'48px');
    body.style.setProperty('--np-nav-font',({normal:14,large:16,xlarge:18}[a.text])+'px');
    body.style.setProperty('--np-record-font',({normal:15,large:17,xlarge:19}[a.text])+'px');
    if(a.accent==='theme'){body.style.removeProperty('--np-nav-accent');body.style.removeProperty('--np-nav-accent-fg');}
    else{body.style.setProperty('--np-nav-accent',ACCENTS[a.accent]);body.style.setProperty('--np-nav-accent-fg','#fff');}
    N.refreshContinue?.();renderCounts();
  }
  function pinKey(){return 'ux_pinned_tabs_v1';}
  function cleanPins(x){return Array.isArray(x)?[...new Set(x.filter(id=>typeof id==='string'))].slice(0,PIN_LIMIT):null;}
  function localPins(){return cleanPins(loadPref(pinKey(),null))??['today','reminders','todos','calendar'];}
  function syncPins(){return loadPref(SYNC_KEY,false)===true;}
  function pinIds(){const shared=loadPref(SHARED_KEY,null);return syncPins()&&shared?.owner===ownerId()&&cleanPins(shared.pins)||localPins();}
  let countsOwner='',navCounts={},countsAt=0,chatCount=null,chatCountAt=0,countsBusy=false,lastCounts=0,countsSeq=0,syncBusyPins=false,lastPinsRead=0,pinReadSequence=0;
  function resetCounters(){const current=ownerId();if(countsOwner!==current){countsOwner=current;navCounts={};countsAt=0;chatCount=null;chatCountAt=0;lastCounts=0;lastPinsRead=0;countsSeq++;}}
  const countTitles={inbox:'Неразобранные входящие',todos:'Незавершённые задачи',reminders:'Просроченные активные напоминания',shared:'Оставшиеся покупки в общих списках','android-telegram':'Непрочитанные сообщения выбранных чатов (последняя загрузка)'};
  function renderCounts(){
    if(!window.document)return;resetCounters();
    const enabled=appearance().counts;
    for(const b of document.querySelectorAll('#np-next-pins [data-pin-id],#np-android-telegram-entry')){
      const id=b.dataset.pinId||'android-telegram';
      let badge=b.querySelector('.np-nav-count');
      if(!badge&&countTitles[id]){badge=make('span','','np-nav-count');badge.hidden=true;b.append(badge);}
      if(!badge)continue;
      const n=id==='android-telegram'?(Date.now()-chatCountAt<300000?chatCount:null):(Date.now()-countsAt<300000?navCounts[id]:null);
      const shown=enabled&&Number.isSafeInteger(n)&&n>0;
      badge.hidden=!shown;if(shown){const value=n>999?'999+':String(n);if(badge.textContent!==value)badge.textContent=value;badge.title=countTitles[id]+': '+n;badge.setAttribute('aria-label',badge.title);}else{badge.textContent='';badge.removeAttribute('title');badge.removeAttribute('aria-label');}
    }
  }
  N.updateChatUnread=function(uid,n){
    resetCounters();if(String(uid)!==ownerId()||androidOwner()===null){renderCounts();return;}
    chatCount=Number.isSafeInteger(n)&&n>=0?n:null;chatCountAt=Date.now();renderCounts();
  };
  async function refreshCounts(force=false){
    resetCounters();const owner=ownerId();
    if(!owner||!appearance().counts||countsBusy||document.hidden||navigator.onLine===false||typeof fetch!=='function'||(!force&&Date.now()-lastCounts<60000))return;
    countsBusy=true;lastCounts=Date.now();const seq=++countsSeq;
    try{const {response:r,data:d}=await navFetch('/api/ui_prefs/navigation-counts');if(owner!==ownerId()||seq!==countsSeq)return;
      if(r.ok&&d.ok&&d.counts&&typeof d.counts==='object'){
        navCounts={};countsAt=Date.now();for(const k of ['todos','reminders','shared','inbox'])if(Number.isSafeInteger(d.counts[k])&&d.counts[k]>=0)navCounts[k]=d.counts[k];renderCounts();
      }
    }catch(_){}finally{countsBusy=false;renderCounts();}
  }
  function validShared(d){return d&&d.ok===true&&Number.isSafeInteger(d.revision)&&d.revision>=0&&Array.isArray(d.pins)&&d.pins.length<=PIN_LIMIT&&d.pins.every(x=>typeof x==='string')&&new Set(d.pins).size===d.pins.length;}
  async function navFetch(url,options={}){
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
    try{const response=await fetch(url,{cache:'no-store',...options,signal:controller.signal});return {response,data:await response.json()};}finally{clearTimeout(timer);}
  }
  async function readShared(){
    const {response,data}=await navFetch('/api/ui_prefs/navigation');
    if(!response.ok||!validShared(data))throw Error('read');return data;
  }
  async function pullPins(force=false){
    resetCounters();const owner=ownerId();
    if(!owner||!syncPins()||syncBusyPins||document.hidden||document.getElementById('np-ux-sheet')?.open||navigator.onLine===false||typeof fetch!=='function'||(!force&&Date.now()-lastPinsRead<60000))return;
    syncBusyPins=true;lastPinsRead=Date.now();const seq=++pinReadSequence;
    try{const d=await readShared();if(owner!==ownerId()||seq!==pinReadSequence||!syncPins()||!d.revision||document.getElementById('np-ux-sheet')?.open)return;
      const saved=loadPref(SHARED_KEY,null);if(saved?.owner===owner&&saved.revision>d.revision)return;
      savePref(SHARED_KEY,{owner,pins:d.pins,revision:d.revision});N.refreshPins();
    }catch(_){}finally{if(seq===pinReadSequence)syncBusyPins=false;}
  }
  N.refreshNavigation=function(){if(!window.document)return;applyAppearance();N.refreshPins();void refreshCounts();void pullPins();};
  N.refreshPins=function(){
    const host=document.getElementById('np-next-pins');if(!host)return;
    const ids=pinIds(), buttons=searchableTabs().filter(b=>ids.includes(b.dataset.tab));
    buttons.sort((a,b)=>ids.indexOf(a.dataset.tab)-ids.indexOf(b.dataset.tab));
    const signature=JSON.stringify([activeTab,buttons.map(b=>[b.dataset.tab,b.querySelector('.tab-label')?.textContent])]);
    if(host.dataset.signature===signature){renderCounts();return;}
    host.dataset.signature=signature;host.replaceChildren();
    for(const tab of buttons){
      const b=make('button',(tab.querySelector('.tab-icon')?.textContent||'')+' '+(tab.querySelector('.tab-label')?.textContent||''));
      b.type='button';b.dataset.pinId=tab.dataset.tab;b.setAttribute('aria-pressed',String(tab.dataset.tab===activeTab));b.onclick=()=>{if(searchableTabs().includes(tab))tab.click();};host.append(b);
    }
    const settings=make('button','⚙');settings.type='button';settings.setAttribute('aria-label','Настроить быстрые вкладки');settings.onclick=()=>N.configurePins();host.append(settings);
    const trash=make('button','🗑 Корзина');trash.type='button';trash.id='np-next-trash-button';trash.onclick=()=>N.openTrash();host.append(trash);renderCounts();
  };
  N.refreshContinue=function(){
    const host=document.getElementById('today-quick-entry');if(!host)return;
    let button=document.getElementById('np-next-continue');
    if(!button){button=make('button');button.id='np-next-continue';button.type='button';button.style.gridColumn='1 / -1';host.append(button);}
    const workspace=window.NPWorkspace;
    const draft=workspace?.latestResumableDraft?.();
    const previous=matchingTabs('').find(tab=>!['today','game'].includes(tab.dataset.tab));
    button.hidden=activeTab!=='today'||(!draft&&!previous)||!appearance().continue;
    const label=draft?'Продолжить черновик':previous?'Продолжить: '+previous.querySelector('.tab-label').textContent:'';
    if(button.textContent!==label)button.textContent=label;
    // The label never exposes draft content, and a stale button must not
    // reopen another account's draft or a draft that is now in the outbox.
    const uid=ownerId();
    if(draft) button.onclick=()=>{
      if(activeTab!=='today'||ownerId()!==uid||window.NPWorkspace!==workspace||
          workspace.latestResumableDraft()!==draft){N.refreshContinue();return;}
      void workspace.openDraft(draft);
    };
    else if(previous)button.onclick=()=>{if(ownerId()===uid&&searchableTabs().includes(previous))previous.click();};
    else button.onclick=null;
  };
  function actionDialog(title){
    document.getElementById('np-ux-sheet')?.remove();document.getElementById('np-trash-sheet')?.remove();
    const sheet=make('dialog');sheet.id='np-ux-sheet';sheet.setAttribute('aria-label',title);
    sheet.append(make('h3',title));const close=make('button','Закрыть');close.type='button';close.onclick=()=>sheet.close();sheet.append(close);
    sheet.addEventListener('close',()=>sheet.remove());document.body.append(sheet);sheet.showModal();return sheet;
  }
  N.openTrash=async function(){
    const sheet=actionDialog('Корзина');
    sheet.id='np-trash-sheet';
    const uid=ownerId();
    const alive=()=>sheet.isConnected&&sheet.open&&uid&&ownerId()===uid;
    const close=sheet.querySelector('button');
    const labels={note:'Заметки',todo:'Задачи',reminder:'Напоминания',expense:'Расходы',subscription:'Подписки',colleague:'Коллеги',calendar:'Календарь'};
    const selected=new Set();
    let items=[],busy=false,ready=false;
    const info=make('p','Записи можно восстановить в течение 30 дней. После окончательного удаления восстановление из корзины невозможно.');
    const filter=make('select');filter.setAttribute('aria-label','Тип записи');
    for(const [key,label] of [['','Все записи'],...Object.entries(labels)]){
      const option=make('option',label);option.value=key;filter.append(option);
    }
    const query=make('input');query.type='search';query.placeholder='Поиск в корзине';query.setAttribute('aria-label','Поиск в корзине');
    const status=make('p','Загрузка…');status.setAttribute('role','status');
    const count=make('p','');count.setAttribute('aria-live','polite');
    const refresh=make('button','Обновить корзину');refresh.type='button';
    const controls=make('div',null,'np-trash-controls');
    const all=make('button','Выбрать видимые');const restore=make('button','Восстановить');const purge=make('button','Удалить навсегда');
    for(const b of [all,restore,purge])b.type='button';
    purge.className='np-action-danger';
    controls.append(all,restore,purge,refresh);
    const list=make('div');list.id='np-trash-list';
    sheet.append(info,filter,query,count,controls,status,list);
    sheet.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
    function visible(){
      const q=query.value.trim().toLocaleLowerCase('ru');
      return items.filter(item=>(!filter.value||item.kind===filter.value)&&(!q||String(item.title+' '+(item.list||'')).toLocaleLowerCase('ru').includes(q)));
    }
    function sync(){
      const rows=visible(),chosen=rows.filter(x=>selected.has(x.token)).length;
      filter.disabled=query.disabled=busy;
      refresh.disabled=close.disabled=busy;
      all.disabled=busy||!ready||!rows.length;
      all.textContent=rows.length&&chosen===Math.min(rows.length,100)?'Снять выбор':'Выбрать видимые';
      restore.disabled=purge.disabled=busy||!ready||!selected.size;
      count.textContent='Показано: '+rows.length+' из '+items.length+' · Выбрано: '+selected.size;
      restore.textContent='Восстановить'+(selected.size?' ('+selected.size+')':'');
      purge.textContent='Удалить навсегда'+(selected.size?' ('+selected.size+')':'');
    }
    function draw(){
      if(!alive())return;
      list.replaceChildren();
      for(const item of visible()){
        const card=make('label',null,'np-trash-card'),check=make('input');check.type='checkbox';check.checked=selected.has(item.token);check.disabled=busy||!ready;
        check.onchange=()=>{if(!alive()||busy||!ready)return;if(check.checked){if(selected.size>=100){check.checked=false;notify('Не больше 100 записей за раз');return;}selected.add(item.token);}else selected.delete(item.token);sync();};
        const body=make('div');body.append(make('strong',item.title||'Без текста'));
        const date=new Date(item.deleted_at*1000),days=Math.max(0,Math.ceil((item.expires_at*1000-Date.now())/86400000));
        body.append(make('small',(labels[item.kind]||item.kind)+' · '+date.toLocaleString('ru-RU',{timeZone:'Europe/Moscow'})+' МСК'+' · осталось '+days+' дн.'+(item.list?' · '+item.list:'')+(item.attachments?' · вложений: '+item.attachments:'')));
        card.append(check,body);list.append(card);
      }
      if(!list.children.length&&ready)list.append(make('p',items.length?'Нет совпадений':'Корзина пуста'));
      sync();
    }
    async function load(){
      const {response,data}=await navFetch('/api/trash');
      if(!response.ok||!data.ok||!Array.isArray(data.items))throw Error('load');
      if(!alive())return;
      items=data.items;for(const token of selected)if(!items.some(x=>x.token===token))selected.delete(token);
      ready=true;draw();
    }
    async function change(action){
      if(busy||!ready||!selected.size||!alive())return;
      const tokens=[...selected];
      const changingReminder=items.some(x=>selected.has(x.token)&&['todo','reminder'].includes(x.kind));
      const prompt=action==='purge'?'Окончательно удалить '+tokens.length+' записей? Восстановление из корзины будет невозможно.':
        'Восстановить '+tokens.length+' записей?'+(changingReminder?' Будущие напоминания могут снова стать активными.':'');
      if(!window.confirm(prompt))return;
      if(!alive())return;
      busy=true;ready=false;status.textContent='Выполняется…';draw();
      try{
        const {response,data}=await navFetch('/api/trash/batch',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,tokens})});
        if(!response.ok||!Array.isArray(data.results)||data.results.length!==tokens.length||
          new Set(data.results.map(x=>x.token)).size!==tokens.length||
          data.results.some(x=>!tokens.includes(x.token)||typeof x.ok!=='boolean'))throw Error('write');
        if(ownerId()!==uid)return;
        const successes=data.results.filter(x=>x.ok),failed=data.results.filter(x=>!x.ok);
        if(successes.length&&action==='restore')window.NPWorkspace?.sync?.();
        if(!alive())return;
        for(const x of successes)selected.delete(x.token);
        status.textContent='Успешно: '+successes.length+(failed.length?' · Ошибок: '+failed.length+' · '+String(failed[0].error||''):'')+(successes.some(x=>x.paused)?' · Просроченное напоминание на паузе':'');
        try{await load();}catch(_){if(alive())status.textContent+=' · Не удалось обновить список. Нажми «Обновить корзину».';}
      }catch(_){if(alive())status.textContent='Не удалось подтвердить действие. Нажми «Обновить корзину» перед повтором.';}
      finally{busy=false;if(alive())draw();}
    }
    all.onclick=()=>{if(!alive()||busy||!ready)return;const rows=visible();if(rows.filter(x=>selected.has(x.token)).length===Math.min(rows.length,100))rows.forEach(x=>selected.delete(x.token));else for(const item of rows){if(selected.size>=100)break;selected.add(item.token);}draw();};
    restore.onclick=()=>change('restore');purge.onclick=()=>change('purge');
    filter.onchange=query.oninput=()=>{if(!alive()||busy)return;selected.clear();draw();};
    async function refreshList(){
      if(busy||!alive())return;
      busy=true;ready=false;status.textContent='Загрузка…';draw();
      try{await load();if(alive())status.textContent='Всего записей: '+items.length;}
      catch(_){if(alive())status.textContent='Не удалось загрузить корзину. Проверь соединение и нажми «Обновить корзину».';}
      finally{busy=false;if(alive())draw();}
    }
    refresh.onclick=refreshList;
    await refreshList();
  };
  N.configureAppearance=function(){
    const sheet=actionDialog('Оформление'),owner=ownerId(),draft=appearance();
    const choose=(title,key,options)=>{
      const row=make('label',null,'np-ux-field'),control=make('select');control.setAttribute('aria-label',title);
      for(const [id,label] of options){const option=make('option',label);option.value=id;control.append(option);}
      control.value=draft[key];control.onchange=()=>{draft[key]=control.value;};row.append(make('span',title),control);sheet.append(row);
    };
    choose('Плотность','density',[['compact','Компактная'],['normal','Обычная']]);
    choose('Размер кнопок','buttons',[['normal','Обычные'],['large','Крупные']]);
    choose('Размер текста','text',[['normal','Обычный'],['large','Крупный'],['xlarge','Очень крупный']]);
    choose('Акцент навигации','accent',[['theme','Как в теме'],['blue','Синий'],['purple','Фиолетовый'],['green','Зелёный'],['orange','Оранжевый']]);
    for(const [key,label] of [['counts','Счётчики разделов'],['continue','Кнопка «Продолжить»']]){
      const row=make('label',null,'np-ux-field'),input=make('input');input.type='checkbox';input.checked=draft[key];input.onchange=()=>draft[key]=input.checked;row.append(make('span',label),input);sheet.append(row);
    }
    sheet.append(make('p','Размер текста относится к навигации и основным карточкам. Настройки оформления хранятся на этом устройстве. Счётчик чатов появляется после загрузки списка переписок.','np-ux-note'));
    if(typeof window.NPWorkspace?.showToday==='function'){
      const blocks=make('button','Настроить блоки «Мой экран»');blocks.type='button';blocks.onclick=()=>{sheet.close();window.NPWorkspace.showToday();};sheet.append(blocks);
    }
    const reset=make('button','По умолчанию');reset.type='button';reset.onclick=()=>{
      if(owner!==ownerId())return;
      try{savePref(UX_KEY,UX_DEFAULT);applyAppearance();sheet.close();}catch(_){notify('Не удалось сохранить настройки');}
    };
    const save=make('button','Сохранить оформление');save.type='button';save.onclick=()=>{
      if(owner!==ownerId()){sheet.close();notify('Аккаунт изменился');return;}
      try{savePref(UX_KEY,cleanUX(draft));applyAppearance();void refreshCounts(true);sheet.close();}catch(_){notify('Не удалось сохранить настройки');}
    };sheet.append(save,reset);
  };
  N.configurePins=function(){
    const owner=ownerId(),sheet=actionDialog('Быстрые вкладки'),ids=pinIds().filter(id=>syncPins()||searchableTabs().some(b=>b.dataset.tab===id)),list=make('div');
    pinReadSequence++;syncBusyPins=false;
    const count=make('p');count.setAttribute('role','status');
    const modeRow=make('label',null,'np-ux-field'),sync=make('input');sync.type='checkbox';sync.checked=syncPins();sync.setAttribute('aria-label','Общий набор на всех устройствах');
    modeRow.append(make('span','Общий набор на всех устройствах'),sync);
    const remoteStatus=make('p','','np-ux-note');remoteStatus.setAttribute('aria-live','polite');
    const load=make('button','Загрузить общий набор');load.type='button';load.hidden=!sync.checked;
    const appearanceButton=make('button','Оформление');appearanceButton.type='button';appearanceButton.onclick=()=>N.configureAppearance();
    let remote=null,loading=false,saving=false,sequence=0,mustLoad=false;
    const cachedAtOpen=loadPref(SHARED_KEY,null),wasSynced=syncPins();
    let localDraft=localPins().filter(id=>searchableTabs().some(b=>b.dataset.tab===id));
    const alive=()=>sheet.isConnected&&sheet.open&&owner===ownerId();
    const filter=make('input');filter.type='search';filter.placeholder='Найти вкладку';filter.setAttribute('aria-label','Найти вкладку');filter.style.width='100%';filter.style.boxSizing='border-box';filter.oninput=()=>draw();
    const hint=make('p','','np-ux-note');
    function draw(){
      count.textContent='Закреплено: '+ids.length+' из '+PIN_LIMIT;
      list.replaceChildren();const available=searchableTabs(),byId=new Map(available.map(b=>[b.dataset.tab,b]));const preferred=['android-telegram','colleagues'];const ordered=[...ids,...preferred.filter(id=>byId.has(id)&&!ids.includes(id)),...available.map(b=>b.dataset.tab).filter(id=>!ids.includes(id)&&!preferred.includes(id))];
      hint.textContent=[!byId.has('android-telegram')?'Чаты Telegram доступны в NPCore APK.':'',!byId.has('colleagues')?'Если раздел «Коллеги» скрыт, включи его в «Система → Мои вкладки».':''].filter(Boolean).join(' ');hint.hidden=!hint.textContent;
      const forms=searchForms(filter.value||'');let shown=0;
      for(const id of ordered){
        const tab=byId.get(id),title=tab?.querySelector('.tab-label')?.textContent?.trim()||(id==='android-telegram'?'Чаты (только APK)':'Недоступно здесь ('+id+')');
        if(forms[0]&&!searchScore(title+' '+(tab?.dataset.searchAliases||''),forms))continue;shown++;
        const row=make('div',null,'np-ux-row'),label=make('label'),check=make('input');check.type='checkbox';check.checked=ids.includes(id);check.disabled=saving;
        check.onchange=()=>{if(saving)return;if(check.checked){if(ids.length>=PIN_LIMIT){check.checked=false;notify('Не больше '+PIN_LIMIT+' вкладок');return;}if(!ids.includes(id))ids.push(id);}else ids.splice(ids.indexOf(id),1);draw();};
        label.append(check,document.createTextNode(' '+title));row.append(label);
        for(const [delta,text] of [[-1,'↑'],[1,'↓']]){
          const b=make('button',text);b.type='button';const at=ids.indexOf(id);b.disabled=saving||at<0||at+delta<0||at+delta>=ids.length;b.onclick=()=>{[ids[at],ids[at+delta]]=[ids[at+delta],ids[at]];draw();};row.append(b);
        }list.append(row);
      }
      if(!shown)list.append(make('p','Вкладки не найдены.'));
    }
    const save=make('button','Сохранить');save.type='button';
    function controls(){
      sync.disabled=saving;appearanceButton.disabled=saving;load.hidden=!sync.checked;load.disabled=saving||loading||!remote||!remote.revision;
      save.disabled=saving||(sync.checked&&(loading||!remote||mustLoad));
    }
    async function read(){
      const seq=++sequence;loading=true;remote=null;remoteStatus.textContent='Загрузка общего набора…';controls();
      try{
        const data=await readShared();if(!alive()||seq!==sequence||!sync.checked)return;remote=data;
        mustLoad=mustLoad||(wasSynced&&data.revision>0&&(cachedAtOpen?.owner!==owner||cachedAtOpen.revision!==data.revision));
        remoteStatus.textContent=mustLoad?'Набор изменился на другом устройстве. Загрузи актуальный вариант перед сохранением.':data.revision?'Сохранение заменит общий набор. Чтобы использовать серверный вариант, нажми «Загрузить общий набор».':'Общий набор ещё не создан. Сохранение опубликует выбранные разделы.';
      }catch(_){if(alive()&&seq===sequence)remoteStatus.textContent='Нет связи с сервером. Локальный режим остаётся доступен.';}
      finally{if(seq===sequence){loading=false;if(alive())controls();}}
    }
    sync.onchange=()=>{
      if(sync.checked){localDraft=[...ids];void read();}
      else{sequence++;loading=false;remote=null;mustLoad=false;ids.splice(0,ids.length,...localDraft);remoteStatus.textContent='Закрепления только на этом устройстве.';draw();}
      controls();
    };
    load.onclick=()=>{if(!remote||!alive()||saving)return;ids.splice(0,ids.length,...remote.pins);mustLoad=false;draw();controls();remoteStatus.textContent='Загружен общий набор. Нажми «Сохранить».';};
    save.onclick=async()=>{
      if(!alive()){sheet.close();notify('Аккаунт изменился');return;}
      const selected=ids.filter(id=>sync.checked||searchableTabs().some(b=>b.dataset.tab===id)).slice(0,PIN_LIMIT);
      if(!sync.checked){
        try{savePref(pinKey(),selected);savePref(SYNC_KEY,false);N.refreshPins();sheet.close();}catch(_){notify('Не удалось сохранить настройки');}return;
      }
      if(!remote||saving||mustLoad)return;
      saving=true;pinReadSequence++;syncBusyPins=true;controls();draw();remoteStatus.textContent='Сохраняю общий набор…';
      try{
        const {response,data}=await navFetch('/api/ui_prefs/navigation',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({pins:selected,revision:remote.revision})});
        if(!alive())return;
        if(response.status===409){
          remote=null;mustLoad=true;remoteStatus.textContent='Набор изменился на другом устройстве. Загрузи актуальный вариант.';saving=false;controls();draw();void read();return;
        }
        if(!response.ok||!validShared(data))throw Error('save');
        savePref(SHARED_KEY,{owner,pins:data.pins,revision:data.revision});savePref(SYNC_KEY,true);N.refreshPins();sheet.close();
      }catch(_){if(alive())remoteStatus.textContent='Не удалось подтвердить сохранение. Проверь связь и загрузи актуальный набор.';}
      finally{saving=false;syncBusyPins=false;if(alive()){controls();draw();}}
    };
    sheet.append(count,make('p','Остальные доступны через «Разделы». Локальный набор сохраняется отдельно.'),modeRow,remoteStatus,load,filter,hint,list,save,appearanceButton);
    draw();controls();if(sync.checked)void read();
  };
  N.openAdd=function(){
    const sheet=actionDialog('Быстрое добавление');
    const actions=window.NPMiniappOverview?.listActions?.()||[];
    const rows=actions.filter(a=>a.category==='create');
    const preferred={inbox:'inbox-capture',todos:'todo',notes:'note',reminders:'reminder',expenses:'expense'}[activeTab];
    rows.sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
    for(const a of rows){const b=make('button',a.title);b.type='button';b.onclick=()=>{sheet.close();window.NPMiniappOverview?.action(a.id);};sheet.append(b);}
    const shared=availableTabs().find(b=>b.dataset.tab==='shared');
    if(shared){
      const b=make('button','Напоминание по общему списку');b.type='button';
      b.onclick=async()=>{
        sheet.close();const picker=actionDialog('Выбрать общий список'),status=make('p','Загрузка…');picker.append(status);
        try{
          const response=await fetch('/api/shared',{cache:'no-store'});const data=await response.json();
          if(!response.ok||!data.ok||!Array.isArray(data.lists))throw Error('load');
          if(!picker.isConnected||!picker.open)return;
          status.textContent=data.lists.length?'Выбери список':'Общих списков нет';
          for(const item of data.lists){
            if(!Number.isSafeInteger(Number(item.id)))continue;
            const choice=make('button',String(item.title||item.name||'Список'));choice.type='button';
            choice.onclick=()=>{picker.close();if(availableTab(shared)){shared.click();window.shPersonalReminders?.(Number(item.id));}};picker.append(choice);
          }
        }catch(_){status.textContent='Не удалось загрузить списки';}
      };sheet.append(b);
    }
    for(const [tab,label,fn] of [['colleagues','Добавить коллегу',()=>window.colleagueEdit?.()],['subs','Добавить подписку',()=>window.subsOpenForm?.()],['calendar','Добавить событие',async()=>{await window.loadCalendar?.();if(document.body.dataset.npView==='calendar')window.calOpenEventForm?.();}]]){
      const target=availableTabs().find(b=>b.dataset.tab===tab);if(!target)continue;
      const b=make('button',label);b.type='button';b.onclick=async()=>{sheet.close();target.click();try{await fn();}catch(_){notify('Не удалось открыть форму');}};sheet.append(b);
    }
  };
  function start(){
    css();
    buildToolbar();syncLabel();N.refreshContinue();N.refreshNavigation();
    window.setInterval(()=>{if(!document.hidden){void refreshCounts();void pullPins();renderCounts();}},60000);
    window.addEventListener('online',()=>{void refreshCounts(true);void pullPins(true);});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)N.refreshNavigation();});
    if(window._npStartSearch===true&&document.body.dataset.npView==='today'){
      window._npStartSearch=false;
      startupFocusPending=true;
      N.openSearch('','');
      if(startupFocusPending)queryInput.setAttribute('autofocus','');
    }
  }
  if(document.readyState==='loading')
    document.addEventListener('DOMContentLoaded',start,{once:true});
  else start();
})();

;(() => {
  'use strict';
  function mountUserLogin(){
    if(window.NPCoreAndroid||window.NPCoreAndroidUid)return;
    const tg=window.Telegram?.WebApp,raw=tg?.initData;
    if(typeof raw!=='string'||!raw)return;
    const launch=new URLSearchParams(raw).get('start_param')||'';
    if(!/^npuser_[a-f0-9]{64}$/.test(launch)||document.getElementById('np-user-login'))return;
    const node=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
    const panel=node('dialog');panel.id='np-user-login';
    Object.assign(panel.style,{maxWidth:'420px',width:'calc(100% - 32px)',boxSizing:'border-box',borderRadius:'16px',padding:'20px',color:'var(--text-color, #eee)',background:'var(--card-bg, #17212b)',border:'1px solid #666'});
    const title=node('h2','Вход в NPCore User');
    const info=node('p','Подтверждай только запрос, который ты сам только что открыл в установленном NPCore User. Сверь номер запроса на обоих экранах.');
    const number=node('strong',launch.slice(7,15).toUpperCase());
    const status=node('p');status.setAttribute('role','status');
    const confirm=node('button','Подтвердить вход'),cancel=node('button','Отмена');
    confirm.type=cancel.type='button';
    for(const b of [confirm,cancel])Object.assign(b.style,{display:'block',width:'100%',minHeight:'46px',marginTop:'12px'});
    let busy=false,done=false;
    const close=()=>{if(busy)return;panel.close();if(done)try{tg.close();}catch(_){}};
    cancel.onclick=close;
    panel.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    confirm.onclick=async()=>{
      if(busy||done)return;
      busy=true;confirm.disabled=true;cancel.disabled=true;status.textContent='Подтверждение…';
      try{
        const r=await fetch('/api/android/full/user-link/approve',{method:'POST',cache:'no-store',credentials:'omit',
          headers:{'Content-Type':'application/json','X-Telegram-Init-Data':raw},body:JSON.stringify({confirm:true})});
        if(!r.ok)throw Error(String(r.status));
        if((await r.json()).ok!==true)throw Error('response');
        done=true;status.textContent='Вход подтверждён. Вернись в приложение NPCore User — оно подключится автоматически.';
        cancel.textContent='Закрыть MiniApp';confirm.hidden=true;
      }catch(e){
        status.textContent=e.message==='403'?'Запрос устарел или этому аккаунту недоступен NPCore User. Открой новый запрос из APK.':e.message==='409'?'Достигнут лимит устройств. Отзови старое подключение.':'Не удалось подтвердить вход. Повтори.';
        confirm.disabled=false;
      }finally{busy=false;cancel.disabled=false;}
    };
    panel.append(title,info,number,status,confirm,cancel);
    document.body.append(panel);panel.showModal();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mountUserLogin,{once:true});
  else mountUserLogin();
})();
