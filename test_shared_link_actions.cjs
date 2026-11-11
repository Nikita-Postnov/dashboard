'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const test=require('node:test');
const {JSDOM}=require('jsdom');

const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const start=html.indexOf('// SHARED-LINK-ACTIONS:START');
const end=html.indexOf('// SHARED-LINK-ACTIONS:END',start);
assert.ok(start>0 && end>start);
const script=html.slice(start,end);

function fixture({links=[],confirm=true,lookupFails=false,done=false,kind='shop',summary=null}={}){
  const dom=new JSDOM('<!doctype html><body></body>',{url:'https://miniapp.test/',runScripts:'outside-only'});
  const w=dom.window,calls=[],requests=[],toasts=[],prompts=[],refreshes=[];
  const item={id:12,text:'Купить корм',done};
  w._shCurrentDetail={id:7,kind,items:[item]};
  w._shOpen=7;
  w.toast=message=>toasts.push(message);
  w._shLoadList=async value=>{refreshes.push(value);};
  w.NPRecords={summaryDrop:()=>{},loadSummary:()=>Promise.resolve()};
  w.confirm=message=>{prompts.push(message);return confirm;};
  w.fetch=async(url,opts={})=>{
    requests.push(url);
    if(lookupFails)throw Error('Сеть недоступна');
    let response;
    if(url==='/api/records/shared_item/12/links')response={ok:true,items:links};
    else if(url==='/api/records/link-summary')response={ok:true,items:summary||{}};
    else throw Error('Unexpected fetch '+url);
    return {ok:true,status:200,json:async()=>response};
  };
  w._shPost=async(url,method,body)=>{
    calls.push({url,method,body});
    if(url==='/api/shared/items/12'&&method==='PATCH'){
      if(item.done===body.done)return{ok:true,changed:false};
      item.done=body.done;
      return{ok:true,changed:true};
    }
    if(url==='/api/shared/items/12'&&method==='DELETE')return{ok:true};
    if(url==='/api/shared/7/clear_done')return{ok:true,count:1};
    if(/^\/api\/reminders\/\d+\/done$/.test(url))return{ok:true};
    throw Error('Unexpected mutation '+url);
  };
  w.eval('var _shOpen=window._shOpen;var _shPost=window._shPost;var _shLoadList=window._shLoadList;var toast=window.toast;');
  w.eval(script);
  return {dom,w,calls,requests,toasts,prompts,refreshes,item};
}
const once={type:'reminder',id:51,text:'Напомнить купить корм',kind:'once',status:'active'};
const repeat={type:'reminder',id:52,text:'Повторять покупку',kind:'weekly',status:'active'};
const note={type:'note',id:44,text:'Моя заметка'};

test('on successful completion, offers only active one-off reminders and never deletes records',async()=>{
  const f=fixture({links:[once,repeat,note]});
  try{
    await f.w.shDone(12,true);
    assert.equal(f.item.done,true);
    assert.equal(f.prompts.length,1);
    assert.match(f.prompts[0],/Завершить связанное разовое напоминание/);
    assert.deepEqual(f.calls.filter(c=>c.url.startsWith('/api/reminders/')).map(c=>c.url),['/api/reminders/51/done']);
    assert.equal(f.calls.some(c=>c.method==='DELETE'),false);
    assert.equal(f.refreshes.length,1);
    assert.ok(f.toasts.some(t=>t.includes('Завершено напоминаний: 1')));
  }finally{f.dom.window.close();}
});

test('declining completion leaves reminder alone while preserving completed item',async()=>{
  const f=fixture({links:[once],confirm:false});
  try{
    await f.w.shDone(12,true);
    assert.equal(f.item.done,true);
    assert.equal(f.prompts.length,1);
    assert.deepEqual(f.calls.map(c=>c.url),['/api/shared/items/12']);
  }finally{f.dom.window.close();}
});

test('reversing a checked item and unchanged status do not prompt or modify reminders',async()=>{
  const f=fixture({links:[once],done:true});
  try{
    await f.w.shDone(12,true);
    await f.w.shDone(12,false);
    assert.equal(f.prompts.length,0);
    assert.equal(f.requests.length,0);
    assert.equal(f.calls.filter(c=>c.url.startsWith('/api/reminders/')).length,0);
  }finally{f.dom.window.close();}
});

test('recurring, paused and note links are never completed automatically',async()=>{
  const f=fixture({links:[repeat,{...once,id:53,status:'paused'},note]});
  try{
    await f.w.shDone(12,true);
    assert.equal(f.prompts.length,0);
    assert.equal(f.calls.filter(c=>c.url.startsWith('/api/reminders/')).length,0);
  }finally{f.dom.window.close();}
});

