const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8'),attachments=fs.readFileSync('miniapp_shared_images.js','utf8');
const extract=(a,b)=>{const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start);return source.slice(start,end);};
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH,args:['--no-sandbox','--disable-dev-shm-usage']}: {})});
 try{
  const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
  await page.route('https://npcore.test/**',r=>r.fulfill({contentType:'text/html',body:r.request().url()==='https://npcore.test/'?fixture:'{}'}));await page.route(/^(?!https:\/\/npcore\.test)/,r=>r.abort());await page.goto('https://npcore.test/');
  await page.evaluate(({render,done,attachments})=>{
   document.documentElement.classList.remove('np-first-frame-pending');
   document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='shared-list')el.style.display='none';});
   const box=document.getElementById('shared-list');box.style.display='';
   window._shOpen=9;window._shReminderBadge=()=>'';window._icon=()=>'';window.toast=()=>{};window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};window.shPicker=()=>{};
   window.detail={id:9,rev:1,kind:'todo',title:'Планы',role:'owner',members:[{uid:1,name:'Владелец',role:'owner',me:true,status:'active'}],groups:[],items:[{id:7,text:'Мюзикл',version:3,done:false,added_by:'Владелец'}]};
   window.docs=[{id:'a'.repeat(32),name:'Билет на мюзикл очень длинное название.pdf',size:5000,digest:'f'.repeat(64)}];window.calls=[];window.downloads=[];
   window.Telegram={WebApp:{platform:'android',initDataUnsafe:{user:{id:1}},downloadFile:opts=>downloads.push(opts)}};
   window.fetch=async(url,opt={})=>{
    calls.push({url,method:opt.method||'GET'});
    const json=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});
    if(url.endsWith('/images'))return json({ok:true,items:{},files:{7:docs}});
    if(url.endsWith('/download-ticket'))return json({ok:true,path:'/miniapp/shared-file-download/'+'z'.repeat(43)});
    if(opt.method==='POST'&&url.endsWith('/files')){docs.push({id:'b'.repeat(32),name:opt.body.get('file').name,size:opt.body.get('file').size});return json({ok:true,id:'b'.repeat(32)});}
    return json({ok:true});
   };
   window._shLoadList=async()=>window._shRenderList(box,detail,null);window.eval(render);window.eval(done);window.eval(attachments);window._shRenderList(box,detail,null);
  },{render:extract('function shQuantityValue(','async function _shPost('),done:extract('// SHARED-LINK-ACTIONS:START','// SHARED-LINK-ACTIONS:END'),attachments});
  await page.locator('.sh-file-download').first().waitFor();
  assert.equal(await page.locator('.sh-photo-add').count(),1);
  for(const compact of [false,true])for(const kind of ['shop','todo'])for(const width of [320,360,400,768]){
   await page.evaluate(({compact,kind})=>{document.documentElement.classList.toggle('npcore-android-compact',compact);detail.kind=kind;_shRenderList(document.getElementById('shared-list'),detail,null);},{compact,kind});
   await page.setViewportSize({width,height:800});
   await page.locator('.sh-file-download').first().waitFor();
   const geometry=await page.locator('.sh-file-cell').first().evaluate(row=>{
    row.querySelector('.sh-file-download').style.fontSize='22px';const card=row.closest('.sh-task-entry,.sh-shop-entry'),rect=e=>e.getBoundingClientRect();return {left:rect(row).left,right:rect(row).right,cardRight:rect(card).right,cardLeft:rect(card).left,scroll:row.scrollWidth,width:row.clientWidth,docScroll:document.documentElement.scrollWidth,inner:innerWidth};
   });
   assert.ok(geometry.left>=geometry.cardLeft-1&&geometry.right<=geometry.cardRight+1&&geometry.scroll<=geometry.width+2&&geometry.docScroll<=geometry.inner+1,JSON.stringify({compact,kind,width,geometry}));
  }
  await page.setViewportSize({width:360,height:800});
  await page.locator('.sh-file-download').first().click();await page.waitForFunction(()=>downloads.length===1);
  assert.deepEqual(await page.evaluate(()=>downloads[0]),{url:'https://npcore.test/miniapp/shared-file-download/'+'z'.repeat(43),file_name:'Билет на мюзикл очень длинное название.pdf'});
  await page.locator('.sh-file-add').click();
  const input=page.locator('#shared-file-sheet input[type=file]');await input.setInputFiles({name:'Программа.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.7 synthetic')});
  await page.getByRole('button',{name:'Загрузить',exact:true}).click();await page.locator('.sh-file-download').nth(1).waitFor();
  assert.match(await page.locator('.sh-file-download').nth(1).textContent(),/Программа.pdf/);
  assert.equal(await page.locator('#shared-file-sheet').count(),0);
  const file=page.locator('.sh-file-download').first();await page.evaluate(()=>_shRenderList(document.getElementById('shared-list'),detail,null));await file.waitFor();
  assert.equal(await page.locator('.sh-file-download').count(),2);assert.deepEqual(errors,[]);
  console.log('SHARED_FILES_BROWSER_OK 16 layouts; upload and native download');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
