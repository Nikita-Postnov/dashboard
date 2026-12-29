const {chromium,devices}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync('miniapp.html','utf8');
const mobile=fs.readFileSync('test_all_mobile_browser.cjs','utf8');
const fixture=fs.readFileSync('test_workspace.cjs','utf8');
const setup=mobile.slice(mobile.indexOf('const prelude='),mobile.indexOf('(async()=>{'));
const {prelude,suffix} = Function(setup+';return {prelude,suffix}')();
const mock=fixture.slice(fixture.indexOf('const fetchMock=async'),fixture.indexOf('// НП: Тестовый XMLHttpRequest'));
const weeklyMock=String.raw`
const workout={name:'Зал',kind:'sport',total:3,done:0,items:[{t:'Приседания x2',d:false,s:[{t:'10',d:false},{t:'12',d:false}]},{t:'Планка',d:false}]};
server.checks=[workout,{name:'Дела',kind:'general',items:[{t:'Покупка',d:false}],total:1,done:0}];
window.__workout=workout;window.__week='2026-12-28';
const original=window.fetch;
window.fetch=async (input,opt={})=>{
 const u=new URL(typeof input==='string'?input:input.url,location.href),p=u.pathname;
 const json=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});
 if(p==='/api/checks'&&(!opt.method||opt.method==='GET')){
  workout.done=workout.items.reduce((n,i)=>n+(i.s?i.s.filter(s=>s.d).length:Number(i.d)),0);
  return json(server.checks);
 }
 if(p.startsWith('/api/checks/')&&opt.method==='POST'){
  const b=JSON.parse(opt.body),it=workout.items[b.idx];
  if(p.endsWith('/set_weekly')){if(!it||it.t!==b.text)return json({ok:false});it.weekly=b.weekly;it.weekly_period=window.__week;}
  else if(p.endsWith('/sub_toggle')){
   it.s[b.sidx].d=!it.s[b.sidx].d;it.d=it.s.every(s=>s.d);
   if(it.weekly&&b.more&&it.d){it.d=false;it.s.forEach(s=>s.d=false)}
  }else if(p.endsWith('/toggle')){it.d=!it.d;if(it.s)it.s.forEach(s=>s.d=it.d);}
  else if(p.endsWith('/reset')){
   for(const i of workout.items){if(i.weekly&&i.d){i.weekly_reported=i.weekly_period;continue;}i.d=false;i.s?.forEach(s=>s.d=false);}
  }else return json({ok:false,error:'unexpected route '+p});
  return json({ok:true});
 }
 return original(input,opt);
};
`;
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const context=await browser.newContext({...devices['Pixel 7'],viewport:{width:320,height:800}});
  await context.addInitScript({content:'(()=>{'+prelude+mock+suffix+weeklyMock+'})();'});
  await context.route('**/*',async r=>{
   const u=new URL(r.request().url());if(u.origin!=='https://miniapp.test')return r.abort();
   if(u.pathname==='/miniapp')return r.fulfill({contentType:'text/html; charset=utf-8',body:html});
   if(u.pathname==='/miniapp/workout.js')return r.fulfill({contentType:'application/javascript',body:fs.readFileSync('miniapp_modules/workout.js')});
   if(u.pathname==='/telegram-web-app.js')return r.fulfill({contentType:'application/javascript',body:''});
   const m=/^\/miniapp\/([a-z0-9-]+)\.js$/.exec(u.pathname);
   if(m){const file='miniapp_'+m[1].replace(/-/g,'_')+'.js';if(fs.existsSync(file))return r.fulfill({contentType:'application/javascript',body:fs.readFileSync(file)});}
   return r.fulfill({status:404,body:''});
  });
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto('https://miniapp.test/miniapp',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.NPWorkspace?.ready&&typeof loadChecks==='function');
  await page.evaluate(async()=>{await NPWorkspace.ready;await NPWorkspace.sync();});
  const searchClose=page.getByRole('button',{name:'Закрыть поиск',exact:true});if(await searchClose.isVisible())await searchClose.click();
  await page.getByRole('button',{name:'Разделы',exact:false}).first().click();
  await page.locator('.tab[data-tab="checks"]').click();
  await page.locator('#checks-list .npw-weekly summary').waitFor();
  await page.locator('#checks-list .npw-weekly summary').click();
  const checkbox=page.locator('#checks-list .npw-weekly input').first();
  await checkbox.check();
  await page.waitForFunction(()=>window._checksCache[0].items[0].weekly===true&&!document.querySelector('.npw-weekly input').disabled);
  assert.match(await page.locator('#itm-0-0 .npw-week-label').innerText(),/Раз в неделю/);
  const weeklyKey=await page.evaluate(()=>window._repsKey('Зал','Приседания x2',window._checksCache[0].items[0]));
  for(const width of [320,360,400]){
   await page.setViewportSize({width,height:800});
   assert.ok(await checkbox.isVisible());
   const box=await checkbox.boundingBox();assert.ok(box.width>=24&&box.x>=0&&box.x+box.width<=width);
  }
  // Two rounds, then a normal exercise. Through the actual UI handler.
  for(let n=0;n<2;n++){
   await page.evaluate(()=>toggleSubCheck(0,0,0));await page.evaluate(()=>toggleSubCheck(0,0,1));
  }
  assert.match(await page.locator('#itm-0-0 .npw-week-label').innerText(),/Выполнено/);
  await page.evaluate(()=>toggleCheck(0,1));
  assert.match(await page.locator('#checks-list .npw-line strong').innerText(),/5\/5/);
  await page.locator('#checks-list .npw-end').click();
  await page.getByRole('button',{name:'Завершить',exact:true}).click();
  await page.getByText('🏆 Тренировка завершена · Зал').waitFor();
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.waitForFunction(()=>window._checksCache[0].items[0].weekly_reported==='2026-12-28');
  assert.match(await page.locator('#checks-list .npw-line strong').innerText(),/0\/1/);
  assert.match(await page.locator('#itm-0-0 .npw-week-label').innerText(),/Выполнено/);
  await page.locator('#checks-list .npw-mode').click();
  await page.locator('#sub-0-0-0 .check').click();
  assert.ok(await page.evaluate(()=>window._checksCache[0].items[0].d));
  await page.evaluate(()=>toggleCheck(0,1));
  assert.match(await page.locator('#checks-list .npw-line strong').innerText(),/1\/1/);
  await page.locator('#checks-list .npw-end').click();
  await page.getByRole('button',{name:'Завершить',exact:true}).click();
  await page.getByText('🏆 Тренировка завершена · Зал').waitFor();
  const reports=await page.evaluate(()=>JSON.parse(Object.entries(localStorage).find(([k])=>k.includes(':history:Зал'))[1]));
  assert.equal(reports[0].total,1);assert.equal(reports[0].n,1);
  assert.equal(reports[1].total,5);assert.equal(reports[1].n,2);
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.evaluate(async()=>{
   window.__week='2027-01-04';
   const i=window.__workout.items[0];i.weekly_period=window.__week;i.d=false;i.s.forEach(a=>a.d=false);delete i.weekly_reported;
   await loadChecks('sport','checks-list');
  });
  assert.match(await page.locator('#checks-list .npw-line strong').innerText(),/0\/5/);
  assert.match(await page.locator('#itm-0-0 .npw-week-label').innerText(),/Раз в неделю/);
  const next=await page.evaluate(()=>window._repsKey('Зал','Приседания x2',window._checksCache[0].items[0]));
  assert.notEqual(next,weeklyKey);
  assert.deepEqual(errors,[]);
  console.log('WEEKLY_WORKOUT_BROWSER_OK');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
