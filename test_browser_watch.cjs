const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');
const parser = fs.readFileSync(__dirname + '/ozon-extension/parser.js', 'utf8');
const background = fs.readFileSync(__dirname + '/ozon-extension/background.js', 'utf8');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const url = 'https://www.ozon.ru/product/my-product-1658345589/';
const prices = '<div data-widget="webPrice"><div><span>2 589 ₽</span><span>С банками <b>Ozon</b></span></div><div><span>2 874 ₽</span><s>9 059 ₽</s><span>С другими банками</span></div></div>';
function page(body) {
  const d = new JSDOM('<h1>Мой товар</h1>' + body, {url, runScripts:'outside-only'});
  d.window.eval(parser); return d;
}
test('separates the two screenshot prices and ignores crossed-out and recommendation prices', () => {
  const d = page('<aside><span>от 2072 ₽</span></aside>' + prices);
  try {
    const v = d.window.NPCoreOzon.capture(d.window.document, url);
    assert.equal(v.regular,2874); assert.equal(v.card,2589);
    assert.equal(v.product_id,'1658345589'); assert.equal(v.title,'Мой товар');
  } finally {d.window.close();}
});
test('handles split currency spans, decimal roubles and alternate card labels', () => {
  const d = page('<div data-widget="webPrice"><div><span><b>1 299,50</b> ₽</span><span>С Ozon Картой</span></div><div><span>1 400.25 RUB</span><span>Без Ozon Карты</span></div></div>');
  try {const v = d.window.NPCoreOzon.capture(d.window.document,url);assert.equal(v.card,1299.5);assert.equal(v.regular,1400.25);}
  finally {d.window.close();}
});
test('ambiguous, hidden and unavailable prices never fall back to other price types', () => {
  const d = page(prices + '<div data-widget="webPrice"><div><span>2 999 ₽</span>С другими банками</div><div hidden><span>1 000 ₽</span>С банками</div></div>');
  try {
    let v=d.window.NPCoreOzon.capture(d.window.document,url);assert.equal(v.regular,null);assert.equal(v.card,2589);
    d.window.document.querySelector('h1').remove();assert.equal(d.window.NPCoreOzon.capture(d.window.document,url),null);
  } finally {d.window.close();}
});
test('a full product URL is required and deceptive hosts or local addresses are rejected', () => {
  const d=page(prices);
  try {for(const bad of ['https://ozon.ru.evil.test/product/1234/','http://ozon.ru/product/1234/','https://u@ozon.ru/product/1234/','https://127.0.0.1/product/1234/','https://ozon.ru/search/'])assert.equal(d.window.NPCoreOzon.productId(bad),null);}
  finally {d.window.close();}
});
test('CSS-hidden and CSS-struck prices are ignored', () => {
  const d=page('<div data-widget="webPrice"><div><span>2 874 ₽</span><span style="text-decoration:line-through">9 059 ₽</span>С другими банками</div><div style="display:none"><span>1 111 ₽</span>С другими банками</div></div>');
  try {assert.equal(d.window.NPCoreOzon.capture(d.window.document,url).regular,2874);}
  finally {d.window.close();}
});

