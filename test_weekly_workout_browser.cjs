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
  else if(p.endsWith('/superset_save')){
   const group={t:b.title,d:false,s:b.exercises.map(t=>({t,d:false})),superset:{rounds:b.rounds,done:0}};
   if(b.sources){const at=b.sources[0].idx;for(const x of [...b.sources].reverse())workout.items.splice(x.idx,1);workout.items.splice(at,0,group)}
   else if(b.idx!=null)workout.items[b.idx]=group;
   else workout.items.push(group);
  }else if(p.endsWith('/superset_mark')){
   if(JSON.stringify(it)!==JSON.stringify(b.expected))return json({ok:false,error:'changed'});
   it.s[b.sidx].d=b.done;let round_finished=false;
   if(it.s.every(s=>s.d)){round_finished=true;it.superset.done++;it.d=it.superset.done===it.superset.rounds;if(!it.d)it.s.forEach(s=>s.d=false);}
   return json({ok:true,item:it,round_finished});
  }else if(p.endsWith('/superset_reset')){it.d=false;it.s.forEach(s=>s.d=false);it.superset.done=0;}
  else if(p.endsWith('/reset')){
   for(const i of workout.items){if(i.weekly&&i.d){i.weekly_reported=i.weekly_period;continue;}i.d=false;i.s?.forEach(s=>s.d=false);if(i.superset)i.superset.done=0;}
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
  // A single timer owns both manual and automatic rest; the same controls
  // survive focus mode and a full card replacement.
  assert.equal(await page.locator('#rest-timer').count(),1);
  assert.equal(await page.locator('.npw-options,.npw-rest').count(),0);
  await page.evaluate(()=>{
   window.__restCard=document.querySelector('#rest-timer');
   window.__announce=[];window.NPWorkout.announce=name=>{window.__announce.push(name);return true};
   window.__realNow=Date.now;let now=Date.now();Date.now=()=>now;window.__advance=ms=>{now+=ms;NPPersonal.tick()};
   document.querySelector('#rest-minutes').value='0';document.querySelector('#rest-seconds').value='10';
   document.querySelector('#rest-start').click();
  });
  assert.equal(await page.locator('#rest-countdown').innerText(),'00:10');
  // Manual start and automatic marking use exactly the same ten seconds.
  await page.evaluate(()=>toggleSubCheck(0,0,0));
  assert.equal(await page.locator('#rest-countdown').innerText(),'00:10');
  await page.evaluate(()=>{window.__advance(3000);document.querySelector('#rest-pause').click();window.__advance(20000)});
  assert.equal(await page.locator('#rest-countdown').innerText(),'00:07');
  await page.evaluate(()=>{document.querySelector('#rest-start').click();window.__advance(7000);NPPersonal.tick()});
  assert.equal(await page.locator('#rest-countdown').innerText(),'Отдых закончен');
  assert.deepEqual(await page.evaluate(()=>window.__announce),['Зал']);
  await page.locator('#checks-list .npw-mode').click();
  assert.ok(await page.evaluate(()=>document.querySelector('.npw-rest-slot #rest-timer')===window.__restCard));
  await page.addStyleTag({content:'html#npcore-miniapp, html#npcore-miniapp body {text-size-adjust:150%!important;-webkit-text-size-adjust:150%!important;font-family:Georgia,serif!important}'});
  for(const width of [320,360,400]){
   await page.setViewportSize({width,height:800});
   const geometry=await page.locator('#rest-timer').evaluate(el=>({width:el.clientWidth,scrollWidth:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(b=>{const r=b.getBoundingClientRect();return [r.left,r.right,r.height]})}));
   assert.ok(geometry.scrollWidth<=geometry.width+2,JSON.stringify(geometry));
   assert.ok(geometry.buttons.every(([l,r,h])=>l>=0&&r<=width+1&&h>=44),JSON.stringify(geometry));
  }
  await page.evaluate(()=>{document.querySelector('#check-card-0').dataset.checksStructure='stale';return loadChecks('sport','checks-list')});
  assert.ok(await page.evaluate(()=>document.querySelector('.npw-rest-slot #rest-timer')===window.__restCard));
  assert.equal(await page.locator('#rest-timer').count(),1);
  await page.locator('#checks-list .npw-mode').click();
  // Finish first round; second round starts without duplicate rest controls.
  await page.evaluate(()=>toggleSubCheck(0,0,1));
  await page.evaluate(()=>{document.querySelector('#rest-auto').checked=false;document.querySelector('#rest-auto').dispatchEvent(new Event('change'));});
  await page.evaluate(()=>toggleSubCheck(0,0,0));
  assert.equal(await page.locator('#rest-countdown').innerText(),'Готов к отдыху');
  await page.evaluate(()=>{document.querySelector('#rest-auto').checked=true;document.querySelector('#rest-auto').dispatchEvent(new Event('change'));Date.now=window.__realNow});
  await page.locator('#checks-list .npw-supers summary').click();
  await page.locator('#checks-list .npw-supers input').first().check();
  await page.evaluate(()=>toggleSubCheck(0,0,1));
  assert.equal(await page.locator('#rest-countdown').innerText(),'Готов к отдыху');
  await page.locator('#checks-list .npw-supers input').first().uncheck();
  // Late automatic response cannot replace a manually started countdown.
  await page.evaluate(()=>{
   const rev=NPPersonal.restRevision();document.querySelector('#rest-start').click();
   NPPersonal.autoRest('Зал',Date.now()+1000,rev);
  });
  assert.match(await page.locator('#rest-countdown').innerText(),/00:10|00:09/);
  await page.evaluate(()=>NPPersonal.reset());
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
  // A real group is an exercise container with its own server-confirmed
  // rounds. Never start the rest timer between exercises within one round.
  await page.setViewportSize({width:320,height:800});
  await page.locator('#checks-list .npw-groups summary').click();
  await page.getByRole('button',{name:'Новый суперсет',exact:true}).click();
  assert.ok(await page.locator('.npw-group-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth+2));
  await page.locator('.npwg-title').fill('Суперсет A');
  await page.locator('.npwg-rounds').fill('2');
  await page.locator('.npw-group-dialog textarea').fill('Отжимания — 15\nПодтягивания — 8');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.waitForFunction(()=>window._checksCache[0].items[2]?.superset?.rounds===2);
  assert.match(await page.locator('#itm-0-2 .npw-group-badge').innerText(),/круг 1\/2/);
  await page.evaluate(()=>NPPersonal.reset());
  await page.evaluate(()=>toggleSubCheck(0,2,0));
  assert.equal(await page.locator('#rest-countdown').innerText(),'Готов к отдыху');
  await page.evaluate(()=>toggleSubCheck(0,2,1));
  assert.match(await page.locator('#itm-0-2 .npw-group-badge').innerText(),/круг 2\/2/);
  assert.match(await page.locator('#rest-countdown').innerText(),/00:10|00:09/);
  await page.evaluate(()=>toggleSubCheck(0,2,0));
  assert.equal(await page.locator('#rest-countdown').innerText(),'Готов к отдыху');
  await page.evaluate(()=>toggleSubCheck(0,2,1));
  assert.match(await page.locator('#itm-0-2 .npw-group-badge').innerText(),/2\/2 кругов/);
  assert.match(await page.locator('#checks-list .npw-line strong').innerText(),/4\/9/);
  await page.locator('#checks-list .npw-end').click();
  await page.getByRole('button',{name:'Завершить',exact:true}).click();
  await page.getByText('🏆 Тренировка завершена · Зал').waitFor();
  const groupReport=await page.evaluate(()=>JSON.parse(Object.entries(localStorage).find(([k])=>k.includes(':history:Зал'))[1])[0]);
  assert.equal(groupReport.done,4);
  assert.deepEqual(groupReport.groups,[['Суперсет A',2,2]]);
  assert.deepEqual(groupReport.records,[['Отжимания — 15',30],['Подтягивания — 8',16]]);
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.waitForFunction(()=>window._checksCache[0].items[2]?.superset?.done===0);
  // Combine two existing unstarted exercises deliberately, without copying duplicates.
  await page.evaluate(async()=>{window.__workout.items.push({t:'Пресс',d:false});await loadChecks('sport','checks-list')});
  if(!(await page.locator('#checks-list .npw-groups').evaluate(e=>e.open)))await page.locator('#checks-list .npw-groups summary').click();
  await page.getByRole('button',{name:'Объединить упражнения',exact:true}).click();
  assert.ok(await page.locator('.npw-group-dialog textarea').isHidden());
  await page.getByRole('button',{name:'Отмена',exact:true}).click();
  await page.getByRole('button',{name:'Новый суперсет',exact:true}).click();
  assert.ok(await page.getByText('Выбрать готовые упражнения', {exact:true}).isVisible());
  assert.equal(await page.locator('.npwg-choice input:disabled').count(),1);
  await page.locator('.npwg-choice input:enabled').first().check();
  await page.locator('.npwg-choice input:enabled').last().check();
  for(const width of [320,360,400]){
   await page.setViewportSize({width,height:800});
   assert.ok(await page.locator('.npw-group-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+2));
  }
  await page.locator('.npwg-rounds').fill('3');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.waitForFunction(()=>window._checksCache[0].items.length===3&&window._checksCache[0].items[1].superset?.rounds===3);
  assert.deepEqual(await page.evaluate(()=>window._checksCache[0].items[1].s.map(x=>x.t)),['Планка','Пресс']);
  // The same new-group form accepts a selected source plus a new exercise.
  await page.evaluate(async()=>{window.__workout.items.push({t:'Тяга',d:false,s:[{t:'12',d:false},{t:'12',d:false}]});await loadChecks('sport','checks-list')});
  if(!(await page.locator('#checks-list .npw-groups').evaluate(e=>e.open)))await page.locator('#checks-list .npw-groups summary').click();
  await page.getByRole('button',{name:'Новый суперсет',exact:true}).click();
  await page.locator('.npwg-choice input:enabled').check();
  assert.equal(await page.locator('.npwg-rounds').inputValue(),'2');
  await page.locator('.npw-group-dialog textarea').fill('Наклоны — 10');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  assert.ok(await page.locator('.npw-group-dialog').isVisible());
  assert.equal(await page.evaluate(()=>window._checksCache[0].items.at(-1).t),'Тяга');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.waitForFunction(()=>window._checksCache[0].items.at(-1).superset?.rounds===2);
  assert.deepEqual(await page.evaluate(()=>window._checksCache[0].items.at(-1).s.map(x=>x.t)),['Тяга — 12','Наклоны — 10']);
  // Real-world source: a parent named Press has named children, not varying reps.
  const children=['Скалолаз 30','Боковая планка левая и правая стороны 30','Скручивания 20'];
  await page.evaluate(async children=>{window.__workout.items.push({t:'Пресс',d:false,s:children.map(t=>({t,d:false}))});await loadChecks('sport','checks-list')},children);
  if(!(await page.locator('#checks-list .npw-groups').evaluate(e=>e.open)))await page.locator('#checks-list .npw-groups summary').click();
  await page.getByRole('button',{name:'Новый суперсет',exact:true}).click();
  const press=page.locator('.npwg-choice').filter({hasText:'Пресс · 3 упражнений'});
  assert.equal(await press.locator('input').isEnabled(),true);
  assert.match(await press.innerText(),/Скалолаз 30/);
  await press.locator('input').check();
  assert.equal(await page.locator('.npwg-title').inputValue(),'Пресс');
  await page.locator('.npwg-rounds').fill('2');
  for(const [width,height] of [[320,600],[360,800],[400,800]]){
   await page.setViewportSize({width,height});
   assert.ok(await page.locator('.npw-group-dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+2));
   const b=await page.locator('.npwg-body').boundingBox(),f=await page.locator('.npw-group-dialog footer').boundingBox();
   assert.ok(b.height>0&&b.y+b.height<=f.y+2);
   await page.locator('.npw-group-dialog textarea').scrollIntoViewIfNeeded();
   const input=await page.locator('.npw-group-dialog textarea').boundingBox(),footer=await page.locator('.npw-group-dialog footer').boundingBox();
   assert.ok(input.y<footer.y&&input.y+Math.min(input.height, b.height)<=footer.y+2);
  }
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.waitForFunction(()=>window._checksCache[0].items.at(-1).superset?.rounds===2);
  assert.deepEqual(await page.evaluate(()=>window._checksCache[0].items.at(-1).s.map(x=>x.t)),children);
  assert.deepEqual(errors,[]);
  console.log('WEEKLY_WORKOUT_SUPERSET_BROWSER_OK');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
