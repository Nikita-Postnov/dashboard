const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync('miniapp.html','utf8');
const slice=(from,to)=>{
  const a=source.indexOf(from),b=source.indexOf(to,a);
  assert.ok(a>=0&&b>a,from);
  return source.slice(a,b);
};
const code=slice('function _npPatchList(','function _shopPatchDOM(')+
  slice('let _bdayCache = [];','function _nsCheckDays(')+
  slice('async function loadBirthdays()','function openBdayModal()');
function setup(native=false){
  const dom=new JSDOM('<div id="birthdays-count"></div><div id="birthdays-list"></div>',{url:'https://test.invalid/android/app',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[],toasts=[],downloads=[],revoked=[];
  let uid='42',confirmation=true;
  const rows=[
    {idx:8,name:'ДР Алёна Иванова',day:5,month:7,birth_year:1992,gifts:['Книга']},
    {idx:2,name:'ДР Семён',day:12,month:2,birth_year:null,gifts:[]},
    {idx:5,name:'ДР <img src=x onerror=alert(1)>',day:3,month:5,birth_year:null,gifts:[]}
  ];
  const payload={format:'npcore.birthdays',version:1,birthdays:rows.map(({idx,...row})=>row)};
  w._todayIdentity=()=>uid;
  w._keepScroll=()=>{};
  w._cachedJson=async()=>rows;
  w._icon=()=>'<span>×</span>';
  w.escHtml=value=>String(value).replace(/[&<>"']/g,v=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[v]);
  w._CACHE_PREFIX='test:';
  w.toast=message=>toasts.push(message);
  w.confirm=()=>confirmation;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.URL.createObjectURL=blob=>{downloads.push(blob);return 'blob:https://test.invalid/fixture';};
  w.URL.revokeObjectURL=url=>revoked.push(url);
  if(native){
    Object.defineProperty(w.navigator,'userAgent',{value:'NPCoreAndroidFiles/1'});
    w.Telegram={WebApp:{downloadFile:(options,callback)=>{calls.push(options);callback(true);}}};
  }
  w.fetch=async(url,options)=>{
    calls.push({url,options});
    if(url.endsWith('/export'))return {ok:true,blob:async()=>new w.Blob([JSON.stringify(payload)],{type:'application/json'})};
    if(url.endsWith('/import'))return {ok:true,json:async()=>({ok:true,added:1,skipped:2,total:3})};
    throw Error('Unexpected request');
  };
  w.eval(code);
  const names=()=>[...w.document.querySelectorAll('.bday-name')].map(e=>e.textContent);
  const query=value=>{let input=w.document.getElementById('bday-search');input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));return input;};
  // outside-only jsdom does not execute inline event attributes.
  const search=value=>{let input=w.document.getElementById('bday-search');input.value=value;w._bdaySearchChanged(value);return input;};
  return {dom,w,calls,toasts,downloads,revoked,rows,payload,names,search,query,setUid:v=>{uid=v;},setConfirmation:v=>{confirmation=v;}};
}
test('birthday search is partial, case-insensitive, ё-aware and retains original row indices',async()=>{
  const {dom,w,names,search}=setup();
  try{
    await w.loadBirthdays();
    const field=w.document.getElementById('bday-search');field.focus();
    search('ИВАНОВА алена');
    assert.deepEqual(names(),['ДР Алёна Иванова']);
    assert.equal(w.document.getElementById('bday-search'),field);
    assert.equal(w.document.activeElement,field);
    assert.equal(w.document.querySelector('.bday-row').getAttribute('onclick'),'editBirthday(8)');
    assert.match(w.document.getElementById('birthdays-list').textContent,/Найдено: 1 из 3/);
    await w.loadBirthdays();
    assert.equal(w.document.getElementById('bday-search'),field);
    assert.equal(field.value,'ИВАНОВА алена');
    assert.deepEqual(names(),['ДР Алёна Иванова']);
    search('не существует');
    assert.match(w.document.getElementById('birthdays-list').textContent,/По этому имени ничего не найдено/);
    w._bdayClearSearch();
    assert.equal(names().length,3);
    assert.equal(w.document.querySelector('.bday-name img'),null);
    assert.equal(w.document.getElementById('birthdays-count').textContent,'3');
  }finally{dom.window.close();}
});
test('export requests full live account list rather than filtered or offline records',async()=>{
  for(const native of [false,true]){
    const {dom,w,calls,downloads,revoked,search}=setup(native);
    try{
      await w.loadBirthdays();search('семен');
      await w._bdayExportAll();
      assert.equal(calls[0].url,'/api/birthdays/export');
      assert.equal(calls[0].options.cache,'no-store');
      assert.equal(downloads.length,1);
      if(native){
        assert.equal(calls[1].file_name,'NPCore_birthdays.json');
        assert.equal(revoked.length,1);
      }else{
        const dialog=w.document.getElementById('bday-export-dialog');
        assert.equal(dialog.open,true);
        assert.equal(dialog.querySelector('a').download,'NPCore_birthdays.json');
        dialog.close();
        assert.equal(revoked.length,1);
      }
    }finally{dom.window.close();}
  }
});
test('import requires confirmation, reports actual result and reloads without changing existing records locally',async()=>{
  const {dom,w,calls,toasts,payload,search,setConfirmation}=setup();
  try{
    await w.loadBirthdays();search('семен');
    const text=JSON.stringify(payload);
    const file={size:text.length,text:async()=>text};
    setConfirmation(false);
    await w._bdayImportSelected({files:[file],value:'chosen'});
    assert.equal(calls.length,0);
    setConfirmation(true);
    await w._bdayImportSelected({files:[file],value:'chosen'});
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'/api/birthdays/import');
    assert.equal(calls[0].options.method,'POST');
    assert.equal(calls[0].options.body,text);
    assert.equal(w.document.getElementById('bday-search').value,'');
    assert.equal(toasts.at(-1),'Добавлено: 1 · Пропущено: 2');
    await w._bdayImportSelected({files:[{size:9*1024*1024,text:async()=>{throw Error('must not read');}}],value:'big'});
    assert.equal(calls.length,1);
  }finally{dom.window.close();}
});
test('late account response does not trigger import or expose an export from previous identity',async()=>{
  const {dom,w,calls,downloads,setUid,payload}=setup();
  try{
    await w.loadBirthdays();
    await w._bdayImportSelected({files:[{size:12,text:async()=>{setUid('99');return JSON.stringify(payload);}}],value:'chosen'});
    assert.equal(calls.length,0);
    setUid('42');
    w.fetch=async()=>({ok:true,blob:async()=>{setUid('99');return new w.Blob(['private']);}});
    await w._bdayExportAll();
    assert.equal(downloads.length,0);
    w.renderBirthdays();
    assert.equal(w.document.querySelectorAll('.bday-row').length,0);
  }finally{dom.window.close();}
});