function worker(saved = {}) {
  const listeners={}, store={server:'https://miniapp.test',token:'token',...saved}, requests=[], tabs=[], removed=[];
  const item={id:1,url,product_id:'1658345589',price_kind:'regular',last_check:0,browser_requested_at:0,due:true};
  const on = name => ({addListener: fn => {listeners[name]=fn;}});
  const chrome={storage:{local:{
    setAccessLevel:async value=>{store.accessLevel=value.accessLevel;},
    get:async keys=>Object.fromEntries(keys.filter(k=>k in store).map(k=>[k,structuredClone(store[k])])),
    set:async values=>Object.assign(store,structuredClone(values)),
    remove:async keys=>{for(const k of [].concat(keys))delete store[k];}
  }},runtime:{getURL:path=>'chrome-extension://test/'+path,getPlatformInfo:async()=>({os:saved.__platform||'linux'}),onStartup:on('startup'),onInstalled:on('installed'),onMessage:on('message'),openOptionsPage:async()=>{}},
  action:{onClicked:on('clicked')},alarms:{get:async()=>null,create:async()=>{},onAlarm:on('alarm')},
  tabs:{create:async args=>{const id=tabs.length+10;tabs.push({...args,id});return{id};},remove:async id=>removed.push(id),onRemoved:on('removed')}};
  let failures={};
  const context=vm.createContext({chrome,URL,Date,Number,Object,String,Promise,JSON,Error,AbortSignal,
    importScripts:()=>vm.runInContext(parser,context),fetch:async(u,opt)=>{
      requests.push({url:u,options:opt});
      const path=u.split('/').at(-1),status=failures[path]||200;
      if(status!==200)return {ok:false,status};
      if(path==='feed')return {ok:true,json:async()=>({ok:true,items:[structuredClone(item)]})};
      if(path==='observe'){item.due=false;return {ok:true,json:async()=>({ok:true})};}
      return {ok:true,json:async()=>({ok:true,token:'newtoken'})};
    }});
  vm.runInContext(background,context);
  const send=(message,sender={url:'chrome-extension://test/options.html'})=>new Promise(resolve=>listeners.message(message,sender,resolve));
  return {store,item,tabs,removed,requests,send,failures,listeners};
}
test('worker opens one inactive tab, reports only the selected price and closes only its own tab',async()=>{
  const w=worker();await w.send({type:'sync'});assert.equal(w.tabs.length,1);assert.equal(w.tabs[0].active,false);
  assert.equal(w.store.accessLevel,'TRUSTED_CONTEXTS');
  await w.send({type:'sync'});assert.equal(w.tabs.length,1);
  const result=await w.send({type:'capture',value:{product_id:'1658345589',title:'Мой товар',regular:2874,card:2589}},{tab:{id:10},frameId:0,url});
  assert.equal(result.ok,true);assert.deepEqual(w.removed,[10]);
  const req=w.requests.find(r=>r.url.endsWith('/observe')), body=JSON.parse(req.options.body);
  assert.equal(body.price,2874);assert.equal(body.price_kind,'regular');assert.equal(body.card,undefined);
  assert.equal(req.options.credentials,'omit');assert.equal(req.options.redirect,'error');
  assert.equal(req.options.headers.Authorization,'Bearer token');assert.deepEqual(w.store.jobs,{});
});
test('content scripts cannot read tokens, pair devices, sync or submit an unrelated product',async()=>{
  const w=worker();await w.send({type:'sync'});
  const sender={tab:{id:10},frameId:0,url};
  for(const type of ['status','connect','sync','disconnect'])assert.equal((await w.send({type},sender)).ok,false);
  assert.equal((await w.send({type:'capture',value:{product_id:'1234',title:'Другой'}},sender)).ok,false);
  assert.equal((await w.send({type:'capture',value:null},{...sender,frameId:1})).ok,false);
  assert.equal((await w.send({type:'capture',value:null},{...sender,url:'https://evil.test/product/1658345589/'})).ok,false);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,0);
});
test('missing selected price reports an error without substituting the card price',async()=>{
  const w=worker();await w.send({type:'sync'});
  await w.send({type:'capture',value:{product_id:'1658345589',title:'Товар',regular:null,card:2589}},{tab:{id:10},frameId:0,url});
  const body=JSON.parse(w.requests.find(r=>r.url.endsWith('/observe')).options.body);
  assert.ok(body.error);assert.equal(body.price,undefined);assert.deepEqual(w.removed,[10]);
});
test('failed delivery backs off instead of reopening tabs in a loop',async()=>{
  const w=worker();await w.send({type:'sync'});w.failures.observe=500;
  await w.send({type:'capture',value:{product_id:'1658345589',title:'Товар',regular:2874}},{tab:{id:10},frameId:0,url});
  await w.send({type:'sync'});assert.equal(w.tabs.length,1);assert.ok(w.store.retryAfter>Date.now());
});
test('revoked tokens stop background polling',async()=>{
  const w=worker();w.failures.feed=403;await w.send({type:'sync'});assert.equal(w.store.token,undefined);assert.equal(w.tabs.length,0);
});
test('persisted in-flight jobs survive worker restart and expired jobs are cleaned',async()=>{
  const first=worker();await first.send({type:'sync'});
  const restarted=worker(first.store);await restarted.send({type:'sync'});assert.equal(restarted.tabs.length,0);
  restarted.store.jobs['10'].expires=Date.now()-1;
  await restarted.send({type:'sync'});assert.deepEqual(restarted.removed,[10]);
  assert.ok(JSON.parse(restarted.requests.find(r=>r.url.endsWith('/observe')).options.body).error);
});
test('extension permissions are limited and code is not exposed to Ozon',()=>{
  const m=JSON.parse(fs.readFileSync(__dirname+'/ozon-extension/manifest.json','utf8'));
  assert.deepEqual(m.permissions,['storage','alarms']);assert.equal(m.externally_connectable,undefined);
  assert.equal(m.web_accessible_resources,undefined);assert.equal(m.content_scripts[0].all_frames,undefined);
  assert.ok(m.content_scripts[0].matches.every(s=>s.includes('ozon.ru/product/')));
});

