'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(__dirname + '/miniapp_today_shared_widget.js', 'utf8');
const lists = [
  {id:1,title:'Покупки',members:[{name:'Соня',status:'active',me:false}]},
  {id:2,title:'Домашние дела',members:[{name:'Мама',status:'active',me:false}]},
  {id:3,title:'Работа',members:[]},
];
const detail = id => ({
  ok:true,id,title:lists.find(list => list.id === id).title,rev:1,
  items:[{id:id*100,text:'Задача списка ' + id,done:false}],
});
const flush = async () => { for (let i=0;i<5;i++) await new Promise(resolve=>setImmediate(resolve)); };
function fixture(store=new Map(), uid=111, handler) {
  const elements=new Map(),calls=[];
  for (const name of ['select','add','primary','title','members','items',
    'open','remove','extra','status']) {
    elements.set('shared-widget-'+name,{
      innerHTML:'',value:'',disabled:false,hidden:false,textContent:'',_markup:null,
    });
  }
  const w={
    currentTab:'today',
    Telegram:{WebApp:{initDataUnsafe:{user:{id:uid}}}},
    document:{hidden:false,getElementById:id=>elements.get(id),addEventListener(){}},
    localStorage:{
      getItem:key=>store.has(key)?store.get(key):null,
      setItem:(key,value)=>store.set(key,value),
    },
    escHtml:value=>String(value).replace(/[<>&"']/g,ch=>({
      '<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'
    })[ch]),
    setInterval:()=>1,
    fetch:async(url,options)=>{
      calls.push(url);
      if(handler) return handler(url,options);
      const id=Number.parseInt(url.split('/')[3],10);
      const payload=url==='/api/shared'?{ok:true,lists}:detail(id);
      return {ok:true,status:200,headers:{get(){return null;}},json:async()=>payload};
    },
    showTab(tab){w.currentTab=tab;},
  };
  w.window=w;
  vm.createContext(w);
  vm.runInContext(source,w);
  return {w,store,calls,el:name=>elements.get('shared-widget-'+name)};
}

test('в меню только реальные списки, без пустого первого пункта',async()=>{
  const f=fixture();await f.w.loadSharedWidget(false);
  assert.equal(f.el('select').value,'1');
  assert.equal(f.el('select').innerHTML.match(/<option /g).length,lists.length);
  assert.ok(f.el('select').innerHTML.startsWith('<option value="1">Покупки'));
  assert.doesNotMatch(f.el('select').innerHTML,/Выбрать общий список/);
  f.w.shWidgetRemove();
  assert.equal(f.el('select').value,'1');
  assert.equal(f.el('title').textContent,'Покупки');
  assert.equal(f.el('add').disabled,false);
  assert.deepEqual(JSON.parse(f.store.get('shared_widget_v2:111')),[]);
});

test('когда доступных списков нет, показывается объяснение вместо пустого меню',async()=>{
  const f=fixture(new Map(),111,async()=>({
    ok:true,status:200,headers:{get(){return null;}},
    json:async()=>({ok:true,lists:[]}),
  }));
  await f.w.loadSharedWidget(false);
  assert.match(f.el('select').innerHTML,/Нет доступных общих списков/);
  assert.equal(f.el('select').disabled,true);
  assert.equal(f.el('primary').hidden,true);
});

test('переключение выбора сразу меняет заголовок и загружает соответствующие пункты',async()=>{
  const f=fixture();
  await f.w.loadSharedWidget(false);
  assert.equal(f.el('title').textContent,'Покупки');
  assert.match(f.el('items').innerHTML,/Задача списка 1/);
  f.w.shWidgetSelect('2');
  assert.equal(f.el('select').value,'2');
  assert.equal(f.el('title').textContent,'Домашние дела');
  assert.match(f.el('items').innerHTML,/Загрузка/);
  await flush();
  assert.match(f.el('items').innerHTML,/Задача списка 2/);
  assert.doesNotMatch(f.el('items').innerHTML,/Задача списка 1/);
  assert.match(f.el('extra').innerHTML,/Покупки/);
  assert.equal(f.el('add').disabled,false);
  assert.equal(f.el('remove').disabled,true);
  assert.match(f.el('status').textContent,/Предпросмотр/);
  assert.deepEqual(JSON.parse(f.store.get('shared_widget_v2:111')),[1]);
});

test('Добавить закрепляет выбранный список и сохраняет выбор после перезагрузки',async()=>{
  const f=fixture();await f.w.loadSharedWidget(false);
  f.w.shWidgetSelect('2');await flush();
  f.w.shWidgetAdd();await flush();
  assert.deepEqual(JSON.parse(f.store.get('shared_widget_v2:111')),[1,2]);
  assert.equal(f.el('title').textContent,'Домашние дела');
  assert.equal(f.el('remove').disabled,false);
  assert.equal(f.el('add').disabled,true);
  const reopened=fixture(f.store);await reopened.w.loadSharedWidget(false);
  assert.equal(reopened.el('select').value,'2');
  assert.equal(reopened.el('title').textContent,'Домашние дела');
  assert.match(reopened.el('items').innerHTML,/Задача списка 2/);
});

test('Убрать скрывает выбранную карточку, список остаётся доступен в выборе',async()=>{
  const f=fixture();await f.w.loadSharedWidget(false);
  f.w.shWidgetRemove();
  assert.deepEqual(JSON.parse(f.store.get('shared_widget_v2:111')),[]);
  assert.equal(f.el('primary').hidden,false);
  assert.equal(f.el('select').value,'1');
  assert.equal(f.el('add').disabled,false);
  assert.equal(f.el('remove').disabled,true);
  f.w.shWidgetSelect('2');await flush();
  assert.equal(f.el('primary').hidden,false);
  assert.equal(f.el('title').textContent,'Домашние дела');
  assert.equal(f.el('remove').disabled,true);
  assert.deepEqual(JSON.parse(f.store.get('shared_widget_v2:111')),[]);
  f.w.shWidgetSelect('999');
  assert.equal(f.el('title').textContent,'Домашние дела');
});

test('устаревший ответ другого списка не перезаписывает текущий выбор',async()=>{
  let release;
  const f=fixture(new Map(),111,(url)=>{
    const id=Number.parseInt(url.split('/')[3],10);
    if(url==='/api/shared')return Promise.resolve({
      ok:true,status:200,json:async()=>({ok:true,lists})});
    if(id===2)return new Promise(resolve=>{release=resolve;});
    return Promise.resolve({ok:true,status:200,json:async()=>detail(id)});
  });
  await f.w.loadSharedWidget(false);
  f.w.shWidgetSelect('2');await flush();
  f.w.shWidgetSelect('3');await flush();
  assert.equal(f.el('title').textContent,'Работа');
  assert.match(f.el('items').innerHTML,/Задача списка 3/);
  release({ok:true,status:200,json:async()=>detail(2)});
  await flush();
  assert.equal(f.el('title').textContent,'Работа');
  assert.match(f.el('items').innerHTML,/Задача списка 3/);
});

test('выбор хранится отдельно для каждого Telegram-пользователя',async()=>{
  const store=new Map();
  const a=fixture(store,111);await a.w.loadSharedWidget(false);
  a.w.shWidgetSelect('2');await flush();
  const b=fixture(store,222);await b.w.loadSharedWidget(false);
  assert.equal(b.el('title').textContent,'Покупки');
  assert.equal(b.el('select').value,'1');
});
