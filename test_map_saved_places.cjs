const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html','utf8');
const a = html.indexOf('async function _placesLoad() {');
const b = html.indexOf('window.mapSave = async function (i) {',a);
assert.ok(a >= 0 && b > a);
const code = html.slice(a,b);

function setup(handler) {
  const dom = new JSDOM('<div id="map-panel"></div>',{
    url:'https://npcore.test',
    runScripts:'outside-only'
  });
  const w = dom.window;
  w.fetch = handler;
  w.confirm = () => true;
  w.eval(`
    window.shown=[];
    function _mapAdd(lat,lon,name) {
      window.shown.push({lat,lon,name});
    }
    ${code}
  `);
  return {dom,w};
}

test('сохранённые места видны без привязки к положению карты',async()=>{
  const f=setup(async()=>({
    ok:true,
    json:async()=>({items:[
      {name:'Дом',lat:55.7,lon:37.6},
      {name:'Сонечка',lat:55.8,lon:37.7}
    ]})
  }));
  try {
    await f.w._placesLoad();
    const box=f.w.document.getElementById('map-saved');
    assert.match(box.textContent,/Дом/);
    assert.match(box.textContent,/Сонечка/);
    assert.equal(
      [...box.querySelectorAll('button')]
        .filter(b=>b.textContent==='Удалить').length,2
    );
    [...box.querySelectorAll('button')]
      .find(b=>b.textContent==='Показать').click();
    assert.equal(f.w.shown[0].name,'Дом');
  }finally{f.dom.window.close();}
});

test('отмена удаления не отправляет запрос',async()=>{
  const calls=[];
  const f=setup(async(url,options)=>{
    calls.push({url,options});
    return {ok:true,json:async()=>({items:[]})};
  });
  try {
    f.w.confirm=()=>false;
    await f.w.placeDel('Дом');
    assert.equal(calls.length,0);
  }finally{f.dom.window.close();}
});

test('удаление затрагивает только выбранное название',async()=>{
  const calls=[];
  const f=setup(async(url,options)=>{
    calls.push({url,options});
    return {
      ok:true,
      json:async()=>options?.method==='DELETE'
        ? {ok:true}
        : {items:[{name:'Сонечка',lat:55.8,lon:37.7}]}
    };
  });
  try {
    await f.w.placeDel('Дом');
    assert.equal(calls[0].url,'/api/map/places/%D0%94%D0%BE%D0%BC');
    assert.equal(calls[0].options.method,'DELETE');
    assert.match(
      f.w.document.getElementById('map-saved').textContent,/Сонечка/
    );
  }finally{f.dom.window.close();}
});

test('ошибка загрузки отображается',async()=>{
  const f=setup(async()=>({ok:false,status:503}));
  try {
    await f.w._placesLoad();
    assert.match(
      f.w.document.getElementById('map-saved').textContent,
      /Не удалось загрузить/
    );
  }finally{f.dom.window.close();}
});

test('название отображается текстом, а не HTML',async()=>{
  const f=setup(async()=>({
    ok:true,
    json:async()=>({items:[
      {name:'<img src=x onerror=alert(1)>',lat:55,lon:37}
    ]})
  }));
  try {
    await f.w._placesLoad();
    const box=f.w.document.getElementById('map-saved');
    assert.equal(box.querySelector('img'),null);
    assert.match(box.textContent,/img src=x/);
  }finally{f.dom.window.close();}
});

test('переименование меняет только название и сохраняет координаты',async()=>{
  let places=[{name:'Дом',lat:55.7,lon:37.6,label:'Точный адрес',other:'сохранить'}];
  const calls=[];
  const f=setup(async(url,options)=>{
    calls.push({url,options});
    if(options?.method==='PATCH'){
      const body=JSON.parse(options.body);
      assert.deepEqual(body,{old_name:'Дом',new_name:'Дом родителей'});
      places=places.map(p=>({...p,name:body.new_name}));
      return {ok:true,json:async()=>({ok:true,name:body.new_name,changed:true})};
    }
    return {ok:true,json:async()=>({items:places})};
  });
  try{
    await f.w._placesLoad();
    const edit=[...f.w.document.querySelectorAll('#map-saved button')]
      .find(x=>x.textContent==='Переименовать');
    assert.ok(edit,'Кнопка изменения названия видна');
    edit.click();
    const input=f.w.document.querySelector('[data-place-rename] input');
    assert.equal(input.value,'Дом');
    input.value='Дом родителей';
    f.w.document.querySelector('[data-place-rename] button').click();
    await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(calls.filter(x=>x.options?.method==='PATCH').length,1);
    assert.match(f.w.document.getElementById('map-saved').textContent,/Дом родителей/);
    assert.equal(places[0].lat,55.7);
    assert.equal(places[0].lon,37.6);
    assert.equal(places[0].label,'Точный адрес');
    assert.equal(places[0].other,'сохранить');
  }finally{f.dom.window.close();}
});

