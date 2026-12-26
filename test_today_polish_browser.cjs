const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');

(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
   const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   const source=fs.readFileSync('miniapp.html','utf8');
   const ws=fs.readFileSync('miniapp_workspace.js','utf8');
   const slice=(s,a,b)=>s.slice(s.indexOf(a),s.indexOf(b,s.indexOf(a)+a.length));
   await page.route('**/*',route=>route.abort());
   await page.setContent(source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,''),{waitUntil:'domcontentloaded'});
   await page.evaluate(({code,workspace,workspaceStyle})=>{
     document.documentElement.classList.remove('np-first-frame-pending');
     window.Telegram={WebApp:{initDataUnsafe:{user:{id:123}}}};
     window.currentTab='today';
     document.body.dataset.npView='today';
     const list=document.getElementById('today-list');
     const host=document.createElement('section');host.id='workspace-today';
     list.parentNode.insertBefore(host,list);host.append(list);
     const style=document.createElement('style');style.textContent=workspaceStyle;document.head.append(style);
     host.hidden=false;
     list.style.display='';list.innerHTML='';
     // Same rendering and preference functions as the live Today entry point, with entirely synthetic records.
     window.escHtml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
     window._todayFxData=null;window._ratesLine=()=>'';window._noteAttachPreview=()=>'';
     window._todayText=x=>escHtml(x);
     window.NPRecords={sortTasks:x=>x.slice(),taskMeta:x=>'<span>Срок: сегодня</span>'};
     window._todayHuman=x=>x;window.Date.now=()=>Date.parse('2026-12-25T18:00:00Z');
     window.$=id=>document.getElementById(id);
     window.BLOCKS=['reminders','overdue','upcoming_plans','todos','weather'];
     window.prefs={today:{hidden:['weather'],order:['reminders','overdue','upcoming_plans','todos','weather'],compact:false}};
     window.opened=[];window.openTodayPlanDay=x=>opened.push(x);window.openTodayPlanEditor=x=>opened.push('edit:'+x);window.todayDoneTodo=x=>opened.push('done:'+x);
     window.eval(code+'\n'+workspace);
     const todos=[
       {id:1,text:'Встреча в театре',plan_day:'2026-12-26',plan_time:'10:00',deadline_at:Date.now()/1000+3600},
       {id:2,text:'Встреча в театре',priority:'high'},
       {id:3,text:'Просроченная задача с планом',plan_day:'2026-12-25',deadline_at:Date.now()/1000-1},
       {id:4,text:'Длинный заголовок задачи, который не должен создавать горизонтальную прокрутку',priority:'high'}
     ];
     const upcoming_plans=[
       {id:1,text:'Встреча в театре',plan_day:'2026-12-26',plan_time:'10:00'},
       {id:3,text:'Просроченная задача с планом',plan_day:'2026-12-25'}];
     const reminders=[{id:1,text:'Уточнить время встречи',datetime_local:'2026-12-25 20:30'}];
     list.innerHTML=_renderToday({date:'2026-12-25',todos,upcoming_plans,reminders});
     window.applyToday();window.updateHidden=ids=>{prefs.today.hidden=['weather',...ids];applyToday()};
   },{code:slice(source,'function _todayIdentity()','async function loadToday()')+slice(source,'function _todayCardBody(','function _todayHuman('),workspace:slice(ws,'function _workspaceHideRedundantSeparators(host)','  W.applyToday = applyToday;'),workspaceStyle:ws.match(/style.textContent = '([^']*#workspace-today[^']*)'/)[1]});
   const list=page.locator('#today-list');
   const agenda=list.locator('[data-workspace-block="upcoming_plans"]');
   const todo=list.locator('[data-workspace-block="todos"]');
   const overdue=list.locator('[data-workspace-block="overdue"]');
   assert.equal(await agenda.locator('.today-card:visible').count(),1);
   assert.equal(await todo.locator('.today-card:visible').count(),2);
   assert.equal(await overdue.locator('.today-card:visible').count(),1);
   assert.equal(await list.locator('[data-workspace-block="reminders"] .today-card:visible').count(),1);
   // The independent task with the same title stays visible; the exact projection is not repeated.
   assert.equal(await list.locator('.today-card:visible').filter({hasText:'Встреча в театре'}).count(),2);
   const main=agenda.locator('.today-plan-open:visible');
   await main.focus();await page.keyboard.press('Enter');await main.click();
   await agenda.getByRole('button',{name:'Изменить план'}).click();
   await agenda.getByRole('button',{name:'Сделано'}).click();
   assert.deepEqual(await page.evaluate(()=>opened),['2026-12-26','2026-12-26','edit:1','done:1']);
   await page.evaluate(()=>updateHidden(['upcoming_plans']));
   assert.equal(await todo.locator('.today-card:visible').count(),3);
   await page.evaluate(()=>updateHidden(['overdue']));
   assert.equal(await agenda.locator('.today-card:visible').count(),2);
   await page.evaluate(()=>updateHidden([]));
   assert.equal(await agenda.locator('.today-card:visible').count(),1);
   for(const width of [320,360,400,768]){
     await page.setViewportSize({width,height:800});
     const okay=await list.evaluate(root=>Array.from(root.querySelectorAll('.today-card')).filter(c=>c.getClientRects().length).every(card=>{
       const bounds=card.getBoundingClientRect();return bounds.width<=innerWidth+1&&bounds.right<=innerWidth+1&&bounds.left>=0&&card.scrollWidth<=card.clientWidth+1&&
       Array.from(card.querySelectorAll('.today-act')).every(b=>{const r=b.getBoundingClientRect();return innerWidth>600||r.height>=44&&r.width>=44;});
     }));
     assert.ok(okay,'visible card and tap targets at '+width);
   }
   await page.setViewportSize({width:360,height:800});
   if(process.env.NPCORE_TODAY_SCREENSHOT)await page.locator('#workspace-today').screenshot({path:process.env.NPCORE_TODAY_SCREENSHOT});
   assert.deepEqual(errors,[]);
   console.log('TODAY_POLISH_BROWSER_OK 320/360/400/768');
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exit(1)});