test('link lookup failure after completing item does not roll back item or complete reminders',async()=>{
  const f=fixture({links:[once],lookupFails:true});
  try{
    await f.w.shDone(12,true);
    assert.equal(f.item.done,true);
    assert.equal(f.prompts.length,0);
    assert.deepEqual(f.calls.map(c=>c.url),['/api/shared/items/12']);
    assert.match(f.toasts.join(' '),/Связи не проверены/);
  }finally{f.dom.window.close();}
});

test('deleting a linked item requires explicit confirmation and keeps associated records',async()=>{
  const declined=fixture({links:[once,note],confirm:false});
  try{
    await declined.w.shDel(12);
    assert.match(declined.prompts[0],/Остальные записи сохранятся/);
    assert.equal(declined.calls.length,0);
  }finally{declined.dom.window.close();}
  const approved=fixture({links:[once,note],confirm:true});
  try{
    await approved.w.shDel(12);
    assert.deepEqual(approved.calls.map(c=>c.url),['/api/shared/items/12']);
    assert.deepEqual(approved.calls.map(c=>c.method),['DELETE']);
    assert.equal(approved.calls.some(c=>c.url.startsWith('/api/reminders/')),false);
  }finally{approved.dom.window.close();}
});

test('deleting an unlinked item needs no extra dialog, failed preflight blocks deletion',async()=>{
  const unlinked=fixture();
  try{
    await unlinked.w.shDel(12);
    assert.equal(unlinked.prompts.length,0);
    assert.equal(unlinked.calls.length,1);
  }finally{unlinked.dom.window.close();}
  const unavailable=fixture({lookupFails:true});
  try{
    await unavailable.w.shDel(12);
    assert.equal(unavailable.calls.length,0);
    assert.match(unavailable.toasts.join(' '),/Связи не проверены/);
  }finally{unavailable.dom.window.close();}
});

test('bulk removal warns for linked completed items but not unlinked items',async()=>{
  const declined=fixture({done:true,summary:{'shared_item:12':{count:2}},confirm:false});
  try{
    await declined.w.shClear(7);
    assert.equal(declined.prompts.length,1);
    assert.equal(declined.calls.length,0);
  }finally{declined.dom.window.close();}
  const approved=fixture({done:true,summary:{'shared_item:12':{count:2}},confirm:true});
  try{
    await approved.w.shClear(7);
    assert.equal(approved.calls.length,1);
    assert.equal(approved.calls[0].url,'/api/shared/7/clear_done');
  }finally{approved.dom.window.close();}
  const unlinked=fixture({done:true});
  try{
    await unlinked.w.shClear(7);
    assert.equal(unlinked.prompts.length,0);
    assert.equal(unlinked.calls.length,1);
  }finally{unlinked.dom.window.close();}
});

test('bulk removal fails closed if link summary cannot be checked',async()=>{
  const f=fixture({done:true,lookupFails:true});
  try{
    await f.w.shClear(7);
    assert.equal(f.calls.length,0);
    assert.match(f.toasts.join(' '),/Связи не проверены/);
  }finally{f.dom.window.close();}
});

test('Today widget uses same one-off completion offer after a confirmed item change',async()=>{
  const f=fixture({links:[once,repeat]});
  try{
    const w=f.w;
    w.currentTab='today';
    w._shRev=-1;
    w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
    Object.defineProperty(w.document,'hidden',{value:false,configurable:true});
    w.escHtml=value=>String(value).replace(/[&<>"']/g,ch=>({
      '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
    }[ch]));
    w.document.body.insertAdjacentHTML('beforeend',
      '<div id="shared-widget-primary"><strong id="shared-widget-title"></strong>'
      +'<div id="shared-widget-items"></div><p id="shared-widget-members"></p></div>'
      +'<select id="shared-widget-select"></select><button id="shared-widget-add"></button>'
      +'<button id="shared-widget-open"></button><button id="shared-widget-remove"></button>'
      +'<div id="shared-widget-extra"></div><p id="shared-widget-status"></p>');
    const previousFetch=w.fetch;
    w.fetch=async(url,opts={})=>{
      if(url==='/api/shared')return{ok:true,json:async()=>({
        ok:true,lists:[{id:7,title:'Общий список',members:[]}]
      })};
      if(url.startsWith('/api/shared/7'))return{ok:true,json:async()=>({
        ok:true,id:7,rev:1,title:'Общий список',kind:'shop',items:[f.item],members:[]
      })};
      return previousFetch(url,opts);
    };
    w.eval(fs.readFileSync(__dirname+'/miniapp_today_shared_widget.js','utf8'));
    await w.loadSharedWidget(true);
    await w.shWidgetDone(12,true,7);
    assert.equal(f.prompts.length,1);
    assert.deepEqual(f.calls.filter(c=>c.url.startsWith('/api/reminders/')).map(c=>c.url),
      ['/api/reminders/51/done']);
    assert.equal(f.item.done,true);
  }finally{f.dom.window.close();}
});