test('MiniApp creates Ozon watches with an explicit price type and shows queued checks correctly',async()=>{
  const d=new JSDOM('<div id="watch-list"></div><span id="watch-count"></span>',{url:'https://miniapp.test',runScripts:'outside-only'}),w=d.window;
  const requests=[],toasts=[];
  w.escHtml=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  w._qrAny=()=>false;w._keepScroll=()=>{};w.toast=t=>toasts.push(t);
  const data={ok:true,browser_supported:true,items:[],intervals:[{value:180,label:'3 ч'}],default_interval:180};
  w._cachedJson=async()=>data;
  w.fetch=async(u,o)=>{requests.push([u,JSON.parse(o.body||'{}')]);return {status:200,json:async()=>({ok:true,id:1,item:{mode:'price'},queued:u.endsWith('/check'),note:'Проверку выполнит подключённый браузер',code:'test-code'})};};
  w.eval(html.slice(html.indexOf('var _wtOpen ='),html.indexOf('// ─────── RECALL v1')));
  try {
    await w.loadWatch();const input=w.document.getElementById('wt-url');input.value=url;input.dispatchEvent(new w.Event('input'));
    const link=w.document.querySelector('#wt-browser a');let opened,prevented=false;
    assert.equal(w.wtBrowserDownload({preventDefault(){}},link),true);
    w.Telegram={WebApp:{openLink:(u)=>{opened=u;}}};
    assert.equal(w.wtBrowserDownload({preventDefault(){prevented=true;}},link),false);
    assert.equal(link.getAttribute('href'),'/api/watch/browser/extension.zip');
    assert.equal(opened,'https://miniapp.test/api/watch/browser/extension.zip');assert.ok(prevented);
    assert.equal(w.document.getElementById('wt-kind-row').hidden,false);
    w.document.getElementById('wt-kind').value='card';await w.wtAdd();
    assert.equal(requests[0][1].price_kind,'card');assert.equal(requests[0][1].url,url);
    await w.wtCheck(1);assert.equal(toasts.at(-1),'Проверку выполнит подключённый браузер');
    await w.wtBrowserCode();const secret=w.document.getElementById('wt-browser-secret');
    assert.equal(secret.type,'password');assert.equal(secret.readOnly,true);
    assert.equal(JSON.parse(secret.value).server,'https://miniapp.test');
    await w.wtBrowserRevoke();assert.equal(secret.value,'');
  }finally {w.close();}
});


