// #НП: Регрессионные проверки редакторов MiniApp в настоящем DOM без сервера.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {JSDOM} = require('jsdom');

const script = fs.readFileSync(path.join(__dirname, 'miniapp_record_edit.js'), 'utf8');
const flush = async () => {
  for (let i = 0; i < 16; i++) await new Promise(resolve => setImmediate(resolve));
};

function setup() {
  const dom = new JSDOM('<!doctype html><body>' +
    '<section id="tm-box"><div class="tm-item"><span>00:01:40</span>' +
    '<span>Работа</span><button class="tm-x" onclick="tmDel(7)">×</button></div></section>' +
    '<section id="map-saved"><div>Мои места</div><div id="saved-content"></div></section>' +
    '</body>', {runScripts:'outside-only',url:'https://test.local/'});
  const {window} = dom;
  const requests = [];
  let fail = null;
  let timeReload = 0, mapReload = 0;
  let place = {name:'Дом',lat:55.7,lon:37.5,label:'Основной адрес'};
  window._tmState = {items:[{id:7,label:'Работа',sec:100,end:200}],today_total:100};
  window._tmPaint = () => {timeReload++;};
  window._tmLoad = async () => {timeReload++;};
  window._placesLoad = async () => {
    mapReload++;
    const content = window.document.getElementById('saved-content');
    content.replaceChildren();
    const row = window.document.createElement('div');
    const name = window.document.createElement('span');
    name.textContent = place.name;
    const actions = window.document.createElement('div');
    const remove = window.document.createElement('button');
    remove.textContent = 'Удалить';
    actions.appendChild(remove);
    row.append(name,actions);
    content.appendChild(row);
  };
  window.fetch = async (url,options={}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({url,method,body});
    if (method==='GET' && url==='/api/map/places')
      return {ok:true,status:200,json:async()=>({items:[{...place}]})};
    if (fail && method==='PATCH')
      return {ok:false,status:409,json:async()=>({ok:false,error:fail})};
    if (method==='PATCH' && url==='/api/map/places/%D0%94%D0%BE%D0%BC')
      place = {...place,...body};
    return {ok:true,status:200,json:async()=>({ok:true})};
  };
  window.toast = () => {};
  window.eval(script);
  return {
    window, requests,
    get timeReload() { return timeReload; },
    get mapReload() { return mapReload; },
    get place() { return place; },
    failWith: value => { fail=value; },
    close: () => dom.window.close()
  };
}

test('секундомер: кнопка изменения отправляет безопасный PATCH и обновляет список',async () => {
  const fixture=setup();
  try {
    const {window,requests}=fixture;
    const edit=window.document.querySelector('[data-np-edit-time="7"]');
    assert.ok(edit, 'Кнопка изменения должна быть в карточке');
    edit.click();
    const dialog=window.document.querySelector('#np-record-edit-overlay [role=dialog]');
    assert.ok(dialog);
    assert.equal(dialog.querySelector('[name=label]').value,'Работа');
    dialog.querySelector('[name=label]').value='Новая работа';
    dialog.querySelector('[name=sec]').value='80';
    dialog.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await flush();
    const request=requests.find(x=>x.url==='/api/time/7');
    assert.equal(request.method,'PATCH');
    assert.deepEqual(request.body,{label:'Новая работа',sec:80,expected_label:'Работа',expected_sec:100});
    assert.ok(fixture.timeReload>=1);
    assert.equal(window.document.getElementById('np-record-edit-overlay'),null);
  }finally {fixture.close();}
});

test('место: сохранение нового имени не удаляет координаты и сохраняет исходную версию',async () => {
  const fixture=setup();
  try {
    const {window,requests}=fixture;
    await window._placesLoad();
    const edit=window.document.querySelector('[data-np-edit-place="Дом"]');
    assert.ok(edit,'Должна присутствовать кнопка изменения места');
    edit.click();
    await flush();
    const dialog=window.document.querySelector('#np-record-edit-overlay [role=dialog]');
    assert.ok(dialog);
    dialog.querySelector('[name=name]').value='Квартира';
    dialog.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await flush();
    const request=requests.find(x=>x.method==='PATCH');
    assert.equal(request.url,'/api/map/places/%D0%94%D0%BE%D0%BC');
    assert.equal(request.body.name,'Квартира');
    assert.deepEqual(request.body.expected,{name:'Дом',lat:55.7,lon:37.5,label:'Основной адрес'});
    assert.equal(fixture.mapReload,2);
    assert.equal(window.document.getElementById('np-record-edit-overlay'),null);
  }finally {fixture.close();}
});

test('конфликт изменения оставляет черновик и показывает причину',async () => {
  const fixture=setup();
  try {
    const {window}=fixture;
    fixture.failWith('Данные изменились на другом устройстве');
    window.document.querySelector('[data-np-edit-time="7"]').click();
    const overlay=window.document.getElementById('np-record-edit-overlay');
    const field=overlay.querySelector('[name=label]');
    field.value='Мой несохранённый текст';
    overlay.querySelector('form').dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await flush();
    assert.ok(window.document.getElementById('np-record-edit-overlay'));
    assert.equal(field.value,'Мой несохранённый текст');
    assert.match(overlay.querySelector('[role=alert]').textContent,/Данные изменились/);
  }finally {fixture.close();}
});


