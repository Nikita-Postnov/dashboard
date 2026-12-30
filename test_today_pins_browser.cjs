const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8');
const workspace=fs.readFileSync('miniapp_workspace.js','utf8');
function slice(s,a,b){const x=s.indexOf(a),y=s.indexOf(b,x+a.length);assert.ok(x>=0&&y>x);return s.slice(x,y);}
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
  try{
    const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      if(route.request().url().includes('example.test/api/notes/1/attach/'))return route.fulfill({contentType:'image/png',body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==','base64')});
      return route.abort();
    });
    await page.setContent(source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,''),{waitUntil:'domcontentloaded'});
    await page.evaluate(({render,patch,actions,ws,style,markdown,preview})=>{
      document.documentElement.classList.remove('np-first-frame-pending');
      window.Telegram={WebApp:{initDataUnsafe:{user:{id:123}}}};
      window.currentTab='today';document.body.dataset.npView='today';
      const list=document.getElementById('today-list'),host=document.createElement('section');host.id='workspace-today';list.before(host);host.append(list);list.style.display='';
      const sheet=document.createElement('style');sheet.textContent=style;document.head.append(sheet);
      window.escHtml=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
      window._todayFxData=null;window._ratesLine=()=>'';window._todayHuman=x=>x;
      window.downloaded=[];window.galleries=[];
      window._attachUrl=(base,id,aid)=>'https://example.test'+base+'/'+id+'/attach/'+aid+'?tgauth=synthetic';
      window._registerAttachGallery=(base,id,atts)=>galleries.push([base,id,atts.map(a=>a.id)]);
      window.downloadAttach=(...args)=>downloaded.push(args);
      window._todayIdentity=()=>String(Telegram.WebApp.initDataUnsafe.user.id);
      window.$=id=>document.getElementById(id);
      window.BLOCKS=['reminders','todos','weather'];window.prefs={today:{hidden:['weather'],order:['todos','reminders','weather'],compact:false}};
      window.opened=[];window.sent=[];window.notices=[];
      window.NPRecords={sortTasks:x=>x.slice(),taskMeta:()=>'',goto:async(type,id)=>{opened.push([type,id]);}};
      window.toast=s=>notices.push(s);
      window.NPWorkspace={refreshReadCache:()=>{}};
      window._notesCache=[{id:1,pinned:true, text:'pin'}];
      window.payload={date:'2026-12-30',todos:[{id:8,text:'Обычная задача'}],reminders:[],pinned_notes:[
        {id:1,text:'**Первая заметка**\n*курсив* и `код` <script>alert(1)</script>',attachment_count:3,attachments:[{id:'one',name:'first.png',mime:'image/png'},{id:'two',name:"second'quote.png",mime:'application/octet-stream'},{id:'doc',name:'Длинное имя документа.pdf',mime:'application/pdf'}]},
        {id:2,text:'Очень длинная заметка '.repeat(40)},
        {id:'3',text:'невалидная'}, {id:1,text:'дубликат'}
      ]};
      window.eval(markdown+'\n'+preview+'\n'+render+'\n'+patch+'\n'+actions+'\n'+ws);
      window.loadToday=async()=>{_patchTodayDOM(list,_renderToday(payload));applyToday();};
      window.fetch=async(path,options)=>{
        const id=Number(path.split('/')[3]);const desired=JSON.parse(options.body).pinned;
        sent.push([id,desired]);
        if(!desired)payload.pinned_notes=payload.pinned_notes.filter(n=>n.id!==id);
        return {ok:true,json:async()=>({ok:true,id,pinned:desired,pin_order:1})};
      };
      loadToday();
    },{markdown:slice(source,'function _mdHtml(','function _mdPlain('),preview:slice(source,'function _noteAttachPreview(','// Оборачивает длинный текст'),render:slice(source,'function _todayText(','function _todayHuman('),patch:slice(source,'function _patchTodayCardChildren(','// НП: Начальный showTab'),actions:slice(source,'const _notePinPending = new Set();','async function delNote('),ws:slice(workspace,'function _workspaceHideRedundantSeparators(host)','  W.applyToday = applyToday;'),style:workspace.match(/style.textContent = '([^']*#workspace-today[^']*)'/)[1]});
    const pins=page.locator('[data-workspace-block="pinned_notes"]');
    assert.equal(await pins.locator('.today-card').count(),2);
    assert.equal(await pins.locator('script').count(),0);
    assert.ok(await pins.innerText().then(x=>x.includes('<script>')));
    assert.ok(await pins.innerText().then(x=>x.includes('Вложения: 3')));
    assert.equal(await pins.locator('b').first().textContent(),'Первая заметка');
    assert.equal(await pins.locator('i').first().textContent(),'курсив');
    assert.equal(await pins.locator('code').first().textContent(),'код');
    const thumbs=pins.locator('.note-att-thumb');
    assert.equal(await thumbs.count(),2);
    await thumbs.first().scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>document.querySelector('.note-att-thumb')?.naturalWidth===1);
    assert.equal(await thumbs.first().getAttribute('loading'),'lazy');
    assert.match(await thumbs.nth(1).getAttribute('src'),/api\/notes\/1\/attach\/two\?tgauth=synthetic$/);
    assert.equal(await pins.locator('.note-att-chip').count(),1);
    for(const width of [320,360,400,768]){
      await page.setViewportSize({width,height:800});
      assert.ok(await pins.evaluate(el=>{
        const task=document.querySelector('[data-workspace-block="todos"]');
        return el.getBoundingClientRect().top<task.getBoundingClientRect().top &&
          Array.from(el.querySelectorAll('.today-card')).every(card=>card.scrollWidth<=card.clientWidth+1&&card.getBoundingClientRect().right<=innerWidth+1&&card.querySelector('.today-pin-action').getBoundingClientRect().width>=44);
      }),'pins on top, no overflow '+width);
    }
    await page.setViewportSize({width:360,height:800});
    await thumbs.nth(1).click();
    assert.deepEqual(await page.evaluate(()=>downloaded),[['/api/notes',1,'two',"second'quote.png"]]);
    assert.deepEqual(await page.evaluate(()=>opened),[]);
    assert.ok(await page.evaluate(()=>galleries.some(g=>g[0]==='/api/notes'&&g[1]===1&&g[2].length===3)));
    await pins.locator('.today-pinned-open').first().click();
    assert.deepEqual(await page.evaluate(()=>opened),[['note',1]]);
    const retained=await pins.locator('.today-card').nth(1).elementHandle();
    await pins.getByRole('button',{name:'Открепить от Сегодня'}).first().click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-workspace-block="pinned_notes"] .today-card').length===1);
    assert.deepEqual(await page.evaluate(()=>sent),[[1,false]]);
    assert.equal(await retained.evaluate(x=>x.isConnected),true);
    assert.equal(await page.evaluate(()=>opened.length),1);
    await pins.getByRole('button',{name:'Открепить от Сегодня'}).click();
    await page.waitForFunction(()=>!document.querySelector('[data-workspace-block="pinned_notes"]'));
    assert.equal(await page.locator('[data-workspace-block="todos"] .today-card').count(),1);
    assert.deepEqual(errors,[]);
    console.log('TODAY_PINS_BROWSER_OK 320/360/400/768');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exit(1);});