test('unexpected Ozon tab closure retries once without a premature failed observation',async()=>{
  const w=worker();
  await w.send({type:'sync'});
  assert.equal(w.tabs.length,1);
  const closeResult=w.listeners.removed(10);
  await closeResult;
  assert.equal(w.tabs.length,2,'one retry opens one new background tab');
  assert.equal(w.tabs[1].active,false);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,0,
    'first unexpected close must not record failed price');
  assert.equal(w.store.jobs['10'],undefined);
  assert.equal(w.store.jobs['11'].closeRetried,true);
  assert.match(w.store.notice,/повторяю/i);
  const delivered=await w.send({type:'capture',
    value:{product_id:'1658345589',title:'Мой товар',regular:2874,card:2589}},
    {tab:{id:11},frameId:0,url});
  assert.equal(delivered.ok,true);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,1);
  assert.deepEqual(w.removed,[11]);
  assert.deepEqual(w.store.jobs,{});
});

test('second unexpected Ozon tab closure reports one actionable error and never loops',async()=>{
  const w=worker();
  await w.send({type:'sync'});
  await w.listeners.removed(10);
  await w.listeners.removed(11);
  assert.equal(w.tabs.length,2);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,1);
  const body=JSON.parse(w.requests.find(r=>r.url.endsWith('/observe')).options.body);
  assert.equal(body.price,undefined);
  assert.match(body.error,/закрылась повторно/);
  assert.deepEqual(w.store.jobs,{});
});

test('own tab closure after successful capture never causes a retry or an error',async()=>{
  const w=worker();
  await w.send({type:'sync'});
  await w.send({type:'capture',
    value:{product_id:'1658345589',title:'Мой товар',regular:2874}},
    {tab:{id:10},frameId:0,url});
  await w.listeners.removed(10);
  assert.equal(w.tabs.length,1);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,1);
  assert.equal(w.store.jobs['10'],undefined);
});


test('Yandex Android: ordinary opened Ozon tab reports due price without being closed',async()=>{
  const w=worker();
  const sender={tab:{id:44},frameId:0,url};
  const v={product_id:'1658345589',title:'Мой товар',regular:2874,card:2589};
  const result=await w.send({type:'capture',value:v},sender);
  assert.equal(result.ok,true);
  assert.equal(result.updated,1);
  assert.deepEqual(w.removed,[]);
  assert.equal(w.tabs.length,0);
  const req=w.requests.find(r=>r.url.endsWith('/observe'));
  assert.ok(req);
  const data=JSON.parse(req.options.body);
  assert.equal(data.price,2874);
  assert.equal(data.card,undefined);
  assert.equal(data.price_kind,'regular');
  assert.equal(req.options.headers.Authorization,'Bearer token');
  const second=await w.send({type:'capture',value:v},sender);
  assert.equal(second.updated,0,'not-due price does not create repeat observations');
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,1);
});

test('Yandex Android: one missing selected price keeps watch due and explains problem',async()=>{
  const w=worker();
  const sender={tab:{id:44},frameId:0,url};
  const result=await w.send({type:'capture',value:{
    product_id:'1658345589',title:'Мой товар',regular:null,card:2589}},sender);
  assert.equal(result.ok,true);
  assert.equal(result.updated,0);
  assert.equal(result.skipped,1);
  assert.equal(w.item.due,true);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,0);
  assert.match(w.store.notice,/Не нашёл выбранную цену/);
});

test('Yandex Android: missing page capture gives an actionable notice, no false failed observation',async()=>{
  const w=worker();
  const result=await w.send({type:'capture',value:null},{tab:{id:44},frameId:0,url});
  assert.equal(result.ok,true);
  assert.equal(result.skipped,1);
  assert.match(w.store.notice,/20 секунд/);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,0);
});

