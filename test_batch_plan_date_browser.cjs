const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8'),productivity=fs.readFileSync('miniapp_productivity.js','utf8'),workspace=fs.readFileSync('miniapp_workspace.js','utf8');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
  await page.route('https://npcore.test/**',r=>r.fulfill({contentType:'text/html',body:r.request().url()==='https://npcore.test/'?fixture:'{}'}));await page.route(/^(?!https:\/\/npcore\.test)/,r=>r.abort());await page.goto('https://npcore.test/');
  await page.evaluate(()=>{
   document.documentElement.classList.remove('np-first-frame-pending');document.documentElement.classList.add('npcore-android-compact');
   document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='dayplans-list')el.style.display='none';});
   document.getElementById('dayplans-list').style.display='';document.body.dataset.npView='dayplans';window.currentTab='dayplans';
   window.Telegram={WebApp:{initDataUnsafe:{user:{id:123}}}};window.toast=t=>window.message=t;window.confirm=t=>{window.confirmed=t;return true;};
   const NativeDate=window.Date,fixed=Date.parse('2026-12-26T10:00:00+03:00');window.Date=class extends NativeDate{constructor(...a){super(...(a.length?a:[fixed]));}static now(){return fixed;}};
   window.planDemo=[{id:1,text:'Текущий план',list:'Работа',plan_day:'2026-12-26',plan_time:'14:30',deadline_at:Date.parse('2026-12-26T17:00:00+03:00')/1000,_revision:'r1',done:false},
    {id:2,text:'Прошлый план',plan_day:'2026-12-25',_revision:'r2',done:false},{id:3,text:'Без даты',list:'Планы на день',_revision:'r3',done:false}];
   window.writes=[];window.fetch=async(url,opt={})=>{
     if(url==='/api/todos')return{ok:true,json:async()=>structuredClone(planDemo)};
     if(url==='/api/records/bulk'&&opt.method==='POST') {const body=JSON.parse(opt.body);writes.push(body);for(const item of planDemo)if(body.ids.includes(item.id)){item.plan_day=body.value;item._revision+='new';}return{ok:true,json:async()=>({ok:true,count:body.ids.length})};}
     throw Error('Unexpected request: '+url);
   };
  });
  // Use the real workspace overlay CSS without starting unrelated network/cache work.
  const cssStart=workspace.indexOf("const style = document.createElement('style'); style.textContent = '#workspace-bar"),cssEnd=workspace.indexOf('document.head.appendChild(style);',cssStart)+'document.head.appendChild(style);'.length;assert.ok(cssStart>0&&cssEnd>cssStart);
  await page.evaluate(code=>window.eval(code),workspace.slice(cssStart,cssEnd));
  await page.addScriptTag({path:'miniapp_records.js'});
  const marker=productivity.lastIndexOf("  const zone = 'Europe/Moscow';");await page.evaluate(code=>window.eval(code),productivity.slice(productivity.lastIndexOf('(function () {',marker)));
  await page.getByText('Текущий план',{exact:true}).waitFor();await page.getByRole('button',{name:'Выбрать планы',exact:true}).click();
  await page.getByLabel('Выбрать план: Текущий план').check();
  await page.locator('.np-dayplans-carryover:not(.np-dayplans-undated) summary').click();await page.getByLabel('Выбрать план: Прошлый план').check();
  await page.locator('.np-dayplans-undated summary').click();await page.getByLabel('Выбрать план: Без даты').check();
  assert.match(await page.locator('.np-dayplans-batch-tools').textContent(),/Выбрано: 3/);
  await page.getByRole('button',{name:'Перенести выбранные',exact:true}).click();
  const sheet=page.locator('#records-sheet .workspace-sheet-box');await sheet.waitFor();
  assert.equal(await sheet.locator('#record-bulk-action').count(),0);
  assert.match(await sheet.textContent(),/Время каждого плана, список, сроки и все напоминания останутся прежними/);
  for(const width of [320,360,400,768]){
   await page.setViewportSize({width,height:800});
   assert.ok(await sheet.evaluate(el=>{const b=el.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1;}),'sheet overflow '+width);
   assert.ok(await sheet.locator('.record-bulk-dates').evaluate(el=>[...el.querySelectorAll('button')].every(b=>b.getBoundingClientRect().height>=44)));
  }
  await page.setViewportSize({width:360,height:800});await sheet.getByRole('button',{name:'Завтра',exact:true}).click();assert.equal(await sheet.getByLabel('Новая дата плана').inputValue(),'2026-12-27');
  if(process.env.NPCORE_BATCH_DATE_SCREENSHOT)await sheet.screenshot({path:process.env.NPCORE_BATCH_DATE_SCREENSHOT});
  await sheet.getByRole('button',{name:'Применить',exact:true}).click();await page.locator('#records-sheet').waitFor({state:'detached'});
  assert.deepEqual(await page.evaluate(()=>writes),[{type:'todo',ids:[1,2,3],expected:[{id:1,revision:'r1'},{id:2,revision:'r2'},{id:3,revision:'r3'}],action:'plan_day',value:'2026-12-27'}]);
  assert.match(await page.evaluate(()=>confirmed),/27\.12\.2026.*3 записей.*напоминания не изменятся/);
  assert.equal(await page.getByLabel('Дата просмотра').inputValue(),'2026-12-27');await page.getByText('Текущий план',{exact:true}).waitFor();assert.equal(await page.locator('.np-dayplans-card').count(),3);
  assert.equal(await page.evaluate(()=>planDemo[0].plan_time),'14:30');
  const selStart=source.indexOf('function _renderSelBar()'),selEnd=source.indexOf('// Делегирование:',selStart);assert.ok(selStart>0&&selEnd>selStart);
  await page.evaluate(code=>{document.getElementById('dayplans-list').style.display='none';document.getElementById('sel-bar').style.display='';document.body.dataset.npView='todos';window.currentTab='todos';window._selMode=true;window._selType='todo';window._selIds=new Set([1,2]);window._selRevisions=new Map([[1,planDemo[0]._revision],[2,planDemo[1]._revision]]);window._todosCache=planDemo;window.eval(code);_renderSelBar();},source.slice(selStart,selEnd));
  for(const width of [320,360,400,768]){await page.setViewportSize({width,height:800});assert.ok(await page.locator('#sel-bar').evaluate(el=>{const b=el.getBoundingClientRect();return b.left>=0&&b.right<=innerWidth+1&&el.scrollWidth<=el.clientWidth+1;}),'task selection overflow '+width);}
  await page.getByRole('button',{name:'Дата…',exact:true}).click();assert.equal(await page.locator('#record-bulk-action').inputValue(),'plan_day');assert.equal(await page.locator('#record-bulk-value').inputValue(),'');assert.equal(await page.evaluate(()=>writes.length),1);
  assert.equal(errors.length,0,errors.join('\n'));
  console.log('BATCH_PLAN_DATE_BROWSER_PASS');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
