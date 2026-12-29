const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8'),reference=fs.readFileSync('miniapp_reference.js','utf8');
const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
 for(const owner of [true,false]){
  const page=await browser.newPage({viewport:{width:320,height:780},isMobile:true,hasTouch:true});
  const requests=[],errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('https://npcore.test/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:fixture});
   if(url.pathname.startsWith('/miniapp/help-shot/')){requests.push(url.pathname);const file='miniapp_help_screens/'+url.pathname.split('/').pop();return route.fulfill({contentType:'image/jpeg',body:fs.readFileSync(file)});}
   if(url.pathname==='/api/help'){requests.push(url.pathname);return route.fulfill({json:{pages:['━━━━ Общее ━━━━','/lists — Общие списки','/help — Помощь']}});}
   return route.fulfill({status:404});
  });
  await page.route(/^(?!https:\/\/npcore\.test)/,route=>route.abort());await page.goto('https://npcore.test/');
  await page.evaluate(({reference,owner})=>{
   document.documentElement.classList.remove('np-first-frame-pending');document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='help-list')el.style.display='none';});document.getElementById('help-list').style.display='';
   window._monitorOwner=()=>owner;window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};
   window.NPLazyModules={register:(key,exports)=>{window.loadGuide=exports.help;}};
   window.openAttachLightbox=(url,name)=>{window.__zoom={url,name};};window._androidConnectHtml=()=>'';window._androidConnectBind=()=>{};
   window.eval(reference);window.loadGuide();
  },{reference,owner});
  assert.equal(await page.locator('[data-help-id]').count(),owner?43:38);
  assert.equal(requests.length,0);
  assert.equal(await page.locator('#np-help-guide img').count(),0);
  await page.locator('#help-search').fill('суперсет');
  assert.equal(await page.locator('[data-help-id="checks"]').count(),1);
  await page.locator('[data-help-id="checks"]').click();
  assert.match(await page.locator('[data-help-article="checks"]').textContent(),/круг/);
  await page.locator('#np-help-guide figure img').first().scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector('#np-help-guide figure img').naturalWidth===390);
  await page.locator('#np-help-guide figure button').first().click();assert.match(await page.evaluate(()=>__zoom.url),/checks.jpg/);
  for(const width of [320,360,400,768]){await page.setViewportSize({width,height:780});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  await page.getByText('К списку разделов',{exact:false}).click();await page.locator('#help-search').fill('Я в магазине');
  await page.locator('[data-help-id="shared"]').click();assert.match(await page.locator('[data-help-article="shared"]').textContent(),/1–2 секунды/);
  await page.getByText('К списку разделов',{exact:false}).click();await page.locator('#help-search').fill('пароли');
  assert.equal(await page.locator('[data-help-id="vault"]').count(),owner?1:0);
  await page.locator('#np-help-commands').click();await page.locator('#help-search').fill('/lists');await page.locator('[data-cmd="/lists"]').waitFor();assert.ok(requests.includes('/api/help'));
  assert.equal(errors.length,0,errors.join('\n'));await page.close();
 }
 console.log('HELP_GUIDE_BROWSER_PASS');
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
