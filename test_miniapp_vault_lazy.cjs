'use strict';
// Real browser, synthetic document and only routed local fixture assets.
const {chromium}=require('playwright');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const html=fs.readFileSync('miniapp.html','utf8');
const moduleSource=fs.readFileSync('miniapp_vault_tools.js','utf8');
const loader=html.match(/<script>\s*\/\* Отложенная загрузка:[\s\S]*?<\/script>/)[0];
const start=html.indexOf('async function loadVault() {');
const end=html.indexOf('function renderVaultLock(',start);
assert.ok(start>0&&end>start);
const boot='<script>let currentTab="today",_vaultKey={},testOwner="synthetic-owner";function _todayIdentity(){return testOwner;}function _vaultFavSync(){} function renderVault(){window.rendered=(window.rendered||0)+1;}</script>';
const fixture='<!doctype html><html><head></head><body data-np-view="today"><section id="vault-list"></section>'+boot+loader+'<script>'+html.slice(start,end)+'</script></body></html>';
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const page=await browser.newPage();let requests=0,mode="http-fail",otherRequests=[];
  await page.route('**/*',async route=>{
   const url=new URL(route.request().url());
   if(url.origin!=='https://miniapp.test'){otherRequests.push(url.origin);return route.abort();}
   if(url.pathname==='/')return route.fulfill({contentType:'text/html; charset=utf-8',body:fixture});
   if(url.pathname==='/miniapp/vault-tools.js'){
    requests++;
    if(mode==='http-fail')return route.fulfill({status:503,body:'unavailable'});
    if(mode==='partial')return route.fulfill({contentType:'application/javascript',body:'window._totp={parse(){}};'});
    if(mode==='delayed')await new Promise(r=>setTimeout(r,150));
    return route.fulfill({contentType:'application/javascript',body:moduleSource});
   }
   otherRequests.push(url.pathname);return route.abort();
  });
  await page.goto('https://miniapp.test/');
  assert.equal(requests,0);
  assert.equal(await page.evaluate(()=>typeof window._totp),'undefined');
  await page.evaluate(async()=>{currentTab='vault';document.body.dataset.npView='vault';await loadVault()});
  assert.equal(requests,1);
  assert.equal(await page.locator('#vault-list button').textContent(),'Повторить загрузку');
  assert.equal(await page.evaluate(()=>window.rendered||0),0);
  mode='partial';
  await page.locator('#vault-list button').click();
  await page.waitForFunction(()=>document.querySelector('#vault-list button')?.textContent==='Повторить загрузку' && typeof window._totp==='object');
  assert.equal(requests,2);
  assert.equal(await page.evaluate(()=>window.rendered||0),0);
  mode='success';
  await page.locator('#vault-list button').click();
  await page.waitForFunction(()=>window.rendered===1);
  assert.equal(requests,3);
  await page.evaluate(()=>loadVault());
  assert.equal(requests,3);
  // Public synthetic RFC 6238 test vector; WebCrypto runs entirely client-side.
  const code=await page.evaluate(async()=>{
    const p=_totp.parse('otpauth://totp/Test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8');
    return _totp.code(p,59000);
  });
  assert.equal(code,'94287082');
  // A tab/account change while a fresh module is in flight must not render the old vault.
  await page.reload();
  mode='delayed';
  await page.evaluate(()=>{currentTab='vault';window.vaultPending=loadVault();testOwner='other-synthetic-owner';currentTab='today';});
  await page.evaluate(()=>window.vaultPending);
  assert.equal(await page.evaluate(()=>window.rendered||0),0);
  assert.deepEqual(otherRequests,[]);
  console.log('VAULT_LAZY_BROWSER_PASS');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
