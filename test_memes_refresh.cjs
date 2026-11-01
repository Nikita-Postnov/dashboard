'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(__dirname+'/miniapp.html','utf8');
const sourceFile = fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const source = sourceFile.slice(sourceFile.indexOf('/* Internet memes: one online results page'));
const meme = id => ({
  id:String(id),kind:'image',title:'Мем '+id,
  url:'https://example.org/'+id+'.jpg',token:'test-token'
});

function setup(handler,options={}) {
  const dom=new JSDOM('<!doctype html><body>'
    +'<input id="memes-search"><select id="memes-kind"><option value="image">Картинки</option><option value="gif">GIF</option></select>'
    +'<button id="memes-refresh"></button><div id="memes-gallery"></div>'
    +'<span id="memes-count"></span><span id="memes-page"></span>'
    +'<button id="memes-prev"></button><button id="memes-next"></button>'
    +'<div id="memes-status"></div></body>',
    {url:'https://miniapp.test',runScripts:'outside-only'});
  const w=dom.window,calls=[];
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:options.uid ?? 111}}}};
  Object.entries(options.storage||{}).forEach(([key,value])=>w.localStorage.setItem(key,value));
  w.fetch=async (url,request={})=>{
    const parsed=new URL(url,'https://miniapp.test');
    const isFeed=parsed.pathname.endsWith('/feed');
    const body=isFeed?JSON.parse(request.body||'{}'):Object.fromEntries(parsed.searchParams);
    const info={path:parsed.pathname,body,method:request.method || 'GET',signal:request.signal};
    calls.push(info);
    const value=await handler(info);
    return {ok:true,json:async()=>({ok:true,items:value.items || value,page:value.page||1,exhausted:!!value.exhausted})};
  };
  w.eval(source);
  const stored=()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>w.localStorage.key(i)).map(key=>[key,w.localStorage.getItem(key)]));
  return {w,M:w.NPMemes,calls,stored,close:()=>{w.NPMemes.leave();w.close();}};
}

test('вкладка содержит кнопку обновления',()=>{
  assert.match(html,/id="memes-refresh"[^>]+NPMemes\.refresh\(\)/);
});

test('каждый вход во вкладку использует серверную ленту вместо стартового поиска',async()=>{
  let entry=0;
  const f=setup(({path,method})=>{
    assert.match(path,/\/api\/memes\/online\/feed$/);
    assert.equal(method,'POST');
    return {items:[meme(++entry)],page:entry};
  });
  try{
    await f.w.loadMemes();
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['1']);
    f.M.leave();
    await f.w.loadMemes();
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['2']);
    f.M.leave();
    await f.w.loadMemes();
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['3']);
    assert.equal(f.calls.length,3);
    assert.equal(f.M.seen.size,3);
  }finally{f.close();}
});

test('кнопка Обновить тоже запрашивает новую серверную подборку',async()=>{
  let n=0;
  const f=setup(()=>({items:[meme(++n)],page:n}));
  try{
    await f.w.loadMemes();
    await f.M.refresh();
    assert.equal(n,2);
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['2']);
  }finally{f.close();}
});

test('первый вход после перезапуска отправляет предыдущую историю на сервер',async()=>{
  let delivered=0;
  const backend=({body})=>{
    assert.ok(Array.isArray(body.seen));
    if(delivered===0){
      delivered++;
      return {items:[meme('a'.repeat(16))],page:3};
    }
    assert.deepEqual(body.seen,['a'.repeat(16)]);
    return {items:[meme('b'.repeat(16))],page:4};
  };
  const before=setup(backend);
  await before.w.loadMemes();
  const storage=before.stored();
  before.close();
  const after=setup(backend,{storage});
  try{
    await after.w.loadMemes();
    assert.deepEqual(Array.from(after.M.items,x=>x.id),['b'.repeat(16)]);
    assert.equal(after.M.seen.size,2);
    assert.doesNotMatch(JSON.stringify(after.stored()),/https:\/\/example\.org/);
  }finally{after.close();}
});

test('сервер может сообщить об отсутствии новых мемов, не показывая старые',async()=>{
  let first=true;
  const f=setup(()=>{
    if(first){first=false;return {items:[meme('a'.repeat(16))],page:1};}
    return {items:[],page:1,exhausted:true};
  });
  try{
    await f.w.loadMemes();
    f.M.leave();
    await f.w.loadMemes();
    assert.equal(f.M.items.length,0);
    assert.match(f.w.document.getElementById('memes-status').textContent,/новых мемов нет/i);
    assert.equal(f.M.refreshExhausted,true);
  }finally{f.close();}
});

test('при прямом поиске и следующей странице фильтруются ранее показанные ID',async()=>{
  const f=setup(info=>{
    assert.match(info.path,/\/search$/);
    return {items:info.body.page==='1'?[meme('1'),meme('2')]:[meme('2'),meme('3')]};
  });
  try{
    await f.M.search(1);
    await f.M.search(2,true);
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['3']);
    assert.equal(f.M.page,2);
  }finally{f.close();}
});

test('при закрытии вкладки запоздалый ответ не отображает новые карточки',async()=>{
  let resolve;
  const pending=new Promise(r=>{resolve=r;});
  const f=setup(()=>pending);
  try{
    const loading=f.w.loadMemes();
    f.M.leave();
    resolve({items:[meme('a')],page:1});
    await loading;
    assert.equal(f.M.items.length,0);
    assert.equal(f.w.document.getElementById('memes-gallery').children.length,0);
  }finally{f.close();}
});

test('история мемов не переходит в другой Telegram-аккаунт',async()=>{
  const before=setup(()=>({items:[meme('a'.repeat(16))]}),{uid:111});
  await before.w.loadMemes();
  const storage=before.stored();before.close();
  const after=setup(({body})=>{
    assert.deepEqual(body.seen,[]);
    return {items:[meme('b'.repeat(16))]};
  },{uid:222,storage});
  try{
    await after.w.loadMemes();
    assert.equal(after.M.seen.size,1);
    assert.equal(after.M.items[0].id,'b'.repeat(16));
  }finally{after.close();}
});

test('смена запроса передаёт новый текст серверу и сбрасывает локальную историю',async()=>{
  const requests=[];
  const f=setup(({body})=>{
    requests.push(body);
    return {items:[meme('a'.repeat(16))]};
  });
  try{
    await f.w.loadMemes();
    f.M.leave();
    f.w.document.getElementById('memes-search').value='кошачьи мемы';
    f.M.changed();
    await f.w.loadMemes();
    assert.equal(requests[1].q,'кошачьи мемы');
    assert.deepEqual(requests[1].seen,[]);
  }finally{f.close();}
});


test('после обновления MiniApp используется версионированный скрипт мемов',()=>{
  const marker=html.match(/WORKSPACE-ASSETS:([a-f0-9]{64})/);
  assert.ok(marker,'Нет контрольного отпечатка ресурсов');
  assert.ok(html.includes('/miniapp/records.js?v='+marker[1].slice(0,16)),
    'URL скрипта должен меняться вместе с отпечатком ресурсов');
});
