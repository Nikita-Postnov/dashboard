const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
function fixture(order=[3,2,1]){
 const dom=new JSDOM('<div id="shared-list"></div><span id="shared-count"></span>',{url:'https://miniapp.test',runScripts:'dangerously'});
 const w=dom.window,requests=[],toasts=[];let ids=order.slice(),opens=0,reply=null;
 w._shOpen=null;w._shStartPoll=()=>{};w._keepScroll=()=>{};w.escHtml=s=>s;w.toast=s=>toasts.push(s);
 w.shOpen=()=>{opens++;};
 w._cachedJson=async()=>({ok:true,lists:ids.map(id=>({id,title:'Список '+id,kind:'shop',total:2,open:1,members:[]})),invites:[]});
 w.fetch=async(url,opt)=>{requests.push([url,JSON.parse(opt.body)]);if(reply)return reply;ids=JSON.parse(opt.body).ids;return new Response('{"ok":true}');};
 const start=html.indexOf('var _shTimer ='),end=html.indexOf('window.shCreate =',start);assert.ok(start>0&&end>start);
 w.eval(html.slice(start,end));
 return{w,dom,requests,toasts,opens:()=>opens,order:()=>ids,fail:()=>{reply=new Response('{"ok":false,"error":"Списки изменились"}',{status:409});}};
}
test('actual arrow click reorders and does not open a list; refresh and new session retain it',async()=>{
 const f=fixture();try{
  await f.w.loadShared();const cards=f.w.document.querySelectorAll('.sh-card');
  assert.equal(cards[0].querySelector('button').disabled,true);
  cards[1].querySelector('button').click();await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(f.requests,[['/api/shared/order',{ids:[2,3,1],expected:[3,2,1]}]]);
  assert.equal(f.opens(),0);assert.match(f.w.document.querySelector('.sh-card').textContent,/Список 2/);
  await f.w.loadShared();assert.match(f.w.document.querySelector('.sh-card').textContent,/Список 2/);
  const next=fixture(f.order());try{await next.w.loadShared();assert.match(next.w.document.querySelector('.sh-card').textContent,/Список 2/);}finally{next.dom.window.close();}
 }finally{f.dom.window.close();}
});
test('stale/conflicting order is not shown as saved, and boundaries make no writes',async()=>{
 const f=fixture();try{
  await f.w.loadShared();await f.w.shMoveList(3,-1);await f.w.shMoveList(1,1);assert.equal(f.requests.length,0);
  f.fail();await f.w.shMoveList(2,-1);assert.deepEqual(f.order(),[3,2,1]);assert.deepEqual(f.toasts,['Списки изменились']);
  assert.match(f.w.document.querySelector('.sh-card').textContent,/Список 3/);
 }finally{f.dom.window.close();}
});
test('ordinary attachment OCR gets a full recognition timeout instead of the generic 30 seconds',async()=>{
 const dom=new JSDOM('',{url:'https://miniapp.test',runScripts:'dangerously'}),w=dom.window;
 try{
  const timers=[];w.setTimeout=(fn,ms)=>{timers.push(ms);return 1;};w.clearTimeout=()=>{};
  w.fetch=async()=>new Response('{"ok":true,"text":"Текст документа"}');
  const source=fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
  const start=source.indexOf('  async function request('),end=source.indexOf('  function stamp(',start);
  w.eval(source.slice(start,end)+';window.request=request;');
  await w.request('/api/records/note/1/attachments/abc/text',{method:'POST'});
  await w.request('/api/records/note/1/links',{method:'POST'});
  assert.deepEqual(timers,[300000,30000]);
 }finally{w.close();}
});