test('Yandex Android: no price read from unrelated or nested-frame pages',async()=>{
  const w=worker();
  const v={product_id:'1658345589',title:'Мой товар',regular:2874};
  for(const sender of [
    {tab:{id:44},frameId:1,url},
    {tab:{id:44},frameId:0,url:'https://fake-ozon.ru/product/1658345589/'},
    {tab:{id:44},frameId:0,url:'https://ozon.ru.evil.test/product/1658345589/'},
    {tab:{id:44},frameId:0,url:'https://www.ozon.ru/product/999999/'},
    {frameId:0,url}
  ]) {
    assert.equal((await w.send({type:'capture',value:v},sender)).ok,false);
  }
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,0);
});

test('Yandex Android: product links are available only from extension settings',async()=>{
  const w=worker();
  const sender={url:'chrome-extension://test/options.html'};
  const d=await w.send({type:'products'},sender);
  assert.equal(d.ok,true);
  assert.equal(d.items.length,1);
  assert.deepEqual(Object.keys(d.items[0]).sort(),['due','price_kind','product_id','url']);
  assert.equal(d.items[0].url,url);
  assert.equal((await w.send({type:'products'},{tab:{id:2},frameId:0,url})).ok,false);
  assert.equal((await w.send({type:'products'},{url:'https://evil.test/options.html'})).ok,false);
});

test('Yandex Android: content script accepts a stable single price after 5 seconds',async()=>{
  const d=page('<div data-widget="webPrice"><div><span>2 874 ₽</span><span>С другими банками</span></div></div>');
  const script=fs.readFileSync(__dirname+'/ozon-extension/content.js','utf8');
  try {
    let ticker, active=true;
    const sent=[];
    d.window.setInterval=fn=>{ticker=fn;return 1;};
    d.window.clearInterval=()=>{active=false;};
    d.window.chrome={runtime:{sendMessage:async msg=>sent.push(msg)}};
    d.window.eval(script);
    assert.equal(typeof ticker,'function');
    for(let i=0;i<12;i++)if(active)ticker();
    assert.equal(sent.length,1);
    assert.equal(sent[0].type,'capture');
    assert.equal(sent[0].value.regular,2874);
    assert.equal(sent[0].value.card,null);
  } finally {d.window.close();}
});


test('Yandex Android does not create fragile background tabs and keeps queued check',async()=>{
  const w=worker({__platform:'android'});
  await w.send({type:'sync'});
  assert.equal(w.tabs.length,0,'Android uses manually opened regular Ozon tabs');
  assert.equal(w.item.due,true,'scheduled job remains due until a user opens Ozon');
  assert.match(w.store.notice,/На телефоне/);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,0);
  await w.send({type:'capture',value:{
    product_id:'1658345589',title:'Мой товар',regular:2874}},
    {tab:{id:44},frameId:0,url});
  assert.equal(w.item.due,false);
  assert.equal(w.requests.filter(r=>r.url.endsWith('/observe')).length,1);
  assert.deepEqual(w.removed,[]);
});


test('MiniApp watch setup distinguishes connected browser from recently active browser',()=>{
  const d=new JSDOM('<div id="watch-list"></div><span id="watch-count"></span>',
    {url:'https://miniapp.test',runScripts:'outside-only'});
  const w=d.window;
  w.escHtml=x=>String(x ?? '');
  w._qrAny=()=>false;
  w._keepScroll=()=>{};
  w.eval(html.slice(html.indexOf('var _wtOpen ='),html.indexOf('// ─────── RECALL v1')));
  try{
    const box=w.document.getElementById('watch-list');
    const base={browser_supported:true,items:[],intervals:[{value:180,label:'3 ч'}],default_interval:180};
    w._wtRender(box,{...base,browser_status:{connected:true,last_seen:Date.now()/1000-50}});
    assert.match(box.textContent,/Браузер на связи/);
    assert.match(box.textContent,/Яндекс Браузер Android/);
    w._wtRender(box,{...base,browser_status:{connected:true,last_seen:Date.now()/1000-600}});
    assert.match(box.textContent,/не на связи/);
    w._wtRender(box,{...base,browser_status:{connected:false,last_seen:0}});
    assert.match(box.textContent,/Браузер не подключён/);
  }finally{d.window.close();}
});
