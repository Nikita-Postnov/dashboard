const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const fs = require('node:fs');

(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH ? {executablePath:process.env.NPCORE_CHROMIUM_PATH} : {})});
  try {
    const page=await browser.newPage({viewport:{width:360,height:800}});
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    let trash=[{token:'a'.repeat(32),kind:'note',title:'Удалённая заметка',deleted_at:Math.floor(Date.now()/1000),expires_at:Math.floor(Date.now()/1000)+2592000},{token:'b'.repeat(32),kind:'todo',title:'Удалённая задача',deleted_at:Math.floor(Date.now()/1000),expires_at:Math.floor(Date.now()/1000)+2592000}];
    const trashRequests=[];
    const searchRequests=[];
    await page.route('https://npcore.test/**',async route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/api/miniapp/unified-search'){
        searchRequests.push(Object.fromEntries(url.searchParams));
        await route.fulfill({json:{ok:true,total:1,groups:{colleagues:[{kind:'colleagues',id:7,text:'Иван Иванов',date:'2026-12-11'}]}}});return;
      }
      if(url.pathname==='/api/trash'){await route.fulfill({json:{ok:true,items:trash}});return;}
      if(url.pathname==='/api/trash/batch'){const body=route.request().postDataJSON();trashRequests.push(body);trash=trash.filter(x=>!body.tokens.includes(x.token));await route.fulfill({json:{ok:true,results:body.tokens.map(token=>({token,ok:true}))}});return;}
      if(url.pathname==='/api/shared'){await route.fulfill({json:{ok:true,lists:[{id:3,title:'Общий список'}]}});return;}
      await route.fulfill({contentType:'text/html',body:'<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>body{margin:8px;--bg:white;--secondary:#eee;--border:#aaa;--text:#111;--link:#05a;--hint:#666} [hidden]{display:none!important}.np-tab-hidden{display:none!important}.tabs{display:none}.np-next-nav-open .tabs{display:block}</style></head><body data-np-view="today"><div class="tabs">'+['today','todos','notes','reminders','calendar','colleagues','subs','shared','expenses'].map(id=>'<button class="tab" data-tab="'+id+'"><span class="tab-label">'+id+'</span></button>').join('')+'</div><div id="today-quick-entry"></div><div id="today-list"></div></body></html>'});
    });
    await page.goto('https://npcore.test/');
    await page.evaluate(()=>{
      window.Telegram={WebApp:{initDataUnsafe:{user:{id:123}}}};
      window.NPNextPersonalStorage=localStorage;
      window._npStartSearch=true; // Legacy cached HTML must not reopen search.
      window.actions=[];
      window.showTab=tab=>{document.body.dataset.npView=tab;window.NPMiniappNext.onTab(tab);window.actions.push(tab);};
      for(const b of document.querySelectorAll('.tab'))b.onclick=()=>window.showTab(b.dataset.tab);
      window.NPMiniappOverview={listActions:()=>[{id:'todo',title:'Новая задача',category:'create'},{id:'note',title:'Новая заметка',category:'create'}],action:id=>window.actions.push('create:'+id)};
      window.revealLinkedColleague=id=>window.actions.push('colleague:'+id);
      window.shPersonalReminders=id=>window.actions.push('shared:'+id);
      window.toast=()=>{};
    });
    await page.addScriptTag({path:'miniapp_next.js'});
    assert.equal(await page.locator('#np-next-panel').count(),0);
    assert.equal(await page.locator('body').getAttribute('data-np-view'),'today');
    assert.equal(await page.evaluate(()=>document.activeElement===document.body),true);
    await page.locator('#np-next-search-button').click();
    assert.ok(await page.locator('#np-next-panel').isVisible());
    assert.equal(await page.evaluate(()=>document.activeElement.id),'np-next-query');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#np-next-panel').isVisible(),false);
    await page.locator('#np-next-add-button').click();
    await page.getByRole('button',{name:'Новая задача'}).click();
    assert.ok(await page.evaluate(()=>actions.includes('create:todo')));
    await page.locator('#np-next-add-button').click();
    await page.getByRole('button',{name:'Напоминание по общему списку'}).click();
    await page.getByRole('button',{name:'Общий список',exact:true}).click();
    assert.ok(await page.evaluate(()=>actions.includes('shared:3')));
    assert.equal(await page.locator('#np-next-pins').getByRole('button',{name:'Настроить быстрые вкладки'}).count(),0);
    await page.locator('#np-next-toolbar').getByRole('button',{name:'Настроить быстрые вкладки'}).click();
    await page.locator('#np-ux-sheet').getByLabel('notes',{exact:true}).check();
    await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    assert.ok(await page.evaluate(()=>JSON.parse(localStorage.getItem('ux_pinned_tabs_v1')).includes('notes')));
    await page.locator('#np-next-pins').getByRole('button',{name:'notes',exact:true}).click();
    assert.ok(await page.evaluate(()=>actions.includes('notes')));
    await page.evaluate(()=>document.querySelector('[data-tab="notes"]').classList.add('np-tab-hidden'));
    await page.locator('#np-next-pins').getByRole('button',{name:'notes',exact:true}).waitFor({state:'detached'});
    await page.locator('#np-next-trash-button').click();
    await page.getByText('Удалённая заметка',{exact:true}).waitFor();
    await page.getByLabel('Тип записи').selectOption('note');
    assert.equal(await page.getByText('Удалённая задача',{exact:true}).count(),0);
    await page.getByLabel('Поиск в корзине').fill('нет совпадения');
    assert.equal(await page.locator('#np-trash-list .np-trash-card').count(),0);
    await page.getByLabel('Поиск в корзине').fill('');
    await page.locator('#np-trash-list input[type=checkbox]').check();
    page.once('dialog',d=>d.dismiss());
    await page.getByRole('button',{name:'Восстановить (1)',exact:true}).click();
    assert.equal(trashRequests.length,0);
    page.once('dialog',d=>d.accept());
    await page.getByRole('button',{name:'Восстановить (1)',exact:true}).click();
    await page.getByText('Успешно: 1',{exact:true}).waitFor();
    assert.equal(trashRequests[0].action,'restore');
    await page.getByLabel('Тип записи').selectOption('todo');
    await page.locator('#np-trash-list input[type=checkbox]').check();
    page.once('dialog',d=>d.dismiss());
    await page.getByRole('button',{name:'Удалить навсегда (1)',exact:true}).click();
    assert.equal(trashRequests.length,1);
    page.once('dialog',d=>d.accept());
    await page.getByRole('button',{name:'Удалить навсегда (1)',exact:true}).click();
    await page.getByText('Корзина пуста',{exact:true}).waitFor();
    assert.equal(trashRequests[1].action,'purge');
    await page.locator('#np-trash-sheet').getByRole('button',{name:'Закрыть',exact:true}).click();
    await page.keyboard.press('Control+k');
    await page.locator('#np-next-query').fill('Иван');
    await page.locator('#np-next-results').getByText('Иван Иванов').waitFor();
    await page.locator('#np-next-dates summary').click();
    const requested=page.waitForRequest(r=>r.url().includes('after=2026-12-01'));
    await page.locator('#np-next-dates input').first().fill('2026-12-01');
    await requested;
    await page.locator('#np-next-filters [data-kind="colleagues"]').click();
    await page.waitForFunction(()=>document.querySelector('#np-next-results')?.textContent.includes('Иван Иванов'));
    assert.equal(searchRequests.at(-1).kind,'colleagues');
    await page.locator('#np-next-query').fill('');
    await page.waitForRequest(r=>r.url().includes('q=&')&&r.url().includes('kind=colleagues'));
    await page.locator('#np-next-results').getByText('Иван Иванов').waitFor();
    await page.locator('#np-next-results').getByRole('button',{name:'Открыть',exact:true}).click();
    assert.ok(await page.evaluate(()=>actions.includes('colleague:7')));
    await page.evaluate(()=>showTab('today'));
    assert.equal(await page.locator('#np-next-continue').isVisible(),true);
    for(const width of [320,360,768,1280]){
      await page.setViewportSize({width,height:800});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow '+width);
    }
    const source=fs.readFileSync('miniapp.html','utf8');
    const start=source.indexOf('function _renderToday(d) {');
    const end=source.indexOf('function _todayHuman(iso)',start);
    assert.ok(start>=0&&end>start);
    await page.evaluate(code=>{
      window.escHtml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
      window._todayFxData=null;window._ratesLine=()=>'';window._todayHuman=x=>x;
      window._todayCardBody=(x)=>escHtml(x);window._noteAttachPreview=()=>'';
      window.eval(code);
    },source.slice(start,end));
    const rendered=await page.evaluate(()=>_renderToday({date:'2026-12-11',todos:[{id:10,text:'late',deadline_at:1},{id:11,text:'later'}],calendar_events:[{id:1,text:'event',datetime:'2026-12-11T10:00'}],upcoming_subscriptions:[{id:2,name:'payment',next_charge:'2026-12-12'}]}));
    await page.locator('#today-list').evaluate((node,html)=>node.innerHTML=html,rendered);
    assert.equal(await page.locator('[data-workspace-block="overdue"] .today-card').count(),1);
    assert.equal(await page.locator('[data-workspace-block="todos"] .today-card').count(),1);
    assert.equal(await page.locator('[data-workspace-block="calendar_events"] .today-card').count(),1);
    assert.equal(await page.locator('[data-workspace-block="upcoming_subscriptions"] .today-card').count(),1);
    assert.deepEqual(errors,[]);
    // Actual app CSS and markup, not a separately styled mockup. No live
    // API calls or boot code; isolate the existing viewport event handler.
    const layout=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
    const layoutErrors=[];layout.on('pageerror',e=>layoutErrors.push(e.message));
    const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
    await layout.route('**/*',route=>route.abort());
    await layout.setContent(fixture,{waitUntil:'domcontentloaded'});
    const kbStart=source.indexOf('(function _kbFix() {');
    const kbEnd=source.indexOf('// Глобальная обёртка fetch',kbStart);
    assert.ok(kbStart>0&&kbEnd>kbStart);
    await layout.evaluate(code=>{window.tg=undefined;window.eval(code);},source.slice(kbStart,kbEnd));
    const keyStart=source.indexOf("document.addEventListener('keydown', function (e) {\n  var ov = document.getElementById('qadd-ov');");
    const keyEnd=source.indexOf('function _qaRender()',keyStart);
    const revealStart=source.indexOf('function _qaRevealResult() {');
    const revealEnd=source.indexOf('window.qaddGo = async function',revealStart);
    assert.ok(keyStart>=0&&keyEnd>keyStart&&revealStart>=0&&revealEnd>revealStart);
    await layout.evaluate(code=>{window._qaItems=[{}];window._qaAnswer=null;window._qaPlan=null;window.eval(code);},source.slice(keyStart,keyEnd)+'\n'+source.slice(revealStart,revealEnd));
    await layout.evaluate(()=>{
      // Scripts were removed above, including the normal first-frame unlock.
      document.documentElement.classList.remove('np-first-frame-pending');
      document.getElementById('qadd-ov').classList.add('show');
      document.getElementById('qadd-qr').style.display='';
      document.getElementById('qadd-examples').open=true;
      const body=document.getElementById('qadd-items');
      for(let i=0;i<8;i++){const div=document.createElement('div');div.className='qadd-it';div.textContent='Синтетическая запись '+i;div.style.minHeight='95px';body.append(div);}
      document.getElementById('qadd-go').textContent='Сохранить';
    });
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      await layout.locator('#qadd-in').focus();
      await layout.setViewportSize({width,height:300});
      await layout.waitForFunction(()=>document.querySelector('#qadd-ov').classList.contains('kb-open'));
      const metrics=await layout.evaluate(()=>{
        const footer=document.querySelector('.qadd-footer'),scroll=document.querySelector('.qadd-scroll-body');
        scroll.scrollTop=0;window._qaRevealResult();
        const revealed=scroll.scrollTop>0;
        const rect=footer.getBoundingClientRect();
        const before=document.getElementById('qadd-go').getBoundingClientRect();
        scroll.scrollTop=scroll.scrollHeight;
        const after=document.getElementById('qadd-go').getBoundingClientRect();
        return {width:document.documentElement.clientWidth,footer:[rect.top,rect.bottom,rect.left,rect.right],viewport:visualViewport.height,scroll:scroll.scrollHeight>scroll.clientHeight,revealed,button:[after.top,after.bottom,after.left,after.right,after.height],stationary:Math.abs(before.top-after.top)<1};
      });
      assert.ok(metrics.scroll,'QuickAdd needs an internal scroll area '+width);
      assert.ok(metrics.revealed,'Parsed result should scroll into view '+width);
      assert.ok(metrics.stationary,'Save button moved when scrolling '+width);
      assert.ok(metrics.footer[0]>=0&&metrics.footer[1]<=metrics.viewport+1,'Footer outside keyboard viewport '+width+': '+JSON.stringify(metrics));
      assert.ok(metrics.button[2]>=0&&metrics.button[3]<=metrics.width+1&&metrics.button[4]>=44,'Save control clipped or too small '+width);
      await layout.locator('#qadd-go').evaluate(node=>{node.onclick=()=>window.clicked=true;});
      await layout.locator('#qadd-go').click();
      assert.equal(await layout.evaluate(()=>window.clicked),true);
      await layout.setViewportSize({width,height:800});
    }
    await layout.locator('#qadd-go').focus();
    await layout.keyboard.press('Tab');
    assert.equal(await layout.evaluate(()=>document.activeElement===document.querySelector('#qadd-examples summary')),true);
    await layout.keyboard.press('Shift+Tab');
    assert.equal(await layout.evaluate(()=>document.activeElement.id),'qadd-go');
    // Actual QuickAdd schedule markup preserves the known date without
    // prefilling a clock and combines the fields only after explicit input.
    const scheduleSetStart=source.indexOf('window._qaSet = function (i, k, v, quiet)');
    const scheduleSetEnd=source.indexOf('window._qaDel =',scheduleSetStart);
    assert.ok(scheduleSetStart>=0&&scheduleSetEnd>scheduleSetStart);
    await layout.evaluate(code=>{
      window.escHtml=v=>String(v).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');
      window._qaItems=[{type:'reminder',text:'Позвонить',known_date:'2027-01-03',when:null,at_ts:null,needs_review:true,schedule_only:true,review_reason:'Укажи время'}];
      window._qaRender=()=>document.getElementById('qadd-items').innerHTML='<div class="qadd-it">'+window._qaReminderSchedule(window._qaItems[0],0,'')+'</div>';
      window.eval(code);window._qaRender();
    },source.slice(scheduleSetStart,scheduleSetEnd));
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      assert.equal(await layout.getByLabel('Дата напоминания',{exact:true}).inputValue(),'2027-01-03');
      assert.equal(await layout.getByLabel('Время напоминания',{exact:true}).inputValue(),'');
      const geometry=await layout.evaluate(()=>[document.getElementById('qa-date-0'),document.getElementById('qa-clock-0')].every(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.left>=0&&r.right<=innerWidth+1;}));
      assert.ok(geometry,'partial schedule overflow at '+width);
    }
    await layout.setViewportSize({width:360,height:800});
    if(process.env.NPCORE_SMART_INPUT_SCREENSHOT)await layout.locator('#qadd-items').screenshot({path:process.env.NPCORE_SMART_INPUT_SCREENSHOT});
    await layout.getByLabel('Время напоминания',{exact:true}).fill('15:30');
    await layout.getByLabel('Время напоминания',{exact:true}).dispatchEvent('change');
    assert.equal(await layout.evaluate(()=>window._qaItems[0].when),'2027-01-03T15:30');
    assert.equal(await layout.evaluate(()=>window._qaItems[0].at_ts),null);
    assert.equal(await layout.evaluate(()=>Boolean(window._qaItems[0].needs_review)),false);
    // The three manual editors use their actual markup, including the
    // generated recurrence form and fullscreen note mode.
    const manualStart=source.indexOf('const _REC_WD =');
    const manualEnd=source.indexOf('// Расширённая convert-модалка',manualStart);
    assert.ok(manualStart>0&&manualEnd>manualStart);
    await layout.evaluate(code=>{
      document.getElementById('qadd-ov').classList.remove('show');
      window._kbReset=()=>{};window._focusField=id=>document.getElementById(id).focus();
      // This layout fixture deliberately omits the app's network/parser
      // boot scripts; a reminder's normal blur hook is therefore inert.
      window._remSmartApply=()=>{};window._remSmartPreview=()=>{};
      window.eval(code);
    },source.slice(manualStart,manualEnd));
    for(const width of [320,360,400,768]){
      for(const editor of ['qc-overlay','modal-overlay','rec-overlay','qc-fullscreen']){
        await layout.setViewportSize({width,height:800});
        const fullscreen=editor==='qc-fullscreen',id=fullscreen?'qc-overlay':editor;
        const field=editor==='modal-overlay'?'rem-text':editor==='rec-overlay'?'rec-text':'qc-text';
        const save=editor==='modal-overlay'?'modal-save':editor==='rec-overlay'?'rec-save':'qc-save';
        await layout.evaluate(({id,fullscreen,field})=>{
          for(const name of ['qc-overlay','modal-overlay','rec-overlay']){
            const node=document.getElementById(name);node.classList.remove('show','kb-open');node.style.display='';
          }
          document.querySelector('#qc-overlay .modal').classList.toggle('qc-fs',fullscreen);
          if(id==='rec-overlay'){
            window.openRecurringModal();
            document.getElementById('rec-kind').value='multi_weekly';window.onRecurringKindChange('rec');
          }else{
            document.getElementById(id).classList.add('show');
            if(id==='qc-overlay'){
              for(const key of ['qc-tags-wrap','qc-attach-sec','qc-list-wrap','qc-planning']) {
                const target=document.getElementById(key);target.style.display='';target.hidden=false;
              }
              document.getElementById('qc-subtasks-details').open=true;
            }
            if(id==='modal-overlay')document.getElementById('rem-more-options').open=true;
          }
          const target=document.getElementById(field);target.value='Синтетический текст';target.focus();
        },{id,fullscreen,field});
        await layout.setViewportSize({width,height:300});
        await layout.waitForFunction(id=>document.getElementById(id).classList.contains('kb-open'),id);
        await layout.waitForFunction(({id,field})=>{
          const el=document.getElementById(field),modal=document.querySelector('#'+id+' .modal'),footer=modal.querySelector('.np-editor-actions');
          const r=el.getBoundingClientRect(),m=modal.getBoundingClientRect(),f=footer.getBoundingClientRect();
          return r.top>=m.top-1&&r.bottom<=f.top+1;
        },{id,field});
        const metrics=await layout.evaluate(({id,save})=>{
          const modal=document.querySelector('#'+id+' .modal'),button=document.getElementById(save);
          modal.scrollTop=0;const first=button.getBoundingClientRect();
          modal.scrollTop=modal.scrollHeight;const last=button.getBoundingClientRect(),footer=modal.querySelector('.np-editor-actions').getBoundingClientRect();
          return {first:[first.top,first.bottom],last:[last.top,last.bottom,last.left,last.right,last.height],footer:[footer.top,footer.bottom],viewport:visualViewport.height,screen:document.documentElement.clientWidth,scroll:modal.scrollHeight>modal.clientHeight};
        },{id,save});
        assert.ok(metrics.scroll,'Fixture must need scrolling '+editor+' '+width);
        assert.ok(metrics.first[0]>=0&&metrics.first[1]<=metrics.viewport+1,'Save must start visible: '+editor+' '+width+' '+JSON.stringify(metrics));
        assert.ok(metrics.last[0]>=0&&metrics.last[1]<=metrics.viewport+1&&metrics.last[2]>=0&&metrics.last[3]<=metrics.screen+1&&metrics.last[4]>=44,'Save must stay reachable: '+editor+' '+width+' '+JSON.stringify(metrics));
        await layout.locator('#'+save).evaluate(node=>{node.onclick=()=>window.manualClicked=true;});
        await layout.evaluate(()=>window.manualClicked=false);
        await layout.locator('#'+save).click();
        assert.equal(await layout.evaluate(()=>window.manualClicked),true,'Save tap works: '+editor+' '+width);
        await layout.setViewportSize({width,height:800});
      }
    }
    await layout.setViewportSize({width:1280,height:800});
    await layout.evaluate(()=>{
      document.getElementById('rec-overlay').style.display='none';
      document.getElementById('qc-overlay').classList.add('show');
      document.querySelector('#qc-overlay .modal').classList.remove('qc-fs');
    });
    await layout.waitForFunction(()=>getComputedStyle(document.querySelector('#qc-overlay .np-editor-actions')).position!=='sticky');
    // Real quick-deadline markup and its existing date picker event code.
    const dateTag='<script id="np-task-date-wheel-script">';
    const dateAt=source.indexOf(dateTag);
    assert.ok(dateAt>=0);
    await layout.evaluate(code=>{
      window.Date.now=()=>Date.parse('2026-12-31T20:30:00Z');
      document.getElementById('qc-planning').hidden=false;
      window.eval(code);
    },source.slice(dateAt+dateTag.length,source.indexOf('</script>',dateAt)));
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      await layout.locator('#qc-text').focus();
      await layout.setViewportSize({width,height:300});
      await layout.waitForFunction(()=>document.getElementById('qc-overlay').classList.contains('kb-open'));
      const button=layout.locator('#qc-deadline-presets [data-qc-deadline="tomorrow"]');
      await button.click();
      assert.equal(await layout.locator('#qc-deadline').inputValue(),'2027-01-01T09:00');
      assert.equal(await button.getAttribute('aria-pressed'),'true');
      const bounds=await button.boundingBox();
      assert.ok(bounds && bounds.height>=44 && bounds.x>=0 && bounds.x+bounds.width<=width+1,'Deadline preset must be tappable at '+width);
      await layout.locator('#qc-deadline-presets [data-qc-deadline="clear"]').click();
      assert.equal(await layout.locator('#qc-deadline').inputValue(),'');
      await layout.setViewportSize({width,height:800});
    }
    await layout.evaluate(()=>{
      document.getElementById('qc-overlay').classList.remove('show');
      document.getElementById('today-list').style.display='';
    });
    const records=fs.readFileSync('miniapp_records.js','utf8');
    const startMeta=records.indexOf('  R.taskMeta=function(item)');
    const endMeta=records.indexOf('  R.sortTasks=',startMeta);
    const startStamp=records.indexOf('  function stamp(value)');
    const endStamp=records.indexOf('  let summary=',startStamp);
    const escLine=records.split('\n').find(line=>line.includes('const esc = value'));
    assert.ok(startMeta>=0&&endMeta>startMeta&&startStamp>=0&&endStamp>startStamp&&escLine);
    await layout.evaluate(code=>{
      const R=window.NPRecords={};const PRIORITY={low:'Низкая',normal:'Обычная',high:'Высокая'};
      eval(code);
      window.deadlineClicks=[];window.todayEditTodo=(id,deadline)=>window.deadlineClicks.push([id,deadline]);
      const parent=document.createElement('div');parent.className='today-card';parent.id='synthetic-deadline-card';
      parent.addEventListener('click',()=>window.deadlineClicks.push('parent'));
      parent.innerHTML=R.taskMeta({id:42,text:'Synthetic',done:false});
      document.getElementById('today-list').replaceChildren(parent);
    },escLine+'\n'+records.slice(startStamp,endStamp)+records.slice(startMeta,endMeta));
    await layout.setViewportSize({width:320,height:800});
    const chip=layout.locator('#synthetic-deadline-card .record-deadline-btn');
    await chip.click();
    assert.deepEqual(await layout.evaluate(()=>window.deadlineClicks),[[42,true]]);
    assert.ok(await layout.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Task chip overflow');
    // Actual task card renderer and compact menu, including its workspace
    // sheet stylesheet and live-action delegation. No production APIs.
    const cardStart=source.indexOf('const _renderTodoCard = t => {');
    const cardEnd=source.indexOf('// Группировка по спискам:',cardStart);
    const menuStart=records.indexOf('  R.openTodoActions=function(id)');
    const menuEnd=records.indexOf('  function uuid()',menuStart);
    const helperStart=records.indexOf('  function button(label');
    const actualHelperStart=helperStart>=0?helperStart:records.indexOf('  function button(label, action)');
    const sheetStart=actualHelperStart>=0?actualHelperStart:records.indexOf('  function button(');
    const sheetEnd=records.indexOf('  async function request(',sheetStart);
    const styleLine=fs.readFileSync('miniapp_workspace.js','utf8').split('\n').find(line=>line.includes("style.textContent = '#workspace-bar"));
    assert.ok(cardStart>=0&&cardEnd>cardStart&&menuStart>=0&&menuEnd>menuStart&&sheetStart>=0&&sheetEnd>sheetStart&&styleLine);
    await layout.evaluate(({renderer,menu,helpers,styleLine})=>{
      const R=window.NPRecords,$=id=>document.getElementById(id),notify=()=>{};
      let movingTask=false;
      window.Telegram={WebApp:{initDataUnsafe:{user:{id:123}}}};
      window.currentTab='todos';window._todosCache=[{id:42,text:'Synthetic task',done:false,priority:'normal',list:'default'}];
      window._canMove=(item,delta)=>delta===1;window._icon=()=>'<svg viewBox="0 0 24 24"><path d="M4 12h16"/></svg>';
      window.escHtml=v=>String(v);window._collapsibleText=t=>'<div class="text">'+t+'</div>';
      window._noteAttachPreview=()=>'';window.listLabel=x=>x;
      R.hasReminder=()=>false;R.stepsMarkup=()=>'';window.menuCalls=[];
      R.history=(kind,id)=>window.menuCalls.push([kind,id]);
      eval(styleLine);eval(helpers+'\n'+menu);
      window.eval(renderer+'\nwindow._renderCardFixture=_renderTodoCard;');
      document.getElementById('today-list').style.display='none';
      const host=document.getElementById('todos-list');host.style.display='';host.innerHTML=window._renderCardFixture(window._todosCache[0]);
    },{renderer:source.slice(cardStart,cardEnd),menu:records.slice(menuStart,menuEnd),helpers:records.slice(sheetStart,sheetEnd),styleLine});
    const more=layout.locator('#todo-42 .todo-more-button');
    const secondary=layout.locator('#todo-42 .todo-secondary-action');
    for(const width of [320,360,400]){
      await layout.setViewportSize({width,height:800});
      await layout.evaluate(()=>document.body.dataset.npUx='compact');
      assert.equal(await more.isVisible(),true);assert.equal(await secondary.count(),7);
      assert.equal(await secondary.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).display==='none')),true);
      const rect=await more.boundingBox();assert.ok(rect.height>=44&&rect.x>=0&&rect.x+rect.width<=width);
      await more.click();
      const menu=layout.locator('.todo-action-menu');
      assert.equal(await menu.locator('button').count(),7);
      assert.equal(await menu.locator('[data-todo-menu-action="up"]').isDisabled(),true);
      assert.equal(await menu.locator('[data-todo-menu-action="down"]').isEnabled(),true);
      assert.ok(await menu.evaluate(n=>Array.from(n.querySelectorAll('button')).every(b=>b.getBoundingClientRect().height>=44)));
      await menu.locator('[data-todo-menu-action="history"]').click();
      assert.equal(await layout.locator('#records-sheet.todo-actions-overlay').count(),0);
    }
    assert.deepEqual(await layout.evaluate(()=>window.menuCalls),[['todo',42],['todo',42],['todo',42]]);
    await layout.setViewportSize({width:360,height:800});
    await more.click();await layout.keyboard.press('Escape');
    assert.equal(await layout.locator('#records-sheet.todo-actions-overlay').count(),0);
    assert.equal(await layout.evaluate(()=>document.activeElement?.dataset.todoMore),'42');
    await layout.evaluate(()=>document.body.dataset.npUx='normal');
    assert.equal(await more.isVisible(),false);assert.equal(await secondary.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).display!=='none')),true);
    await layout.evaluate(()=>document.body.dataset.npUx='compact');
    await layout.setViewportSize({width:1280,height:800});
    assert.equal(await more.isVisible(),false);assert.equal(await secondary.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).display!=='none')),true);
    await layout.setViewportSize({width:360,height:800});
    await layout.evaluate(()=>document.documentElement.classList.remove('np-todo-menu-ready'));
    assert.equal(await more.isVisible(),false);assert.equal(await secondary.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).display!=='none')),true);
    // The existing full card renderers provide the original note/reminder
    // controls; the common menu delegates only to the same live buttons.
    const noteStart=source.indexOf('function _noteCard(n)');
    const noteEnd=source.indexOf('let _remTextsSync',noteStart);
    const remStart=source.indexOf('    var _renderRemCard =');
    const remEnd=source.indexOf('    var _tpls =',remStart);
    assert.ok(noteStart>=0&&noteEnd>noteStart&&remStart>=0&&remEnd>remStart);
    await layout.evaluate(({noteCode,remCode,icons,patchList,deleteReminder})=>{
      document.documentElement.classList.add('np-record-menu-ready','np-todo-menu-ready');
      document.getElementById('todos-list').style.display='none';
      eval(icons+'\nwindow._icon=_icon;');
      window._pinMoveBtns=()=>'';window._mdHtml=x=>x;window._subtaskHtml=x=>x;window.recurLabel=()=> 'Разовое';
      window.copyNoteText=text=>window.recordMenuCalls.push(['copy',text]);window.delNote=id=>window.recordMenuCalls.push(['note-delete',id]);window.recordMenuCalls=[];window.realDeleteConfirms=[];window.confirm=text=>{window.realDeleteConfirms.push(text);return false;};eval(deleteReminder+'\nwindow.delRem=delRem;');
      eval(noteCode+'\nwindow.testNoteCard=_noteCard;');
      eval(remCode+'\nwindow.testRemCard=_renderRemCard;');
      const noteHost=document.getElementById('notes-list'),remHost=document.getElementById('reminders-list');
      noteHost.innerHTML=window.testNoteCard({id:41,text:'Длинная заметка с важной информацией',tags:['Личное'],pinned:true});
      eval(patchList+'\nwindow.patchTestList=_npPatchList;');
      window.patchTestList(remHost,[window.testRemCard({id:42,text:'Разовое напоминание',next_run_utc_ts:2000000000,kind:'once',status:'active'}),window.testRemCard({id:43,text:'Шаблон',kind:'once',status:'paused',tpl:true})].join(''));
      window.openRecordTestTab=tab=>{window.currentTab=tab;document.body.dataset.npView=tab;noteHost.style.display=tab==='notes'?'':'none';remHost.style.display=tab==='reminders'?'':'none';};
      window.openRecordTestTab('notes');
    },{noteCode:source.slice(noteStart,noteEnd),remCode:source.slice(remStart,remEnd),icons:source.slice(source.indexOf('const _ICONS ='),source.indexOf('function _icon(name)'))+source.match(/function _icon\(name\) \{[^\n]*\}/)[0],patchList:source.slice(source.indexOf('function _npPatchList(host, html)'),source.indexOf('function _npPatchList(host, html)')+source.slice(source.indexOf('function _npPatchList(host, html)')).indexOf('\n}\n')+3),deleteReminder:source.match(/async function delRem\(id\) \{[\s\S]*?\n\}/)[0]});
    for(const [tab,id] of [['notes','note-41'],['reminders','rem-42']]){
      await layout.evaluate(tab=>window.openRecordTestTab(tab),tab);
      const card=layout.locator('#'+id),trigger=card.locator('.record-more-button'),original=card.locator('button[data-record-action]');
      for(const width of [320,360,400]){
        await layout.setViewportSize({width,height:800});
        assert.equal(await trigger.isVisible(),true);
        assert.equal(await original.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).display==='none')),true);
        assert.ok(await card.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
        await trigger.click();
        const menu=layout.locator('#records-sheet .todo-action-menu');
        assert.equal(await menu.locator('button').count(),await original.count());
        assert.ok(await menu.locator('button').last().evaluate(b=>b.classList.contains('np-action-danger')));
        assert.ok(await menu.evaluate(n=>Array.from(n.querySelectorAll('button')).every(b=>b.getBoundingClientRect().height>=44&&b.scrollWidth<=b.clientWidth+1)));
        await menu.getByRole('button',{name:'⎘ Копировать текст'}).click();
      }
      await trigger.click();await layout.keyboard.press('Escape');
      assert.equal(await layout.evaluate(()=>document.activeElement?.dataset.recordMore),tab==='notes'?'note':'reminder');
      await layout.evaluate(()=>document.body.dataset.npUx='normal');
      assert.equal(await trigger.isVisible(),false);
      assert.equal(await original.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).display!=='none')),true);
      await layout.evaluate(()=>document.body.dataset.npUx='compact');
      await layout.setViewportSize({width:1280,height:800});
      assert.equal(await trigger.isVisible(),false);
      await layout.setViewportSize({width:360,height:800});
      await layout.evaluate(()=>document.documentElement.classList.remove('np-record-menu-ready'));
      assert.equal(await trigger.isVisible(),false);
      assert.equal(await original.evaluateAll(nodes=>nodes.every(n=>getComputedStyle(n).display!=='none')),true);
      await layout.evaluate(()=>document.documentElement.classList.add('np-record-menu-ready'));
    }
    assert.deepEqual(await layout.evaluate(()=>window.recordMenuCalls),[
      ...Array.from({length:3},()=>['copy','Длинная заметка с важной информацией']),
      ...Array.from({length:3},()=>['copy','Разовое напоминание'])
    ]);
    await layout.locator('#rem-42 .record-more-button').click();
    await layout.getByRole('button',{name:'🗑 Удалить напоминание'}).click();
    assert.deepEqual(await layout.evaluate(()=>window.realDeleteConfirms),['Удалить напоминание #42?']);
    await layout.locator('#rem-43 .record-more-button').click();
    assert.equal(await layout.getByRole('button',{name:'📅 Пауза до даты',exact:true}).isVisible().catch(()=>false),false);
    assert.ok(await layout.getByRole('button',{name:'⭐ Убрать из шаблонов'}).isVisible());
    await layout.keyboard.press('Escape');
    // Do not execute a menu entry after the account changes or the source
    // card has been replaced during live refresh.
    await layout.locator('#rem-42 .record-more-button').click();
    await layout.evaluate(()=>window.Telegram.WebApp.initDataUnsafe.user.id=999);
    await layout.getByRole('button',{name:'🗑 Удалить напоминание'}).click();
    assert.equal(await layout.locator('#records-sheet').count(),0);
    assert.equal(await layout.evaluate(()=>window.recordMenuCalls.length),6);
    await layout.evaluate(()=>{window.Telegram.WebApp.initDataUnsafe.user.id=123;window.openRecordTestTab('notes');});
    await layout.locator('#note-41 .record-more-button').click();
    if(process.env.NPCORE_UNIFIED_SCREENSHOT)await layout.screenshot({path:process.env.NPCORE_UNIFIED_SCREENSHOT});
    await layout.evaluate(()=>{const card=document.getElementById('note-41');card.replaceWith(card.cloneNode(true));});
    await layout.getByRole('button',{name:'🗑 Удалить заметку'}).click();
    assert.equal(await layout.evaluate(()=>window.recordMenuCalls.length),6);
    await layout.evaluate(()=>{document.getElementById('notes-list').style.display='none';document.getElementById('reminders-list').style.display='none';window.currentTab='todos';});
    // Long note/task previews must stop between complete lines, even
    // with an enlarged serif system font and mixed Markdown inline runs.
    const clampStart=source.indexOf('function _collapsibleText(');
    const clampEnd=source.indexOf('// Чекбоксы-подзадачи:',clampStart);
    assert.ok(clampStart>=0&&clampEnd>clampStart);
    await layout.evaluate(code=>{
      window.eval(code);
      const noteHost=document.getElementById('notes-list'),taskHost=document.getElementById('todos-list');
      const text=['<b>Первая строка</b>','Вторая строка','<i>Третья строка</i>','Четвёртая 🔧','<code>Пятая строка</code>','Шестая строка','Седьмая строка','Восьмая строка'].map((line,i)=>'<span data-clamp-line="'+i+'">'+line+'</span>').join('\n');
      for(const [host,id] of [[noteHost,'clamp-note'],[taskHost,'clamp-task']]){
        host.innerHTML='<div class="card" id="'+id+'">'+window._collapsibleText(text,400)+'</div>';
        host.style.display='none';
      }
      window.showClampDemo=kind=>{noteHost.style.display=kind==='note'?'':'none';taskHost.style.display=kind==='task'?'':'none';};
    },source.slice(clampStart,clampEnd));
    for(const kind of ['note','task']){
      await layout.evaluate(kind=>window.showClampDemo(kind),kind);
      const card=layout.locator('#clamp-'+kind),textBlock=card.locator('.record-text');
      for(const width of [320,360,400,768]){
        await layout.setViewportSize({width,height:800});
        for(const [family,size] of [['Arial',15],['Georgia, serif',21],['Georgia, serif',26]]){
          await textBlock.evaluate((n,[family,size])=>{n.style.setProperty('font-family',family,'important');n.style.setProperty('font-size',size+'px','important');},[family,size]);
          const measure=()=>textBlock.evaluate(n=>{
            const b=n.getBoundingClientRect(),lineHeight=parseFloat(getComputedStyle(n).lineHeight);
            const rects=[...n.querySelectorAll('[data-clamp-line]')].map(e=>{const r=document.createRange();r.selectNodeContents(e);return Array.from(r.getClientRects()).filter(x=>x.width>0&&x.height>0).map(x=>({top:x.top,bottom:x.bottom}));});
            return {height:b.height,lineHeight,fullyVisible:rects.map(rs=>rs.length>0&&rs.every(r=>r.top>=b.top-1&&r.bottom<=b.bottom+1)),partial:rects.flat().some(r=>r.top<b.bottom-1&&r.bottom>b.bottom+1)};
          });
          let actual=await measure();
          assert.equal(actual.partial,false,kind+' partial line '+width+' '+family+' '+size+' '+JSON.stringify(actual));
          assert.ok(Math.abs(actual.height-5*actual.lineHeight)<2,JSON.stringify(actual));
          assert.deepEqual(actual.fullyVisible.slice(0,5),[true,true,true,true,true]);
          await card.getByText('▾ Показать полностью',{exact:true}).click();
          actual=await measure();
          assert.ok(actual.fullyVisible.every(Boolean),'expanded text remains complete');
          await card.getByText('▴ Свернуть',{exact:true}).click();
          actual=await measure();assert.equal(actual.partial,false);assert.ok(Math.abs(actual.height-5*actual.lineHeight)<2);
        }
      }
      await layout.setViewportSize({width:360,height:800});
      await textBlock.evaluate(n=>{n.style.display='block';n.style.webkitLineClamp='unset';n.style.maxHeight='7.5em';});
      assert.ok(await textBlock.evaluate(n=>Math.abs(n.getBoundingClientRect().height-5*parseFloat(getComputedStyle(n).lineHeight))<2),'legacy fallback uses complete lines');
      await textBlock.evaluate(n=>{n.style.display='';n.style.webkitLineClamp='';n.style.maxHeight='';});
      if(kind==='note'&&process.env.NPCORE_CLAMP_SCREENSHOT)await card.screenshot({path:process.env.NPCORE_CLAMP_SCREENSHOT});
    }
    await layout.evaluate(()=>{document.getElementById('notes-list').style.display='none';document.getElementById('todos-list').style.display='none';window.currentTab='todos';});
    // On narrow screens the old negative-bottom selection offset could
    // expose a wrapped action button even when selection was inactive.
    await layout.evaluate(()=>{
      document.getElementById('sel-actions').innerHTML='<button>Готово</button><button>Изменить…</button><button>Удалить выбранное</button>';
      document.getElementById('undo-text').textContent='Очень длинное сообщение об отмене повторяется '.repeat(5);
      for(const id of ['sel-bar','undo-bar'])document.getElementById(id).classList.remove('show');
    });
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      for(const id of ['sel-bar','undo-bar']){
        const bar=layout.locator('#'+id);
        assert.equal(await bar.isVisible(),false);
        await bar.evaluate(n=>n.classList.add('show'));assert.equal(await bar.isVisible(),true);
        await bar.evaluate(n=>n.classList.remove('show'));assert.equal(await bar.isVisible(),false);
      }
    }
    // Real Today markup: quick filters retain overdue and all other widgets.
    const todayIdentityStart=source.indexOf('function _todayIdentity()');
    const todayIdentityEnd=source.indexOf('async function loadToday()',todayIdentityStart);
    const todayRenderStart=source.indexOf('function _renderToday(d)');
    const todayRenderEnd=source.indexOf('function _todayHuman(iso)',todayRenderStart);
    assert.ok(todayIdentityStart>=0&&todayIdentityEnd>todayIdentityStart&&todayRenderStart>=0&&todayRenderEnd>todayRenderStart);
    await layout.evaluate(code=>{
      document.getElementById('todos-list').style.display='none';
      document.getElementById('today-list').style.display='';
      document.body.dataset.npView='today';window.currentTab='today';
      window.NPRecords={sortTasks:items=>items.slice(),taskMeta:()=>''};
      window._todayFxData=null;window._ratesLine=()=>'';window._todayHuman=x=>x;
      window._todayCardBody=(x)=>'<div class="text">'+x+'</div>';
      window.Date.now=()=>Date.parse('2026-12-25T18:00:00Z');
      window.eval(code);
      const ts=x=>Date.parse(x)/1000;
      const host=document.getElementById('today-list');
      host.innerHTML=_renderToday({date:'2026-12-25',todos:[
        {id:51,text:'Оплатить счёт',deadline_at:ts('2026-12-25T17:00:00Z')},
        {id:52,text:'Позвонить вечером',deadline_at:ts('2026-12-25T20:00:00Z')},
        {id:53,text:'Подготовить отчёт',priority:'high',deadline_at:ts('2026-12-26T14:00:00Z')},
        {id:54,text:'Купить новый блокнот'}
      ]});
      NPTodayTasks.apply(host,_todayIdentity());
    },source.slice(todayIdentityStart,todayIdentityEnd)+source.slice(todayRenderStart,todayRenderEnd));
    const filters=layout.locator('.today-task-filter');
    const taskCards=layout.locator('[data-workspace-block="todos"]>.today-card');
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      assert.ok(await filters.evaluate(n=>{
        const bounds=n.getBoundingClientRect();
        return Array.from(n.querySelectorAll('button')).every(b=>{const r=b.getBoundingClientRect();return r.height>=44&&r.left>=bounds.left&&r.right<=bounds.right;})&&document.documentElement.scrollWidth<=innerWidth+1;
      }));
      for(const [mode,count] of [['today',1],['high',1],['none',1],['all',3]]){
        await filters.locator('[data-today-task-filter="'+mode+'"]').click();
        assert.equal(await taskCards.evaluateAll(nodes=>nodes.filter(n=>getComputedStyle(n).display!=='none').length),count);
        assert.equal(await layout.getByText('Оплатить счёт',{exact:true}).isVisible(),true);
      }
    }
    await layout.setViewportSize({width:400,height:850});
    await filters.locator('[data-today-task-filter="today"]').click();
    if(process.env.NPCORE_TODAY_FILTER_SCREENSHOT){
      await layout.evaluate(()=>{document.activeElement?.blur();for(const id of ['qadd-fab','fab','scroll-top']){const el=document.getElementById(id);if(el)el.style.setProperty('display','none','important');}});
      await layout.locator('#today-list').screenshot({path:process.env.NPCORE_TODAY_FILTER_SCREENSHOT});
    }
    await layout.evaluate(()=>document.getElementById('today-list').style.display='none');
    // Weekly overview uses the real day plans module and its actual styles,
    // with an isolated account and synthetic task data (no live requests).
    const productivity=fs.readFileSync('miniapp_productivity.js','utf8');
    const dayMarker=productivity.lastIndexOf("  const zone = 'Europe/Moscow';");
    assert.ok(dayMarker>0);
    await layout.evaluate(code=>{
      document.getElementById('todos-list').style.display='none';
      document.getElementById('dayplans-list').style.display='';
      document.body.dataset.npView='dayplans';window.currentTab='dayplans';
      const fixed=Date.parse('2026-12-25T18:00:00Z'),NativeDate=window.Date;
      window.Date=class extends NativeDate{constructor(...a){super(...(a.length?a:[fixed]));}static now(){return fixed;}};
      window.planRequests=[];
      window.fetch=async(url,opt={})=>{window.planRequests.push([url,opt.method||'GET']);return {ok:true,json:async()=>[
        {id:20,plan_day:'2026-12-24',text:'Забрать заказ',done:false,plan_time:'16:00',deadline_at:Date.parse('2026-12-24T11:00:00+03:00')/1000},
        {id:21,plan_day:'2026-12-28',text:'Подвести итоги месяца',done:true},
        {id:22,plan_day:'2026-12-30',text:'Подготовить документы',done:false,plan_time:'11:00'},
        {id:23,plan_day:'2026-12-30',text:'Обновить список покупок',done:false,plan_time:'18:00'},
        {id:24,plan_day:'2027-01-02',text:'Запланировать прогулку',done:false},
        {id:25,list:'Планы на день',text:'02. 01.2027 - Культурное событие',done:false}
      ]};};
      window.eval(code);
    },productivity.slice(productivity.lastIndexOf('(function () {',dayMarker)));
    const dayView=layout.getByLabel('Дата просмотра');
    await dayView.fill('2026-12-30');
    const overview=layout.locator('.np-dayplans-week');
    await overview.getByText('За неделю: выполнено 1 из 4 · осталось 3',{exact:true}).waitFor();
    assert.equal(await overview.locator('[aria-pressed=true]').getAttribute('data-plan-week-day'),'2026-12-30');
    const weekPlanned=overview.locator('[data-plan-status=open]');
    assert.equal(await weekPlanned.count(),2);
    assert.equal(await overview.locator('[data-plan-status=done]').count(),1);
    assert.equal(await overview.locator('[data-plan-status=empty]').count(),4);
    const weekMetrics=await weekPlanned.evaluateAll(cells=>cells.map(b=>{
      const badge=b.querySelector('.np-dayplans-week-count'),s=getComputedStyle(badge),rect=badge.getBoundingClientRect();
      return {bg:s.backgroundColor,color:s.color,weight:Number(s.fontWeight),height:rect.height,shadow:getComputedStyle(b).boxShadow};
    }));
    assert.ok(weekMetrics.every(m=>m.bg==='rgb(255, 207, 100)'&&m.color==='rgb(52, 33, 0)'&&m.weight>=700&&m.height>=20&&m.shadow.includes('rgb(230, 173, 59)')),JSON.stringify(weekMetrics));
    assert.ok(await overview.locator('[data-plan-status=done]').evaluate(b=>getComputedStyle(b.querySelector('.np-dayplans-week-count')).backgroundColor==='rgb(184, 236, 198)'));
    assert.equal(await overview.locator('[data-plan-week-day="2027-01-02"]').getAttribute('aria-pressed'),'false');
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      assert.ok(await overview.evaluate(n=>{
        const cells=[...n.querySelectorAll('[data-plan-week-day]')].map(b=>b.getBoundingClientRect());
        const outer=n.getBoundingClientRect();
        const digits=[...n.querySelectorAll('[data-plan-week-day] strong')];
        const badges=[...n.querySelectorAll('[data-plan-week-day] .np-dayplans-week-count')];
        const badgeFit=badges.every(b=>{const r=b.getBoundingClientRect(),p=b.parentElement.getBoundingClientRect();return r.width>=20&&r.height>=20&&r.left>=p.left&&r.right<=p.right;});
        return badgeFit&&digits.every(d=>{const range=document.createRange();range.selectNodeContents(d);return range.getClientRects().length===1&&range.getBoundingClientRect().width<=d.parentElement.clientWidth;})&&cells.length===7&&cells.every(c=>c.height>=44&&c.left>=outer.left&&c.right<=outer.right)&&
          n.scrollWidth<=n.clientWidth+1&&document.documentElement.scrollWidth<=innerWidth+1;
      }),'Week overview geometry '+width);
    }
    await layout.setViewportSize({width:400,height:850});
    if(process.env.NPCORE_WEEK_BADGE_SCREENSHOT){
      await layout.evaluate(()=>{document.activeElement?.blur();for(const id of ['qadd-fab','fab','scroll-top']){const el=document.getElementById(id);if(el)el.style.setProperty('display','none','important');}});
      await overview.screenshot({path:process.env.NPCORE_WEEK_BADGE_SCREENSHOT});
    }
    await overview.locator('[data-plan-week-day="2027-01-02"]').click();
    assert.equal(await dayView.inputValue(),'2027-01-02');
    await layout.getByText('Запланировать прогулку',{exact:true}).waitFor();
    const planCard=layout.locator('.np-dayplans-card').filter({hasText:'Запланировать прогулку'});
    const deletePlan=planCard.getByRole('button',{name:'Удалить план',exact:true});
    for(const mode of ['normal','compact']){
      await layout.evaluate(mode=>document.body.dataset.npUx=mode,mode);
      for(const width of [320,360,400,768]){
        await layout.setViewportSize({width,height:800});
        assert.equal(await planCard.locator('.record-more-button').count(),0);
        assert.ok(await deletePlan.isVisible());
        assert.ok(await planCard.getByRole('button',{name:'Подготовка к плану'}).isVisible());
        assert.ok(await planCard.evaluate(n=>n.scrollWidth<=n.clientWidth+1&&[...n.querySelectorAll('button')].every(b=>b.getBoundingClientRect().height>=44&&b.getBoundingClientRect().width>=44)));
      }
    }
    const beforeDelete=await layout.evaluate(()=>window.planRequests.filter(x=>x[1]==='DELETE').length);
    await layout.evaluate(()=>{window.planConfirms=[];window.confirm=text=>{window.planConfirms.push(text);return false;};});
    await deletePlan.click();
    assert.deepEqual(await layout.evaluate(()=>window.planConfirms),['Удалить этот план и связанное напоминание?']);
    assert.equal(await layout.evaluate(()=>window.planRequests.filter(x=>x[1]==='DELETE').length),beforeDelete);
    assert.ok(await planCard.isVisible());
    await layout.locator('#np-dayplans-form').waitFor({state:'hidden'});

    await layout.locator('#np-dayplans-open').click();
    await layout.locator('#np-dayplans-title').fill('Новый черновик');
    await overview.locator('[data-plan-week-day="2026-12-30"]').click();
    assert.equal(await layout.locator('#np-dayplans-title').inputValue(),'Новый черновик');
    assert.equal(await layout.locator('#np-dayplans-date').inputValue(),'2027-01-02');
    await layout.locator('#np-dayplans-title').fill('');
    await layout.locator('#np-dayplans-date').fill('2026-12-30');
    await layout.locator('#np-dayplans-form').getByRole('button',{name:'Отмена',exact:true}).click();
    const carry=layout.locator('.np-dayplans-carryover:not(.np-dayplans-undated)');
    await carry.locator('summary').click();
    const transfer=carry.getByRole('button',{name:'Перенести на сегодня: Забрать заказ'});
    await transfer.waitFor();
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      assert.ok(await transfer.evaluate(b=>{const r=b.getBoundingClientRect();return r.height>=44&&r.left>=0&&r.right<=innerWidth;}));
    }
    await layout.setViewportSize({width:400,height:850});
    await layout.evaluate(()=>{document.activeElement?.blur();for(const id of ['qadd-fab','fab','scroll-top']){const el=document.getElementById(id);if(el)el.style.setProperty('display','none','important');}});
    if(process.env.NPCORE_CARRYOVER_SCREENSHOT)await layout.locator('#dayplans-list').screenshot({path:process.env.NPCORE_CARRYOVER_SCREENSHOT});
    await transfer.click();
    assert.equal(await layout.locator('#np-dayplans-date').inputValue(),'2026-12-25');
    assert.equal(await layout.locator('#np-dayplans-reminder-date').inputValue(),'2026-12-24');
    assert.equal(await layout.locator('.np-dayplans-reminder-hint').isVisible(),true);
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      assert.ok(await layout.locator('.np-dayplans-date-presets').evaluate(n=>{const bounds=n.getBoundingClientRect();return Array.from(n.querySelectorAll('button')).every(b=>{const r=b.getBoundingClientRect();return r.height>=44&&r.left>=bounds.left&&r.right<=bounds.right;})}));
    }
    await layout.setViewportSize({width:400,height:850});
    await layout.locator('.np-dayplans-date-presets').getByRole('button',{name:'Завтра',exact:true}).click();
    assert.equal(await layout.locator('#np-dayplans-date').inputValue(),'2026-12-26');
    assert.equal(await layout.locator('#np-dayplans-reminder-date').inputValue(),'2026-12-24');
    assert.equal(await layout.evaluate(()=>window.planRequests.every(x=>x[1]==='GET')),true);
    if(process.env.NPCORE_TRANSFER_SCREENSHOT){
      await layout.evaluate(()=>document.activeElement?.blur());
      await layout.locator('#np-dayplans-form').screenshot({path:process.env.NPCORE_TRANSFER_SCREENSHOT});
    }
    await layout.locator('#np-dayplans-form').getByRole('button',{name:'Отмена',exact:true}).click();
    if(process.env.NPCORE_WEEK_SCREENSHOT){
      await layout.evaluate(()=>{document.activeElement?.blur();for(const id of ['sel-bar','qadd-fab','fab','scroll-top','undo-bar']){const el=document.getElementById(id);if(el)el.style.setProperty('display','none','important');}});
      await layout.locator('#dayplans-list').screenshot({path:process.env.NPCORE_WEEK_SCREENSHOT});
    }
    // Upcoming plans render in Today independently of reminder settings.
    const planOpenStart=source.indexOf('window.openTodayPlanDay = async function');
    const planOpenEnd=source.indexOf('window.todayEditTodo = async function',planOpenStart);
    assert.ok(planOpenStart>=0&&planOpenEnd>planOpenStart);
    await layout.evaluate(code=>{
      window.currentTab='today';document.body.dataset.npView='today';
      document.getElementById('dayplans-list').style.display='none';
      const host=document.getElementById('today-list');host.style.display='';
      window.showTab=tab=>{
        window.currentTab=tab;document.body.dataset.npView=tab;
        host.style.display=tab==='today'?'':'none';
        document.getElementById('dayplans-list').style.display=tab==='dayplans'?'':'none';
        if(tab==='dayplans')window.loadDayPlans();
      };
      window.toast=()=>{};
      window.eval(code);
      host.innerHTML=_renderToday({date:'2026-12-25',upcoming_plans:[
        {id:101,text:'Встреча сегодня',plan_day:'2026-12-25',plan_time:'21:00'},
        {id:102,text:'Посмотреть билеты',plan_day:'2026-12-26'},
        {id:22,text:'Подготовить документы',plan_day:'2026-12-30',plan_time:'11:00'},
        {id:103,text:'Новогодний план',plan_day:'2027-01-01'}
      ]});
    },source.slice(planOpenStart,planOpenEnd));
    const agenda=layout.locator('[data-workspace-block="upcoming_plans"]');
    assert.equal(await agenda.locator('.today-plan-row').count(),4);
    await agenda.getByText('Завтра · 26.12.2026 · без времени',{exact:true}).waitFor();
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      assert.ok(await agenda.evaluate(n=>{
        const bounds=n.getBoundingClientRect();
        return Array.from(n.querySelectorAll('.today-plan-row')).every(row=>{const r=row.getBoundingClientRect();return r.height>=44&&r.left>=bounds.left&&r.right<=bounds.right;})&&document.documentElement.scrollWidth<=innerWidth+1;
      }));
    }
    await layout.setViewportSize({width:400,height:850});
    if(process.env.NPCORE_AGENDA_SCREENSHOT)await layout.locator('#today-list').screenshot({path:process.env.NPCORE_AGENDA_SCREENSHOT});
    await agenda.locator('[data-today-plan-id="22"]').click();
    await layout.locator('#dayplans-list').waitFor();
    assert.equal(await dayView.inputValue(),'2026-12-30');
    await layout.locator('#dayplans-list').getByText('Подготовить документы',{exact:true}).waitFor();
    assert.equal(await layout.evaluate(()=>window.planRequests.every(x=>x[1]==='GET')),true);
    // Existing tasks in the named list without a structured date are repairable.
    const undated=layout.locator('.np-dayplans-undated');
    await undated.locator('summary').click();
    await undated.getByRole('button',{name:'Указать дату плана: 02. 01.2027 - Культурное событие'}).click();
    assert.equal(await layout.locator('#np-dayplans-date').inputValue(),'2027-01-02');
    assert.equal(await layout.locator('#np-dayplans-title').inputValue(),'Культурное событие');
    assert.equal(await layout.evaluate(()=>window.planRequests.every(x=>x[1]==='GET')),true);
    if(process.env.NPCORE_PLAN_REPAIR_SCREENSHOT)await layout.locator('#np-dayplans-form').screenshot({path:process.env.NPCORE_PLAN_REPAIR_SCREENSHOT});
    await layout.locator('#np-dayplans-form').getByRole('button',{name:'Отмена',exact:true}).click();
    // In Today, planned and legacy records get the actual plan editor, not the deadline editor.
    await layout.evaluate(code=>{
      window.showTab('today');window._todayText=x=>window.escHtml(x);window.eval(code);
      document.getElementById('today-list').innerHTML=_renderToday({date:'2026-12-25',todos:[
        {id:25,text:'02. 01.2027 - Культурное событие',list:'Планы на день'},
        {id:22,text:'Подготовить документы',list:'Планы на день',plan_day:'2026-12-30',plan_time:'11:00'}
      ]});
      NPTodayTasks.apply(document.getElementById('today-list'),_todayIdentity());
      NPTodayTasks.choose(document.querySelector('[data-today-task-filter="all"]'));
    },source.slice(source.indexOf('function _todayCardBody('),source.indexOf('function _renderToday(d)')));
    const planned=layout.locator('[data-workspace-block="todos"]>.today-card');
    assert.equal(await planned.count(),2);
    await planned.getByText('🗓 Указать дату плана',{exact:true}).waitFor();
    await planned.getByText('🗓 План: 30.12.2026 · 11:00 МСК',{exact:true}).waitFor();
    for(const width of [320,360,400]){
      await layout.setViewportSize({width,height:800});
      assert.ok(await planned.evaluateAll(cards=>cards.every(c=>{const box=c.getBoundingClientRect(),main=c.firstElementChild.getBoundingClientRect();return main.width>=box.width-40&&c.scrollWidth<=c.clientWidth+1;})));
    }
    await layout.setViewportSize({width:400,height:850});
    if(process.env.NPCORE_PLAN_CARDS_SCREENSHOT)await layout.locator('#today-list').screenshot({path:process.env.NPCORE_PLAN_CARDS_SCREENSHOT});
    // An explicit conversion uses the structured date rather than a list name.
    const convStart=source.indexOf('const _CONV_LABELS =');
    const convEnd=source.indexOf('function doConvert(fromType, id, toType)',convStart);
    assert.ok(convStart>=0&&convEnd>convStart);
    await layout.evaluate(code=>{
      window._reloadType=()=>{};
      const readPlans=window.fetch;
      window.fetch=async(url,opt={})=>{
        if(url==='/api/records/note/91')return {ok:true,json:async()=>({ok:true,record:{id:91,type:'note',text:'05.01.2027 - Посетить выставку'}})};
        if(url==='/api/convert'){window.planConversion=JSON.parse(opt.body);return {ok:true,json:async()=>({ok:true,id:99})};}
        return readPlans(url,opt);
      };
      window.eval(code);window.convertRecord('note',91);
    },source.slice(convStart,convEnd));
    await layout.getByRole('button',{name:'🗓️ В план на день'}).click();
    const conversion=layout.locator('.np-plan-convert-form');
    await conversion.waitFor();
    assert.equal(await conversion.locator('input[type=date]').inputValue(),'2027-01-05');
    assert.equal(await conversion.locator('textarea').inputValue(),'Посетить выставку');
    assert.equal(await layout.evaluate(()=>!!window.planConversion),false);
    await conversion.getByRole('button',{name:'Перенести в план'}).click();
    await layout.waitForFunction(()=>!!window.planConversion);
    assert.deepEqual(await layout.evaluate(()=>window.planConversion),{from_type:'note',id:91,to_type:'todo',plan_day:'2027-01-05',plan_time:null,plan_text:'Посетить выставку',expected_text:'05.01.2027 - Посетить выставку'});
    await layout.waitForFunction(()=>!document.getElementById('conv-modal'));
    // Exercise the real destructive handler only against our isolated fixture.
    await layout.evaluate(()=>{
      const previousFetch=window.fetch;
      let removed=false;
      window.fetch=async(url,opt={})=>{
        if(opt.method==='DELETE'){
          window.planRequests.push([url,opt.method]);
          if(url!=='/api/todo/24')throw Error('wrong plan');
          removed=true;return {ok:true,json:async()=>({ok:true})};
        }
        const res=await previousFetch(url,opt);
        if(removed&&url==='/api/todos')return {ok:true,json:async()=>(await res.json()).filter(x=>x.id!==24)};
        return res;
      };
      window.showTab('dayplans');
    });
    await dayView.fill('2027-01-02');
    await deletePlan.waitFor();
    await layout.evaluate(()=>{window.confirm=text=>{window.planConfirms.push(text);return true;};});
    await deletePlan.click();
    await planCard.waitFor({state:'detached'});
    assert.deepEqual(await layout.evaluate(()=>window.planRequests.filter(x=>x[1]==='DELETE')),[['/api/todo/24','DELETE']]);
    await layout.evaluate(code=>{
      document.getElementById('dayplans-list').style.display='none';
      document.getElementById('today-list').style.display='none';
      document.getElementById('inbox-list').style.display='';
      document.body.dataset.npView='inbox';
      window.inboxDemo=[{id:7,text:'Идея: спланировать поездку на выходные',inbox_tags:['входящие'],_revision:'a'.repeat(64),attachment_count:0},{id:8,text:'Посмотреть варианты подарка',inbox_tags:['входящие'],_revision:'b'.repeat(64),attachment_count:1}];
      window.inboxWrites=[];
      window.NPWorkspace={canQueue:()=>true,operations:async()=>[],readJson:async()=>({ok:true,items:window.inboxDemo}),clearContext:()=>{}};
      window.fetch=async(url,opt={})=>{
        if(opt.method==='POST')window.inboxWrites.push(JSON.parse(opt.body));
        if(url==='/api/notes')window.inboxDemo.unshift({id:9,text:JSON.parse(opt.body).text,inbox_tags:['входящие'],_revision:'c'.repeat(64)});
        return {ok:true,json:async()=>({ok:true,items:window.inboxDemo})};
      };
      window.eval(code);
    },productivity.slice(productivity.lastIndexOf('/* NPCore Inbox:')));
    const inbox=layout.locator('#inbox-list');
    await inbox.getByText('Неразобранных записей: 2',{exact:true}).waitFor();
    for(const width of [320,360,400,768]){
      await layout.setViewportSize({width,height:800});
      assert.ok(await inbox.evaluate(n=>n.scrollWidth<=n.clientWidth+1&&[...n.querySelectorAll('button')].every(b=>b.getBoundingClientRect().height>=44&&b.scrollWidth<=b.clientWidth+1)));
    }
    await layout.setViewportSize({width:400,height:850});
    await inbox.getByRole('textbox').fill('Новая идея');
    assert.equal(await layout.evaluate(()=>window.inboxWrites.length),0);
    await inbox.getByRole('button',{name:'Сохранить во входящие'}).click();
    await inbox.getByText('Неразобранных записей: 3',{exact:true}).waitFor();
    assert.deepEqual(await layout.evaluate(()=>window.inboxWrites),[{text:'Новая идея',tags:['входящие']}]);
    if(process.env.NPCORE_INBOX_SCREENSHOT)await inbox.screenshot({path:process.env.NPCORE_INBOX_SCREENSHOT});
    assert.deepEqual(layoutErrors,[]);
    await layout.close();
    console.log('UX_BROWSER_PASS');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
