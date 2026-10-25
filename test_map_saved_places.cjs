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
