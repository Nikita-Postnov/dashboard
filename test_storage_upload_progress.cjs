const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp_storage_tools.js','utf8');
const start = html.indexOf('// storage\nvar _storagePath');
const end = html.indexOf('window.NPLazyModules.register(',start);
assert.ok(start>=0 && end>start);

const section = html.slice(start,end);
const helperStart = section.indexOf('// НП: Прогресс отправки');
const helperEnd = section.indexOf('function _storageAttr',helperStart);
assert.ok(helperStart>=0 && helperEnd>helperStart);

function fixture(){
  const requests=[];
  class FakeXHR {
    constructor(){
      this.upload={};
      this.headers={};
      requests.push(this);
    }
    open(method,url){this.method=method;this.url=url;}
    setRequestHeader(name,value){this.headers[name]=value;}
    send(form){this.form=form;}
    succeed(){
      this.status=200;
      this.responseText='{"ok":true,"name":"photo.png"}';
      this.onload();
    }
  }
  const meter={value:0};
  const label={textContent:''};
  const detail={textContent:''};
  const host={
    hidden:true,
    querySelector(selector){
      if(selector==='progress')return meter;
      if(selector==='[data-upload-label]')return label;
      if(selector==='[data-upload-detail]')return detail;
      return null;
    }
  };
  const context={
    XMLHttpRequest:FakeXHR,
    window:{_getInitData:()=> 'signed-test-data'},
    document:{getElementById:()=>host},
    _fmtBytes:n=>n+' B',
    Promise,JSON,Math,Error
  };
  vm.createContext(context);
  vm.runInContext(section.slice(helperStart,helperEnd),context);
  return {context,requests,meter,label,detail,host};
}

test('прогресс отображает переданные байты',async()=>{
  const f=fixture();
  const file={name:'photo.png',size:400};
  const pending=f.context._storageUploadRequest(
    '/api/storage/yandex/upload',{},file,'yandex'
  );
  const req=f.requests[0];
  assert.equal(req.headers['X-Telegram-Init-Data'],'signed-test-data');
  assert.equal(req.method,'POST');
  req.upload.onprogress({
    lengthComputable:true,loaded:200,total:400
  });
  assert.equal(f.meter.value,50);
  assert.match(f.detail.textContent,/50%/);
  assert.equal(f.label.textContent,'photo.png');
  req.upload.onload();
  assert.match(f.detail.textContent,/Яндекс.Диске/);
  req.succeed();
  assert.equal((await pending).ok,true);
});

test('ошибка сервера отклоняет загрузку',async()=>{
  const f=fixture();
  const pending=f.context._storageUploadRequest(
    '/api/storage/yandex/upload',{}, {name:'a',size:400},'yandex'
  );
  const req=f.requests[0];
  req.status=413;
  req.responseText='{"detail":"Файл слишком большой"}';
  req.onload();
  await assert.rejects(pending,/Файл слишком большой/);
});

test('нет повторной авторизации внешнего сайта',()=>{
  assert.match(section,/X-Telegram-Init-Data/);
  assert.match(section,/XMLHttpRequest/);
  assert.match(section,/storage-upload-progress/);
});
