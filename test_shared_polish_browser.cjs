const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8');
const extract=(a,b)=>{const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start);return source.slice(start,end);};
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
  await page.route('https://npcore.test/**',r=>r.fulfill({contentType:'text/html',body:r.request().url()==='https://npcore.test/'?fixture:'{}'}));await page.route(/^(?!https:\/\/npcore\.test)/,r=>r.abort());await page.goto('https://npcore.test/');
  await page.evaluate(({render,done})=>{
   document.documentElement.classList.remove('np-first-frame-pending');document.documentElement.classList.add('npcore-android-compact');
   document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='shared-list')el.style.display='none';});
   const box=document.getElementById('shared-list');box.style.display='';
   window._shOpen=9;window._shReminderBadge=()=>'';window._icon=()=>'';window.toast=()=>{};window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};window.shPicker=()=>{};
   window.detail={id:9,rev:1,kind:'shop',title:'Продукты',role:'owner',members:[{uid:1,name:'Владелец',role:'owner',me:true,status:'active'},{uid:2,name:'Участник с длинным именем',role:'editor',status:'invited'}],groups:[],items:[{id:7,text:'Картофель для приготовления очень длинное название',quantity:'2.5',unit:'кг',version:3,done:false,added_by:'Владелец'},{id:8,text:'Сыр',quantity:'1',unit:'кг',version:4,done:true,done_by:'Владелец'}]};
   window._shPost=async(url,method,body)=>{window.sent={url,method,body};Object.assign(detail.items[0],{done:body.done,version:4,done_by:'Владелец'});return{ok:true,queued:true};};
   window._shLoadList=async()=>window._shRenderList(box,detail,null);window.eval(render);window.eval(done);window._shRenderList(box,detail,null);
  },{render:extract('function shQuantityValue(','async function _shPost('),done:extract('// SHARED-LINK-ACTIONS:START','// SHARED-LINK-ACTIONS:END')});
  assert.match(await page.locator('.sh-progress').textContent(),/Выполнено 1 из 2 · Осталось 1/);
  assert.match(await page.locator('.sh-people-heading').textContent(),/Участники: 1 · ожидают ответа: 1/);
  for(const width of [320,360,400,768]){
   await page.setViewportSize({width,height:800});
   assert.ok(await page.locator('#shared-list').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'shared-list overflow '+width);
   const name=page.locator('#sh-item-7 .shop-text');assert.ok((await name.boundingBox()).width>100);
  }
  await page.setViewportSize({width:360,height:800});
  await page.locator('#sh-item-7 [role=checkbox]').focus();await page.keyboard.press('Space');
  await page.waitForFunction(()=>document.querySelector('.sh-progress').textContent.includes('Выполнено 2 из 2'));
  assert.deepEqual(await page.evaluate(()=>sent.body),{done:true,version:3});
  assert.equal(await page.locator('#sh-item-7 [role=checkbox]').getAttribute('aria-checked'),'true');
  assert.equal(await page.locator('#sh-item-7').evaluate(el=>getComputedStyle(el).opacity),'1');
  assert.equal(await page.locator('#sh-item-7 .shop-text').evaluate(el=>getComputedStyle(el).textDecorationLine),'none');
  assert.equal(await page.locator('#sh-item-7 .sh-item-name').evaluate(el=>getComputedStyle(el).textDecorationLine),'line-through');
  assert.equal(errors.length,0,errors.join('\n'));
  if(process.env.NPCORE_SHARED_SCREENSHOT)await page.screenshot({path:process.env.NPCORE_SHARED_SCREENSHOT,fullPage:false});
  console.log('SHARED_POLISH_BROWSER_PASS');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
