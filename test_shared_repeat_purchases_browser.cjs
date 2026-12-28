const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8'),workspace=fs.readFileSync('miniapp_workspace.js','utf8');
const extract=(s,a,b)=>{const start=s.indexOf(a),end=s.indexOf(b,start);assert.ok(start>=0&&end>start);return s.slice(start,end);};
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const purchases=[{text:'Кофе',quantity:'0.5',unit:'кг',purchase_count:3},{text:'Сыр',quantity:null,unit:null},{text:'Овощи',quantity:'2',unit:'пучок'}];
  let reads=0,assigned=null,claims=0;
  await page.route('https://npcore.test/**',r=>{const url=r.request().url();
    if(url.includes('/api/productivity/assignments?')){
      return r.fulfill({json:{ok:true,id:9,members:[{uid:1,name:'Владелец',me:true}],items:[{id:99,text:'кофе',done:false,assigned_uid:assigned,due_on:null}]}});
    }
    if(url.endsWith('/api/productivity/assignments/claim')){claims++;assert.deepEqual(r.request().postDataJSON(),{list_id:9,item_id:99});assigned=1;return r.fulfill({json:{ok:true}});}
    if(url.endsWith('/repeat-purchases')){reads++;assert.equal(r.request().method(),'GET');return r.fulfill({json:{ok:true,items:purchases}});}
    return r.fulfill({contentType:'text/html',body:fixture});
  });
  await page.route(/^(?!https:\/\/npcore\.test)/,r=>r.abort());await page.goto('https://npcore.test/');
  await page.evaluate(({render,repeat,add})=>{
   document.documentElement.classList.remove('np-first-frame-pending');document.body.dataset.npView='shared';
   document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='shared-list')el.style.display='none';});
   const box=document.getElementById('shared-list');box.style.display='';
   window._shOpen=9;window._shReminderBadge=()=>'';window._icon=()=>'';window.toast=()=>{};
   window.confirm=text=>{window.lastPrompt=text;return window.allowDuplicate===true;};
   window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};
   window._shCurrentDetail={id:9,rev:1,kind:'shop',title:'Продукты',role:'owner',members:[{uid:1,name:'Владелец',role:'owner',me:true,status:'active'}],groups:[],items:[]};
   window.NPWorkspace={formOpened:()=>{},isWriting:()=>false,snapshot:()=>{window.snapshots=(window.snapshots||0)+1}};
   window._shPost=async(url,method,body)=>{window.sent={url,method,body};return{ok:true,ids:[7]}};
   window._shLoadList=async()=>{};
   window.eval(render);window.eval(add);
   window.eval('(function(){const W=NPWorkspace,$=id=>document.getElementById(id),owned=()=>window.account!==false,notify=()=>{},button=(label,fn)=>{const b=document.createElement("button");b.type="button";b.textContent=label;b.onclick=fn;return b;};'+repeat+'})()');
   window._shRenderList(box,window._shCurrentDetail,null);
  },{render:extract(source,'function shQuantityValue(','async function _shPost('),repeat:extract(workspace,'  W.confirmSharedDuplicates =','  W.showSharedHistory ='),add:extract(source,'var _shAddBusy=new Set();','window.shGroupEdit =')});
  const open=()=>page.getByRole('button',{name:'↻ Повторить покупки'}).click();
  const pick=async(text)=>page.locator('#records-sheet .workspace-card').filter({hasText:text}).getByRole('button',{name:'Повторить'}).click();
  await open();await page.getByText('Кофе',{exact:true}).waitFor();
  assert.ok(await page.getByText('⭐ Рекомендуем повторить').isVisible());
  assert.match(await page.locator('#records-sheet .workspace-card').first().textContent(),/покупок в истории: 3/);
  for(const width of [320,360,400,768]){await page.setViewportSize({width,height:800});assert.ok(await page.locator('#records-sheet .workspace-sheet-box').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'overflow '+width);}
  await pick('Кофе');
  assert.equal(await page.locator('#sh-add-in').inputValue(),'Кофе');
  assert.equal(await page.locator('#sh-add-quantity').inputValue(),'0.5');
  assert.equal(await page.locator('#sh-add-unit').inputValue(),'кг');
  assert.equal(await page.evaluate(()=>window.sent),undefined);
  await page.locator('.sh-add-submit').click();
  assert.deepEqual(await page.evaluate(()=>sent),{url:'/api/shared/9/items',method:'POST',body:{text:'Кофе',quantity:'0.5',unit:'кг',confirmed_duplicates:[]}});
  await open();await pick('Сыр');
  assert.equal(await page.locator('#sh-add-quantity').inputValue(),'');
  assert.equal(await page.locator('#sh-add-unit').inputValue(),'');
  await open();await pick('Овощи');
  assert.match(await page.locator('#records-sheet [role=status]').textContent(),/черновик/);
  assert.equal(await page.locator('#sh-add-in').inputValue(),'Сыр');
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.evaluate(()=>{document.querySelector('#sh-add-in').value='';document.querySelector('#sh-add-quantity').value='1';document.querySelector('#sh-add-unit').value='шт';});
  await open();await pick('Овощи');
  assert.equal(await page.locator('#sh-add-unit').inputValue(),'custom');
  assert.equal(await page.locator('#sh-add-unit-custom').inputValue(),'пучок');
  await page.evaluate(()=>{document.querySelector('#sh-add-in').value='';document.querySelector('#sh-add-quantity').value='1';document.querySelector('#sh-add-unit').value='шт';document.querySelector('#sh-add-unit-custom').value='';});
  await open();await page.getByText('Кофе',{exact:true}).waitFor();
  await page.evaluate(()=>_shCurrentDetail.items.push({id:99,text:'кофе',done:false}));
  await pick('Кофе');
  assert.match(await page.locator('#records-sheet [role=status]').textContent(),/уже есть/);
  assert.equal(await page.locator('#sh-add-in').inputValue(),'');
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.locator('#sh-add-in').fill('КОФЕ, Чай, чай');
  await page.evaluate(()=>{window.sent=undefined;});
  await page.locator('.sh-add-submit').click();
  assert.equal(await page.evaluate(()=>sent),undefined);
  assert.match(await page.evaluate(()=>lastPrompt),/кофе/);
  assert.match(await page.evaluate(()=>lastPrompt),/повтор в новом вводе/);
  assert.equal(await page.locator('#sh-add-in').inputValue(),'КОФЕ, Чай, чай');
  await page.evaluate(()=>{window.allowDuplicate=true;});
  await page.locator('.sh-add-submit').click();
  assert.deepEqual(await page.evaluate(()=>sent.body.confirmed_duplicates),['кофе','чай']);
  assert.equal(reads,5);
  await page.evaluate(()=>{
    window.Telegram={WebApp:{initDataUnsafe:{user:{id:1}}}};
    Object.assign(_shCurrentDetail.items[0],{quantity:'1',unit:'шт',version:1,added_by:'Владелец'});
    _shRenderList(document.getElementById('shared-list'),_shCurrentDetail,null);
  });
  await page.addScriptTag({path:'miniapp_productivity.js'});
  const claim=page.getByRole('button',{name:'Я занимаюсь этим'});
  await claim.waitFor();
  for(const width of [320,360,400,768]){
    await page.setViewportSize({width,height:800});
    const geometry=await claim.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,
      right:el.getBoundingClientRect().right,viewport:innerWidth}));
    assert.ok(geometry.width>=44&&geometry.height>=44&&geometry.right<=geometry.viewport+1,JSON.stringify(geometry));
  }
  await claim.click();await claim.waitFor({state:'hidden'});
  assert.equal(claims,1);
  assert.match(await page.locator('.np-sh-assignment-summary').textContent(),/Владелец/);

  assert.equal(errors.length,0,errors.join('\n'));
  console.log('SHARED_REPEAT_PURCHASES_BROWSER_OK');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