test('имя пользователя: редактор сохраняет исходную версию и не изменяет ID', async()=>{
  const fixture=setup();
  try{
    const {window,requests}=fixture;
    const previous=window.fetch;
    window.fetch=async(url,options)=>url==='/api/users'
      ? {ok:true,status:200,json:async()=>({items:[{id:111,name:'Старое имя',role:'owner'}]})}
      : previous(url,options);
    let reloads=0;
    window.loadUsers=async()=>{reloads++;};
    await window.NPRecordEdits.openUser(111);
    const dialog=window.document.querySelector('#np-record-edit-overlay [role=dialog]');
    assert.ok(dialog);
    dialog.querySelector('[name=name]').value='Новое имя';
    assert.equal(dialog.tagName,'FORM');
    dialog.dispatchEvent(new window.Event('submit',{bubbles:true,cancelable:true}));
    await flush();
    const req=requests.find(x=>x.url==='/api/users/111');
    assert.ok(req);
    assert.equal(req.method,'PATCH');
    assert.deepEqual(req.body,{name:'Новое имя',expected_name:'Старое имя'});
    assert.equal(reloads,1);
  }finally{fixture.close();}
});

test('вложение: замена передаёт русское имя через multipart и не удаляет запись',async()=>{
  const dom=new JSDOM('<!doctype html><body><div id="qc-attach-list"></div></body>',
    {runScripts:'outside-only',url:'https://test.local'});
  try{
    const w=dom.window;
    let calls=[],redraw=0;
    const record={attachments:[{id:'abc123abc123',name:'старый файл.txt',size:3}]};
    w._qcAttachTarget=()=>({id:9,base:'/api/notes',rec:record});
    w.renderAttachList=()=>{
      redraw++;
      w.document.getElementById('qc-attach-list').innerHTML=
        '<div class="attach-row"><span>старый файл</span><button class="attach-del">×</button></div>';
    };
    w.fetch=async(url,options={})=>{
      calls.push({url,options});
      return {ok:true,status:200,json:async()=>({ok:true,attachment:{
        id:'def456def456',name:'новый.txt',size:8,mime:'text/plain'
      }})};
    };
    w.eval(script);
    w.renderAttachList();
    const edit=w.document.querySelector('[data-np-replace-attachment]');
    assert.ok(edit);
    edit.click();
    const overlay=w.document.getElementById('np-attachment-replace');
    assert.ok(overlay);
    const input=overlay.querySelector('input[type=file]');
    Object.defineProperty(input,'files',{value:[new w.File(['new file'],'новый.txt',{type:'text/plain'})]});
    [...overlay.querySelectorAll('button')].find(x=>x.textContent==='Заменить').click();
    await flush();
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'/api/notes/9/attach/abc123abc123/replace');
    assert.equal(calls[0].options.method,'POST');
    assert.equal(calls[0].options.body.get('expected_name'),'старый файл.txt');
    assert.equal(calls[0].options.body.get('expected_size'),'3');
    assert.equal(record.attachments.length,1);
    assert.equal(record.attachments[0].id,'def456def456');
    assert.ok(redraw>=2);
  }finally{dom.window.close();}
});


test('архивные заказы: список, изменение позиции и повторное открытие', async()=>{
  const dom=new JSDOM('<!doctype html><body><div id="system-list"></div></body>',
    {runScripts:'outside-only',url:'https://test.local'});
  try{
    const w=dom.window;
    const requests=[];
    let value='Бетон М200';
    w.confirm=()=>true;
    w.toast=()=>{};
    w.loadSystem=async()=>{w.document.getElementById('system-list').replaceChildren();};
    w.fetch=async(url,options={})=>{
      requests.push({url,options});
      if(url==='/api/orders')
        return {ok:true,status:200,json:async()=>[
          {name:'Заказчик',items:[{t:value,d:true}]}
        ]};
      if(url==='/api/orders/edit'&&options.method==='POST')
        value=JSON.parse(options.body).text;
      return {ok:true,status:200,json:async()=>({ok:true})};
    };
    w.eval(script);
    await w.loadSystem();
    const details=w.document.getElementById('np-legacy-orders');
    assert.ok(details,'Раздел архивных заказов должен присутствовать');
    details.open=true;
    details.dispatchEvent(new w.Event('toggle'));
    await flush();
    const section=w.document.getElementById('np-legacy-orders-body');
    assert.match(section.textContent,/Бетон М200/);
    const edit=[...section.querySelectorAll('button')].find(b=>b.textContent==='Изменить');
    edit.click();
    const overlay=w.document.getElementById('np-record-edit-overlay');
    overlay.querySelector('[name=text]').value='Бетон М300';
    overlay.querySelector('form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
    await flush();
    const changed=requests.find(r=>r.url==='/api/orders/edit');
    assert.ok(changed);
    assert.deepEqual(JSON.parse(changed.options.body),{
      name:'Заказчик',idx:0,text:'Бетон М300',expected_text:'Бетон М200'
    });
    assert.match(section.textContent,/Бетон М300/);
  }finally{dom.window.close();}
});