test('отмена редактирования по Escape ничего не отправляет',async()=>{
  const calls=[];
  const f=setup(async(url,options)=>{calls.push({url,options});return{
    ok:true,json:async()=>({items:[{name:'Работа',lat:55,lon:37}]})
  };});
  try{
    await f.w._placesLoad();
    [...f.w.document.querySelectorAll('#map-saved button')]
      .find(x=>x.textContent==='Переименовать').click();
    const input=f.w.document.querySelector('[data-place-rename] input');
    input.value='Случайная правка';
    input.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(f.w.document.querySelector('[data-place-rename]'),null);
    assert.equal(calls.filter(x=>x.options?.method==='PATCH').length,0);
  }finally{f.dom.window.close();}
});

test('Enter сохраняет название, повторное имя не посылает запрос',async()=>{
  const calls=[];
  const f=setup(async(url,options)=>{
    calls.push({url,options});
    return options?.method==='PATCH'
      ? {ok:true,json:async()=>({ok:true,name:'Новая работа'})}
      : {ok:true,json:async()=>({items:[{name:'Работа',lat:55,lon:37}]})};
  });
  try{
    await f.w._placesLoad();
    let edit=[...f.w.document.querySelectorAll('#map-saved button')]
      .find(x=>x.textContent==='Переименовать');
    edit.click();
    const input=f.w.document.querySelector('[data-place-rename] input');
    input.value='Работа';
    f.w.document.querySelector('[data-place-rename] button').click();
    assert.equal(calls.filter(x=>x.options?.method==='PATCH').length,0);
    edit.click();
    const next=f.w.document.querySelector('[data-place-rename] input');
    next.value='Новая работа';
    next.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    await new Promise(resolve=>setTimeout(resolve,25));
    assert.equal(calls.filter(x=>x.options?.method==='PATCH').length,1);
  }finally{f.dom.window.close();}
});

test('пустое или занятое название показывает ошибку и сохраняет редактор',async()=>{
  let patchCount=0;
  const f=setup(async(url,options)=>{
    if(options?.method==='PATCH'){
      patchCount++;
      return {ok:true,json:async()=>({ok:false,error:'Место с таким названием уже существует'})};
    }
    return {ok:true,json:async()=>({items:[{name:'Дом',lat:55,lon:37}]})};
  });
  try{
    await f.w._placesLoad();
    [...f.w.document.querySelectorAll('#map-saved button')]
      .find(x=>x.textContent==='Переименовать').click();
    const editor=f.w.document.querySelector('[data-place-rename]');
    const input=editor.querySelector('input');
    input.value='    ';
    editor.querySelector('button').click();
    assert.equal(patchCount,0);
    assert.match(editor.textContent,/Введи новое название/);
    input.value='Работа';
    editor.querySelector('button').click();
    await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(patchCount,1);
    assert.match(editor.textContent,/Место с таким названием уже существует/);
    assert.ok(f.w.document.querySelector('[data-place-rename]'));
    assert.equal(editor.querySelector('button').disabled,false);
  }finally{f.dom.window.close();}
});

test('открытая точка меняет подпись, другая с тем же именем остаётся прежней',async()=>{
  const f=setup(async(url,options)=>options?.method==='PATCH'
    ? {ok:true,json:async()=>({ok:true,name:'Дом близких'})}
    : {ok:true,json:async()=>({items:[]})});
  try{
    f.w.eval("var _mapPts = [{lat:55,lon:37,label:'Дом'}, {lat:56,lon:38,label:'Дом'}];"
      + "function _mapPaintPts(){window.mapRepainted=true;}");
    await f.w.placeRename('Дом','Дом близких',{lat:55,lon:37});
    const points=f.w.eval('_mapPts');
    assert.equal(points[0].label,'Дом близких');
    assert.equal(points[1].label,'Дом');
    assert.equal(f.w.mapRepainted,true);
  }finally{f.dom.window.close();}
});
