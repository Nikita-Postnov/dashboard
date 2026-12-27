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
   document.documentElement.classList.remove('np-first-frame-pending');
   document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='shared-list')el.style.display='none';});
   const box=document.getElementById('shared-list');box.style.display='';
   window._shOpen=9;window._shReminderBadge=()=>'';window._icon=()=>'';window.toast=()=>{};window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};window.shPicker=()=>{};
   window.detail={id:9,rev:1,kind:'shop',title:'Продукты',role:'owner',members:[{uid:1,name:'Владелец',role:'owner',me:true,status:'active'},{uid:2,name:'Участник с длинным именем',role:'editor',status:'invited'}],groups:[],items:[{id:7,text:'Огнетушитель',quantity:'2.5',unit:'кг',version:3,done:false,added_by:'Владелец с длинным именем'},{id:8,text:'Сыр',quantity:'1',unit:'кг',version:4,done:true,done_by:'Владелец'}]};
   window._shPost=async(url,method,body)=>{window.sent={url,method,body};Object.assign(detail.items[0],{done:body.done,version:4,done_by:'Владелец'});return{ok:true,queued:true};};
   window._shLoadList=async()=>window._shRenderList(box,detail,null);window.eval(render);window.eval(done);window._shRenderList(box,detail,null);
  },{render:extract('function shQuantityValue(','async function _shPost('),done:extract('// SHARED-LINK-ACTIONS:START','// SHARED-LINK-ACTIONS:END')});
  assert.match(await page.locator('.sh-progress').textContent(),/Выполнено 1 из 2 · Осталось 1/);
  assert.match(await page.locator('.sh-people-heading').textContent(),/Участники: 1 · ожидают ответа: 1/);
  // The actual shared-list renderer must give titles the first line in both
  // Telegram/VK web and native Android, even with large/serif system text.
  for(const compact of [false,true])for(const kind of ['shop','todo'])for(const grouped of [false,true])for(const font of [15,20,24]){
   await page.evaluate(({compact,kind,grouped,font})=>{
    document.documentElement.classList.toggle('npcore-android-compact',compact);
    detail.kind=kind;detail.groups=grouped?[{id:1,title:'Покупки'}]:[];detail.items.forEach(item=>item.group_id=grouped?1:null);_shRenderList(document.getElementById('shared-list'),detail,null);
    document.querySelectorAll('.sh-item-name').forEach(e=>{e.style.fontSize=font+'px';e.style.fontFamily='Georgia,serif';});
   },{compact,kind,grouped,font});
   for(const width of [320,360,400,520,768]){
    await page.setViewportSize({width,height:800});
    const geometry=await page.locator('#sh-item-7').evaluate(row=>{
     const title=row.querySelector('.shop-text'),name=title.querySelector('.sh-item-name'),range=document.createRange();
     range.selectNodeContents(name);
     const rect=el=>el.getBoundingClientRect().toJSON();
     return {row:rect(row),title:rect(title),lines:range.getClientRects().length,
      buttons:[...row.querySelectorAll('button')].map(rect),overflow:document.documentElement.scrollWidth>innerWidth+1};
    });
    const label=JSON.stringify({compact,kind,grouped,font,width,geometry});
    assert.ok(!geometry.overflow,label);
    assert.ok(geometry.lines===1,label);
    if(width<=520){
     assert.ok(geometry.title.width>geometry.row.width*.65,label);
     for(const b of geometry.buttons){
      assert.ok(b.top>=geometry.title.bottom-.5&&b.left>=geometry.row.left&&b.right<=geometry.row.right+.5,label);
      assert.ok(b.width>=(compact?35:43)&&b.height>=(compact?35:43),label);
     }
     for(const [i,b] of geometry.buttons.entries())for(const other of geometry.buttons.slice(i+1)){
      assert.ok(b.right<=other.left+.5||other.right<=b.left+.5||b.bottom<=other.top+.5||other.bottom<=b.top+.5,label);
     }
    }
   }
  }
  await page.evaluate(()=>{document.documentElement.classList.remove('npcore-android-compact');detail.kind='shop';detail.groups=[];detail.items.forEach(item=>item.group_id=null);_shRenderList(document.getElementById('shared-list'),detail,null);});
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
