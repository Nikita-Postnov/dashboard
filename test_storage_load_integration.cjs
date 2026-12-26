const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync('miniapp_storage_tools.js','utf8');
const start=html.indexOf('function _storagePatchDOM(');
const end=html.indexOf('window._storageGo=function',start);
assert.ok(start>=0 && end>start);
const code=html.slice(start,end);

function setup(){
  const dom=new JSDOM('<div id="storage-list"></div>',{
    runScripts:'outside-only'
  });
  const w=dom.window;
  w.eval(`
    var _storageBackend='server',_storagePath='',_storageOffset=0;
    var _storageLoad=0,_storageBusy=false,_storageNotice='';
    var _storageProgress=null;
    function _storageSelector(){return '<div class="selector">Сервер</div>';}
    function _storageApi(action,source){
      return '/api/storage/'+(source==='yandex'?'yandex/':'')+action;
    }
    function _storageAttr(v){return String(v);}
    function escHtml(v){return String(v);}
    function _fmtBytes(v){return String(v)+' B';}
    function _storageFileDate(){return '';}
    function _icon(){return '';}
    function _storagePaintProgress(){}
    ${code}
  `);
  const host=w.document.getElementById('storage-list');
  const state={error:false,delay:null, files:{
    '': ['a.txt','b.txt'],
    'folder':['nested.txt']
  }};
  w._storageJson=async url=>{
    if(state.delay && url.includes('/list')) await state.delay;
    if(state.error) throw Error('Сеть недоступна');
    if(url.includes('/quota')) return {connected:true,free_for_upload:1000};
    const path=decodeURIComponent((url.match(/[?&]path=([^&]*)/)||[])[1]||'');
    return {
      dirs:[],
      files:(state.files[path]||[]).map(name=>({
        name,rel:(path?path+'/':'')+name,size:12,
        preview:'text'
      })),
      next_offset:null
    };
  };
  return {dom,w,host,state};
}

test('повторный запрос сохраняет DOM файла',async()=>{
  const f=setup();
  try{
    await f.w.loadStorage();
    const row=f.host.querySelector('[data-storage-key="f:a.txt"]');
    assert.ok(row);
    await f.w.loadStorage();
    assert.equal(f.host.querySelector('[data-storage-key="f:a.txt"]'),row);
  }finally{f.dom.window.close();}
});

test('изменение списка сохраняет соседний файл',async()=>{
  const f=setup();
  try{
    await f.w.loadStorage();
    const row=f.host.querySelector('[data-storage-key="f:b.txt"]');
    f.state.files[''].unshift('new.txt');
    await f.w.loadStorage();
    assert.equal(f.host.querySelector('[data-storage-key="f:b.txt"]'),row);
  }finally{f.dom.window.close();}
});

test('смена папки заменяет предыдущие файлы',async()=>{
  const f=setup();
  try{
    await f.w.loadStorage();
    f.w._storagePath='folder';
    await f.w.loadStorage();
    assert.equal(f.host.querySelector('[data-storage-key="f:a.txt"]'),null);
    assert.ok(f.host.querySelector('[data-storage-key="f:folder%2Fnested.txt"]'));
  }finally{f.dom.window.close();}
});

test('ошибка сохраняет файлы, восстановление убирает предупреждение',async()=>{
  const f=setup();
  try{
    await f.w.loadStorage();
    const row=f.host.querySelector('[data-storage-key="f:a.txt"]');
    f.state.error=true;
    await f.w.loadStorage();
    assert.ok(f.host.querySelector('[data-storage-error]'));
    assert.equal(f.host.querySelector('[data-storage-key="f:a.txt"]'),row);
    f.state.error=false;
    await f.w.loadStorage();
    assert.equal(f.host.querySelector('[data-storage-error]'),null);
    assert.equal(f.host.querySelector('[data-storage-key="f:a.txt"]'),row);
  }finally{f.dom.window.close();}
});
