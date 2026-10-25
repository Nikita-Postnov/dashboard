'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(__dirname+'/miniapp.html','utf8');
const js = fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const source = js.slice(js.indexOf('/* Internet memes: one online results page'));

function setup(handler) {
  const dom = new JSDOM('<!doctype html><body>'
    +'<input id="memes-search"><select id="memes-kind"><option value="image">Картинки</option></select>'
    +'<button id="memes-refresh"></button><div id="memes-gallery"></div>'
    +'<span id="memes-count"></span><span id="memes-page"></span>'
    +'<button id="memes-prev"></button><button id="memes-next"></button>'
    +'<div id="memes-status"></div></body>',
    {url:'https://miniapp.test',runScripts:'outside-only'});
  const w=dom.window;
  w.fetch=async url=>({
    ok:true,
    json:async()=>({ok:true,items:handler(new URL(url,'https://miniapp.test').searchParams)})
  });
  w.eval(source);
  return {w,M:w.NPMemes,close:()=>{w.NPMemes.leave();w.close();}};
}

const item = id=>({id:String(id),kind:'image',title:'Мем '+id,
  url:'https://example.org/'+id+'.jpg',token:'token'});

test('кнопка обновления присутствует во вкладке',()=>{
  assert.match(html,/id="memes-refresh"[^>]+NPMemes\.refresh\(\)/);
});

test('обновление показывает следующий набор и пропускает повторы',async()=>{
  const pages=[];
  const f=setup(params=>{
    const page=Number(params.get('page'));pages.push(page);
    if(page===1)return[item(1),item(2)];
    if(page===2)return[item(1),item(2)];
    return[item(2),item(3)];
  });
  try {
    await f.M.search(1);
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['1','2']);
    await f.M.refresh();
    assert.deepEqual(pages,[1,2,3]);
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['3']);
    assert.equal(f.M.page,3);
  }finally{f.close();}
});

test('при отсутствии новых результатов прежняя подборка сохраняется',async()=>{
  const f=setup(()=>[item(1)]);
  try {
    await f.M.search(1);
    await f.M.refresh();
    assert.equal(f.M.items[0].id,'1');
    assert.equal(f.M.refreshExhausted,true);
    assert.equal(f.w.document.getElementById('memes-refresh').disabled,true);
    assert.match(f.w.document.getElementById('memes-status').textContent,/Новых мемов больше нет/);
  }finally{f.close();}
});

// Постнов Никита
// Кнопка «Дальше» должна пропускать уже просмотренные мемы.

// Постнов Никита
// Следующая страница не должна повторять просмотренные мемы.
test('следующая страница пропускает повторы',async()=>{
  assert.match(
    html,
    /id="memes-next"[^>]+NPMemes\.search\(NPMemes\.page\+1,true\)/
  );

  const pages=[];
  const f=setup(params=>{
    const page=Number(params.get('page'));
    pages.push(page);
    if(page===1)return [item(1),item(2)];
    if(page===2)return [item(1),item(2)];
    return [item(2),item(3)];
  });

  try {
    await f.M.search(1);
    await f.M.search(f.M.page+1,true);

    assert.deepEqual(pages,[1,2,3]);
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['3']);
    assert.equal(f.M.page,3);
  }finally{f.close();}
});
