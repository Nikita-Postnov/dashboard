'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(__dirname+'/miniapp.html','utf8');
const js = fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const source = js.slice(js.indexOf('/* Internet memes: one online results page'));

function setup(handler, options={}) {
  const dom = new JSDOM('<!doctype html><body>'
    +'<input id="memes-search"><select id="memes-kind"><option value="image">Картинки</option></select>'
    +'<button id="memes-refresh"></button><div id="memes-gallery"></div>'
    +'<span id="memes-count"></span><span id="memes-page"></span>'
    +'<button id="memes-prev"></button><button id="memes-next"></button>'
    +'<div id="memes-status"></div></body>',
    {url:'https://miniapp.test',runScripts:'outside-only'});
  const w=dom.window;
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:options.uid ?? 111}}}};
  for(const [key,value] of Object.entries(options.storage || {}))w.localStorage.setItem(key,value);
  w.fetch=async url=>({
    ok:true,
    json:async()=>({ok:true,items:handler(new URL(url,'https://miniapp.test').searchParams)})
  });
  w.eval(source);
  return {w,M:w.NPMemes,storage:()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>w.localStorage.key(i)).map(key=>[key,w.localStorage.getItem(key)])),close:()=>{w.NPMemes.leave();w.close();}};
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


// Постнов Никита
// Возврат на вкладку должен показывать новую подборку, а не первую страницу снова.
test('каждый новый вход во вкладку автоматически получает ещё не просмотренные мемы',async()=>{
  const pages=[];
  const f=setup(params=>{
    const page=Number(params.get('page'));
    pages.push(page);
    if(page===1)return[item(1),item(2)];
    if(page===2)return[item(1),item(2)];
    if(page===3)return[item(2),item(3)];
    return[item(4)];
  });
  try{
    await f.w.loadMemes();
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['1','2']);
    f.M.leave();
    assert.equal(f.M.items.length,0);
    assert.equal(f.M.seen.has('1'),true);
    await f.w.loadMemes();
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['3']);
    assert.deepEqual(pages,[1,2,3]);
    f.M.leave();
    await f.w.loadMemes();
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['4']);
    assert.deepEqual(pages,[1,2,3,4]);
  }finally{f.close();}
});

// Постнов Никита
// При изменении запроса история поиска сбрасывается без сохранения медиа на устройство.
test('смена запроса начинает новую подборку с первой страницы',async()=>{
  const queries=[];
  const f=setup(params=>{
    queries.push([params.get('q'),Number(params.get('page'))]);
    return params.get('q')==='новые'?[item(11)]:[item(1)];
  });
  try {
    await f.w.loadMemes();
    f.M.leave();
    f.w.document.getElementById('memes-search').value='новые';
    f.M.changed();
    assert.equal(f.M.seen.size,0);
    await f.w.loadMemes();
    assert.deepEqual(queries,[['смешные мемы',1],['новые',1]]);
    assert.deepEqual(Array.from(f.M.items,x=>x.id),['11']);
  }finally{f.close();}
});

// Постнов Никита
// Не показываем уже просмотренные результаты при исчерпании доступных страниц.
test('после десятой страницы автоматическая подборка переходит к новому поисковому варианту',async()=>{
  const seen=[];
  const f=setup(params=>{
    seen.push([params.get('q'),Number(params.get('page'))]);
    return[item(seen.length)];
  });
  try{
    for(let i=0;i<11;i++){await f.w.loadMemes();f.M.leave();}
    assert.equal(seen.length,11);
    assert.equal(seen[0][1],1);
    assert.equal(seen[9][1],10);
    assert.equal(seen[10][1],1);
    assert.notEqual(seen[0][0],seen[10][0]);
  }finally{f.close();}
});


// Постнов Никита
// Идентификаторы просмотренных мемов и курсор переживают новое создание MiniApp.
test('повторный запуск MiniApp не возвращает уже увиденные мемы',async()=>{
  const pages=[];
  const backend=params=>{
    pages.push(Number(params.get('page')));
    const page=Number(params.get('page'));
    return page===1?[item(1),item(2)]:page===2?[item(1),item(2)]:[item(3)];
  };
  const first=setup(backend);
  await first.w.loadMemes();
  const storage=first.storage();
  assert.equal(Object.keys(storage).length,1);
  assert.doesNotMatch(JSON.stringify(storage),/https:\/\/example\.org/);
  first.close();
  const reopened=setup(backend,{storage});
  try{
    await reopened.w.loadMemes();
    assert.deepEqual(pages,[1,2,3]);
    assert.deepEqual(Array.from(reopened.M.items,x=>x.id),['3']);
    assert.equal(reopened.M.autoCursor,3);
  }finally{reopened.close();}
});

// Постнов Никита
// Постоянная одинаковая выдача не должна повторяться на экране после нового входа.
test('если поисковик отдаёт те же мемы, показывается отсутствие новинок',async()=>{
  const f=setup(()=>[item(1)]);
  try{
    await f.w.loadMemes();f.M.leave();
    await f.w.loadMemes();
    assert.equal(f.M.items.length,0);
    assert.match(f.w.document.getElementById('memes-status').textContent,/не нашёл новых мемов/);
    assert.equal(f.M.autoCursor,6);
  }finally{f.close();}
});

test('просмотренные мемы из одного аккаунта не попадают в другой',async()=>{
  const first=setup(()=>[item(1)],{uid:111});
  await first.w.loadMemes();
  const storage=first.storage();first.close();
  const second=setup(()=>[item(1)],{uid:222,storage});
  try{
    await second.w.loadMemes();
    assert.deepEqual(Array.from(second.M.items,x=>x.id),['1']);
    assert.equal(second.M.autoCursor,1);
    assert.ok(Object.keys(second.storage()).some(key=>key.includes(':222')));
  }finally{second.close();}
});

test('смена пользовательского запроса очищает историю и начинает поиск заново',async()=>{
  const urls=[];
  const f=setup(params=>{urls.push([params.get('q'),Number(params.get('page'))]);return[item(1)];});
  try{
    await f.w.loadMemes();f.M.leave();
    f.w.document.getElementById('memes-search').value='новый запрос';
    f.M.changed();
    await f.w.loadMemes();
    assert.deepEqual(urls,[['смешные мемы',1],['новый запрос',1]]);
    assert.equal(f.M.autoCursor,1);
  }finally{f.close();}
});
