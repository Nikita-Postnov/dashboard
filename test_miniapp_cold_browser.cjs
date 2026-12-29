'use strict';
// Run with NPCORE_CHROMIUM_PATH=/path/to/chromium node test_miniapp_cold_browser.cjs.
// Optional NPCORE_COLD_BASELINE=<git revision> measures baseline and candidate,
// in alternating fresh browser contexts, using the same completely synthetic data.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const zlib=require('node:zlib');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const fixture=fs.readFileSync('test_workspace.cjs','utf8');
const start=fixture.indexOf('const fetchMock=async');
const end=fixture.indexOf('// НП: Тестовый XMLHttpRequest',start);
assert.ok(start>=0&&end>start);
const mock=fixture.slice(start,end);
const prelude=String.raw`
const w=window,uid=507121583;
const server=window.__browserServer={
  notes:[],todos:[{id:1,text:'Synthetic today task',list:'Test',done:false,priority:'normal'}],shop:[],revision:'one',
  prefs:{today:{order:[],hidden:[],compact:false},version:'one',ok:true},
  uiPrefs:{personal:{hidden_tabs:[],rest_seconds:90},details:{}},
  receipts:new Map(),id:0,requests:[],loseReply:false,status:0,waitShop:null
};
const nativeFetch=window.fetch.bind(window);
window.Telegram={WebApp:{initData:'fixture-only',initDataUnsafe:{user:{id:uid}},
 platform:'android',themeParams:{},colorScheme:'dark',ready(){},expand(){},onEvent(){},offEvent(){},
 isVersionAtLeast:()=>false,HapticFeedback:{impactOccurred(){},notificationOccurred(){}},
 BackButton:{show(){},hide(){},onClick(){},offClick(){}}}};
const observer=new MutationObserver(()=>{
 if(!document.documentElement?.classList.contains('np-first-frame-pending') && window.__revealed===undefined)window.__revealed=performance.now();
});
observer.observe(document,{subtree:true,attributes:true,attributeFilter:['class']});
`;
const suffix=String.raw`
window.fetch=async (input,opt={})=>{
 const u=new URL(typeof input==='string'?input:input.url,location.href);
 const p=u.pathname;
 const json=d=>new Response(JSON.stringify(d),{headers:{'Content-Type':'application/json'}});
 if(u.origin!==location.origin)return new Response('',{status:404});
 if(p==='/api/help') {server.requests.push([p,'GET']);return json({pages:['/help — Test command']});}
 if(p==='/api/watch') {server.requests.push([p,'GET']);return json({ok:true,items:[],intervals:[{value:180,label:'3 h'}],default_interval:180});}
 if(p==='/api/words') {server.requests.push([p,'GET']);return json({ok:true,items:[{word:'test',definition:'Synthetic meaning'}]});}
 if(p==='/api/notes')return json([]);
 if(p.startsWith('/api/')||p==='/miniapp/version')return fetchMock(input,opt);
 return nativeFetch(input,opt);
};
`;
const cold=/^\/miniapp\/(?:reference|watch|words|storage-tools)\.js$/;
const expected={help:'#help-search',qa:'#qa-input',watch:'#wt-url',words:'#wd-in',storage:'#storage-list button'};
const assetFor={help:'/miniapp/reference.js',qa:'/miniapp/reference.js',watch:'/miniapp/watch.js',words:'/miniapp/words.js',storage:'/miniapp/storage-tools.js'};
const base=process.env.NPCORE_COLD_BASELINE;
const baseHTML=base?execFileSync('git',['show',base+':miniapp.html'],{maxBuffer:8*1024*1024}):null;
const candidateHTML=fs.readFileSync('miniapp.html');
const addAiOps=b=>b.includes(Buffer.from('<script defer src="/miniapp/aiops-status.js"></script>'))?b:Buffer.from(b.toString().replace('</body>','<script defer src="/miniapp/aiops-status.js"></script>\n</body>'));
const assetCache=new Map();
function readAsset(name,baseline){
 const key=baseline+':'+name;if(assetCache.has(key))return assetCache.get(key);
 let raw;
 if(name==='miniapp.html')raw=addAiOps(baseline?baseHTML:candidateHTML);
 else if(baseline){try{raw=execFileSync('git',['show',base+':'+name],{stdio:['ignore','pipe','ignore']});}catch{return null;}}
 else if(fs.existsSync(name))raw=fs.readFileSync(name);
 if(!raw)return null;const item={raw,zip:zlib.gzipSync(raw,{level:6})};assetCache.set(key,item);return item;
}
let active={baseline:false,requests:[],malformed:null};
const server=http.createServer((req,res)=>{
 const path=new URL(req.url,'http://local').pathname;
 if(path==='/telegram-web-app.js'){active.requests.push({path,raw:0,zip:0});res.writeHead(200,{'Content-Type':'application/javascript'});return res.end();}
 let name=path==='/miniapp'?'miniapp.html':path.match(/^\/miniapp\/([a-z0-9-]+)\.js$/)?.[1];
 if(!name){res.writeHead(404);return res.end();}
 if(name!=='miniapp.html')name='miniapp_'+name.replace(/-/g,'_')+'.js';
 if(active.malformed===path){
   active.malformed=null;const raw=Buffer.from('/* response intentionally incomplete */');
   active.requests.push({path,raw:raw.length,zip:raw.length});
   res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});return res.end(raw);
 }
 const item=readAsset(name,active.baseline);
 if(!item){res.writeHead(404);return res.end();}
 active.requests.push({path,raw:item.raw.length,zip:item.zip.length});
 res.writeHead(200,{'Content-Type':name==='miniapp.html'?'text/html; charset=utf-8':'application/javascript; charset=utf-8','Content-Encoding':'gzip','Content-Length':item.zip.length,'Cache-Control':'no-store'});
 res.end(item.zip);
});
function sums(requests){return{requests:requests.length,raw:requests.reduce((n,x)=>n+x.raw,0),gzip:requests.reduce((n,x)=>n+x.zip,0),paths:requests.map(x=>x.path)};}
async function begin(browser,origin,{baseline=false,tab='',width=360,throttle=false,malformed=null}={}){
 active={baseline,requests:[],malformed};const context=await browser.newContext({viewport:{width,height:800},isMobile:true,hasTouch:true,serviceWorkers:'block'});
 await context.addInitScript({content:'(()=>{'+prelude+mock+suffix+(tab?'sessionStorage.setItem("appUpd",JSON.stringify({tab:'+JSON.stringify(tab)+',to:"one",y:0}));':'')+'})();'});
 await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 if(throttle){const cdp=await context.newCDPSession(page);await cdp.send('Network.enable');await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:75,downloadThroughput:250000,uploadThroughput:125000,connectionType:'cellular4g'});await cdp.send('Emulation.setCPUThrottlingRate',{rate:2});}
 await page.goto(origin+'/miniapp',{waitUntil:'domcontentloaded'});
 await page.waitForFunction(requireToolbar=>window.NPWorkspace?.ready&&(!requireToolbar||document.getElementById('np-next-menu-button')), malformed!=='/miniapp/next.js');
 await page.waitForFunction(()=>!document.documentElement.classList.contains('np-first-frame-pending'),{},{timeout:10000});
 if(await page.getByRole('button',{name:'Закрыть поиск',exact:true}).isVisible())await page.getByRole('button',{name:'Закрыть поиск',exact:true}).click();
 await page.evaluate(async()=>{await NPWorkspace.ready;});
 return {context,page,errors,requests:active.requests};
}
async function go(f,tab){
 const {page}=f,from=f.requests.length,t=performance.now();
 const button=page.locator('#np-next-menu-button');
 if(await button.getAttribute('aria-expanded')!=='true')await button.click();
 await page.locator('.tab[data-tab="'+tab+'"]').click();
 await page.locator(expected[tab]).first().waitFor({state:'visible',timeout:15000});
 return {ms:Math.round(performance.now()-t),...sums(f.requests.slice(from))};
}
async function measure(browser,origin,baseline){
 const f=await begin(browser,origin,{baseline,throttle:true});
 try {
  await f.page.locator('#today-list').getByText('Synthetic today task',{exact:true}).waitFor();
  await f.page.waitForTimeout(300);
  const reveal=await f.page.evaluate(()=>({reveal:Math.round(window.__revealed),dcl:Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd),api:window.__browserServer.requests.length,tab:document.body.dataset.npView}));
  assert.equal(reveal.tab,'today');assert.ok(Number.isFinite(reveal.reveal));
  assert.equal(f.requests.filter(x=>cold.test(x.path)).length,0);
  assert.deepEqual(f.errors,[]);
  const initial={...sums(f.requests),...reveal},sections={};
  for(const name of ['help','qa','watch','words','storage'])sections[name]=await go(f,name);
  assert.deepEqual(f.errors,[]);
  return {initial,sections};
 } finally {await f.context.close();}
}
(async()=>{
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const origin='http://127.0.0.1:'+server.address().port;
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
   if(base){
     const result={base:[],candidate:[]};
     for(const baseline of [true,false,false,true,true,false]){
       const run=await measure(browser,origin,baseline);result[baseline?'base':'candidate'].push(run);console.log('METRIC '+(baseline?'base':'candidate')+' '+JSON.stringify(run));
     }
     function median(xs){return xs.slice().sort((a,b)=>a-b)[Math.floor(xs.length/2)];}
     const summary={};
     for(const which of ['base','candidate']){
       const runs=result[which];summary[which]={initial:Object.fromEntries(['requests','raw','gzip','reveal','dcl','api'].map(k=>[k,median(runs.map(r=>r.initial[k]))])),sections:Object.fromEntries(Object.keys(expected).map(k=>[k,Object.fromEntries(['ms','requests','raw','gzip'].map(v=>[v,median(runs.map(r=>r.sections[k][v]))]))]))};
     }
     assert.ok(summary.candidate.initial.gzip<summary.base.initial.gzip);
     assert.equal(summary.candidate.initial.requests,summary.base.initial.requests);
     console.log('MEDIANS '+JSON.stringify(summary));
   }
   // A missing navigation script must never hide the inline tab grid.
   const broken=await begin(browser,origin,{malformed:'/miniapp/next.js',width:320});
   try{
     assert.equal(await broken.page.locator('#np-next-menu-button').count(),0);
     assert.equal(await broken.page.locator('.tab[data-tab="help"]').isVisible(),true,'fallback tab grid is missing');
     await broken.page.locator('.tab[data-tab="help"]').click();
     await broken.page.locator('#help-search').waitFor({state:'visible'});
     await broken.page.locator('.tab[data-tab="today"]').click();
     assert.equal(await broken.page.evaluate(()=>document.body.dataset.npView),'today');
     assert.ok(await broken.page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
     assert.deepEqual(broken.errors,[]);
   }finally{await broken.context.close();}
   if(process.env.NPCORE_NAV_FALLBACK_ONLY==='1'){console.log('NAV_FALLBACK_BROWSER_OK');return;}
   for(const [tab,width] of [['help',320],['qa',360],['watch',400],['words',768],['storage',320]]){
     const f=await begin(browser,origin,{tab,width});
     try{
       await f.page.locator(expected[tab]).first().waitFor({state:'visible'});
       assert.equal(await f.page.evaluate(()=>document.body.dataset.npView),tab);
       assert.equal(f.requests.filter(x=>cold.test(x.path)).length,1);
       assert.equal(f.requests.find(x=>cold.test(x.path)).path,assetFor[tab]);
       assert.ok(await f.page.evaluate(()=>window.__revealed<8000&&document.documentElement.scrollWidth<=innerWidth+1));
       assert.deepEqual(f.errors,[]);
       // Switch to Today and return through the real menu; same script instance.
       await f.page.evaluate(()=>showTab('today'));await go(f,tab);
       assert.equal(f.requests.filter(x=>cold.test(x.path)).length,1);
     }finally{await f.context.close();}
   }
   const f=await begin(browser,origin,{malformed:'/miniapp/watch.js'});
   try{
     await f.page.locator('#np-next-menu-button').click();
     await f.page.locator('.tab[data-tab="watch"]').click();
     const retry=f.page.getByRole('button',{name:'Повторить загрузку'});
     await retry.waitFor();await retry.click();await f.page.locator('#wt-url').waitFor();
     assert.equal(f.requests.filter(x=>x.path==='/miniapp/watch.js').length,2);
     await f.page.locator('#wt-url').fill('https://example.test/synthetic');
     await f.page.evaluate(()=>NPWorkspace.captureAll());
     await f.page.evaluate(()=>showTab('today'));
     await go(f,'watch');
     assert.equal(await f.page.locator('#wt-url').inputValue(),'https://example.test/synthetic');
     assert.deepEqual(f.errors,[]);
   }finally{await f.context.close();}
   console.log('COLD_BROWSER_OK');
 }finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(err=>{console.error(err);server.close();process.exitCode=1;});
