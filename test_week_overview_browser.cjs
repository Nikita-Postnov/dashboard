const assert=require('node:assert/strict');
const fs=require('node:fs');
const {chromium}=require('playwright');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://week.invalid/**',r=>r.fulfill({contentType:'text/html',body:'<html id="npcore-miniapp"><head><style>body{margin:8px;font:150% serif;background:#202020;color:white;--border:#aaa;--text:white;--secondary:#292929;--hint:#aaa}[hidden]{display:none!important}</style></head><body><section id="workspace-today"></section></body></html>'}));
  await page.goto('https://week.invalid/');
  const source=fs.readFileSync('miniapp_workspace.js','utf8');
  await page.evaluate(code=>{
   window.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
   window.NPCoreAndroidUid=0;
   window.seen=[];window.opened=[];window.pending=[];
   window.showTab=t=>opened.push(t);window.openTodayPlanDay=d=>opened.push('plan:'+d);
   window.fetch=(url,options)=>{
     const q=new URL(url,location.href);seen.push(q.search);
     return new Promise(resolve=>pending.push(()=>{const start=q.searchParams.get('monday')||'2026-12-28';
       const ms=Date.parse(start+'T00:00:00+03:00'),end=new Date(Date.parse(start+'T12:00:00Z')+6*86400000).toISOString().slice(0,10);
       resolve({ok:true,json:async()=>({ok:true,start,end,current_start:'2026-12-28',start_ms:ms,end_ms:ms+7*86400000,tasks:{done:3,total:4},plans:{done:1,total:2},...(q.searchParams.get('expenses')==='true'?{expenses:1234.5}:{})})});
     }));
   };
   localStorage.setItem('npw2:[111,0]:history:strength',JSON.stringify([{time:Date.parse('2026-12-29T10:00:00Z')},{time:Date.parse('2026-12-27T10:00:00Z')}]));
   localStorage.setItem('npw2:[333,0]:history:foreign',JSON.stringify([{time:Date.parse('2026-12-29T10:00:00Z')}]));
   localStorage.setItem('npw2:[111,0]:draft:strength',JSON.stringify([{time:Date.parse('2026-12-29T10:00:00Z')}]));
   eval(code);
   window.prefs={hidden:[],hide_week_expenses:false};
   window.apply=()=>{NPWeekOverview.apply(document.querySelector('#workspace-today'),prefs,true);document.querySelector('.np-week').hidden=prefs.hidden.includes('week_overview');};
   apply();
  },source.slice(source.indexOf('window.NPWeekOverview=(()=>')));
  await page.waitForTimeout(600);
  assert.equal(await page.evaluate(()=>seen.length),0,'no request before Today settled');
  await page.evaluate(()=>{window._npcoreTodaySettled=true;window.dispatchEvent(new Event('npcore-today-settled'))});
  await page.waitForFunction(()=>pending.length===1);
  await page.evaluate(()=>pending.shift()());
  const card=page.locator('.np-week');
  await card.getByText('3 из 4',{exact:true}).waitFor();
  assert.equal(await card.locator('.np-week-grid button').count(),4);
  assert.equal(await card.locator('.np-week-grid button').nth(2).locator('strong').innerText(),'1');
  assert.match(await card.locator('.np-week-grid button').nth(3).locator('strong').innerText(),/1\s?234,50/);
  await card.getByRole('button',{name:/Задачи/}).click();
  await card.getByRole('button',{name:/Планы/}).click();
  await card.getByRole('button',{name:/Тренировки/}).click();
  await card.getByRole('button',{name:/Расходы/}).click();
  assert.deepEqual(await page.evaluate(()=>opened),['todos','plan:2026-12-28','checks','expenses']);
  for(const width of [320,360,400,768]){
    await page.setViewportSize({width,height:800});
    assert.ok(await card.evaluate(host=>host.scrollWidth<=host.clientWidth+1&&host.getBoundingClientRect().right<=innerWidth&&Array.from(host.querySelectorAll('button')).every(b=>b.getBoundingClientRect().height>=44&&b.scrollWidth<=b.clientWidth+1)), 'geometry '+width);
  }
  await card.getByRole('button',{name:'Предыдущая неделя'}).click();
  await page.waitForFunction(()=>pending.length===1);
  await page.evaluate(()=>pending.shift()());
  await card.getByRole('button',{name:'Следующая неделя'}).waitFor();
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Следующая неделя"]').disabled);
  assert.match(await card.locator('summary').innerText(),/21 дек/);
  await card.getByRole('button',{name:'Следующая неделя'}).click();
  await page.waitForFunction(()=>pending.length===1);
  // Hide amounts while the old request is still in flight; only the new request may render.
  await page.evaluate(()=>{prefs.hide_week_expenses=true;apply()});
  await page.evaluate(()=>pending.shift()());
  await page.waitForFunction(()=>pending.length===1);
  await page.evaluate(()=>pending.shift()());
  await card.getByText('3 из 4',{exact:true}).waitFor();
  assert.equal(await card.getByRole('button',{name:/Расходы/}).count(),0);
  assert.match((await page.evaluate(()=>seen)).at(-1),/expenses=false/);
  await page.evaluate(()=>{Telegram.WebApp.initDataUnsafe.user.id=333;apply()});
  assert.equal(await card.getByText('3 из 4',{exact:true}).count(),0);
  await page.waitForFunction(()=>pending.length===1);
  await page.evaluate(()=>pending.shift()());
  await card.getByText('3 из 4',{exact:true}).waitFor();
  assert.equal(await card.locator('.np-week-grid button').nth(2).locator('strong').innerText(),'1');
  await page.evaluate(()=>{prefs.hidden=['week_overview'];apply()});
  assert.equal(await card.isVisible(),false);
  const actual=fs.readFileSync('miniapp.html','utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
  await page.route('https://week.invalid/actual',r=>r.fulfill({contentType:'text/html',body:actual}));
  await page.goto('https://week.invalid/actual',{waitUntil:'domcontentloaded'});
  await page.evaluate(code=>{
    document.documentElement.classList.remove('np-first-frame-pending');
    document.body.dataset.npView='today';
    document.body.style.fontFamily='serif';
    document.body.style.fontSize='150%';
    window.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
    window._npcoreTodaySettled=true;
    const start='2026-12-28',end='2027-01-03';
    window.fetch=async()=>({ok:true,json:async()=>({ok:true,start,end,current_start:start,start_ms:Date.parse(start+'T00:00:00+03:00'),end_ms:Date.parse('2027-01-04T00:00:00+03:00'),tasks:{done:3,total:4},plans:{done:1,total:2},expenses:9234567.89})});
    const list=document.getElementById('today-list'),host=document.createElement('section');host.id='workspace-today';list.before(host);host.append(list);list.style.display='';
    eval(code);NPWeekOverview.apply(host,{hidden:[]},true);
  },source.slice(source.indexOf('window.NPWeekOverview=(()=>')));
  await page.locator('.np-week').getByText('3 из 4',{exact:true}).waitFor();
  for(const width of [320,360,400,768]){
    await page.setViewportSize({width,height:800});
    assert.ok(await page.locator('.np-week').evaluate(host=>host.scrollWidth<=host.clientWidth+1&&host.getBoundingClientRect().right<=innerWidth+1&&Array.from(host.querySelectorAll('button')).every(b=>b.getBoundingClientRect().height>=44&&b.scrollWidth<=b.clientWidth+1)), 'actual MiniApp geometry '+width);
  }
  assert.deepEqual(errors,[]);
  console.log('WEEK_OVERVIEW_BROWSER_OK');
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exit(1)});
