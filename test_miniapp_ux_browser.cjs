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
    await page.route('https://npcore.test/**',async route=>{
      const url=new URL(route.request().url());
      if(url.pathname==='/api/miniapp/unified-search'){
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
      window.actions=[];
      window.showTab=tab=>{document.body.dataset.npView=tab;window.NPMiniappNext.onTab(tab);window.actions.push(tab);};
      for(const b of document.querySelectorAll('.tab'))b.onclick=()=>window.showTab(b.dataset.tab);
      window.NPMiniappOverview={listActions:()=>[{id:'todo',title:'Новая задача',category:'create'},{id:'note',title:'Новая заметка',category:'create'}],action:id=>window.actions.push('create:'+id)};
      window.revealLinkedColleague=id=>window.actions.push('colleague:'+id);
      window.shPersonalReminders=id=>window.actions.push('shared:'+id);
      window.toast=()=>{};
    });
    await page.addScriptTag({path:'miniapp_next.js'});
    await page.locator('#np-next-add-button').click();
    await page.getByRole('button',{name:'Новая задача'}).click();
    assert.ok(await page.evaluate(()=>actions.includes('create:todo')));
    await page.locator('#np-next-add-button').click();
    await page.getByRole('button',{name:'Напоминание по общему списку'}).click();
    await page.getByRole('button',{name:'Общий список',exact:true}).click();
    assert.ok(await page.evaluate(()=>actions.includes('shared:3')));
    await page.locator('#np-next-pins').getByRole('button',{name:'Настроить быстрые вкладки'}).click();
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
    console.log('UX_BROWSER_PASS');
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
