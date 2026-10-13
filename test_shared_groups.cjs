const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom'),{IDBFactory}=require('fake-indexeddb');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8'),workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const tick=async()=>{for(let i=0;i<16;i++)await new Promise(r=>setImmediate(r));};
const initial=()=>({id:9,title:'Список',kind:'shop',rev:1,groups:[],members:[],role:'editor',items:[{id:1,text:'Молоко',done:false,group_id:null},{id:2,text:'Работа',done:false,group_id:null},{id:3,text:'Хлеб',done:true,group_id:null}]});
async function fixture({data=initial(),storage={},uid=111,receipts=new Map()}={}){
 const dom=new JSDOM('<body><div id="shared-list"></div></body>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window,requests=[];
 w.currentTab='shared';w._shOpen=9;w._shRev=1;w._shPicker=false;w._shReminderBadge=()=>'';w._icon=()=>'';w._focusField=e=>e.focus();w.confirm=()=>true;w.toast=()=>{};w.showTab=()=>{};
 w.escHtml=value=>{const el=w.document.createElement('span');el.textContent=value;return el.innerHTML;};
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:uid}}}};w.indexedDB=new IDBFactory();w.Response=Response;w.Headers=Headers;w.Request=Request;w.AbortController=AbortController;
 let lost=false,offline=false;
 for(const [key,value] of Object.entries(storage))w.localStorage.setItem(key,value);
 w.fetch=async(url,opt={})=>{
  const path=new URL(url,'https://test.local').pathname,json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}});
  if(path==='/api/shared/9')return json(data);
  if(path.includes('/groups')&&opt.method){
   const body=JSON.parse(opt.body);requests.push({path,method:opt.method,body});if(offline)throw Error('Нет связи');
   if(opt.method==='DELETE'){data.items.forEach(item=>{if(item.group_id===17)item.group_id=null;});data.groups=[];data.rev++;return json({ok:true});}
   if(receipts.has(body.request_id))return json(receipts.get(body.request_id));
   if(body.expected_rev!==data.rev)return json({ok:false,error:'Список изменился'},409);
   data.groups=[{id:17,title:body.title}];data.items.forEach(item=>{if(body.item_ids.includes(item.id))item.group_id=17;else if(item.group_id===17)item.group_id=null;});data.rev++;
   const result={ok:true,id:17};receipts.set(body.request_id,result);if(lost)throw Error('Нет ответа');return json(result);
  }
  if(path.endsWith('/items/order')){requests.push({path,body:JSON.parse(opt.body)});return json({ok:true});}
  return json({ok:true,items:[],lists:[],revision:'one',today:{order:[],hidden:[],compact:false}});
 };
 w.eval(html.slice(html.indexOf('function shQuantityValue('),html.indexOf('async function _shPost(')));
 w.eval(html.slice(html.indexOf('window.shGroupEdit ='),html.indexOf('window.shEdit =')));
 w._shLoadList=async()=>w._shRenderList(w.document.getElementById('shared-list'),data,null);w.loadShared=w._shLoadList;w.shOpen=async()=>w._shLoadList();w._shPost=async(url,method,body)=>{const r=await w.fetch(url,{method,body:JSON.stringify(body)});return r.json();};
 w.eval(workspace);await tick();await w.NPWorkspace.ready;await tick();await w._shLoadList();await tick();
 return{w,dom,data,receipts,requests,el:id=>w.document.getElementById(id),type:(id,value)=>{const el=w.document.getElementById(id);el.value=value;el.dispatchEvent(new w.Event('input',{bubbles:true}));},check:(id,checked)=>{const el=w.document.getElementById('sh-group-item-'+id);el.checked=checked;el.dispatchEvent(new w.Event('change',{bubbles:true}));},btn:text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===text),lost:v=>lost=v,offline:v=>offline=v,saved:()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{let key=w.localStorage.key(i);return[key,w.localStorage.getItem(key)];})),close:async()=>{w.dispatchEvent(new w.Event('pagehide'));await tick();w.close();}};
}
test('selecting several positions creates a group safely, with completed positions below every open group',async()=>{
 const f=await fixture();try{f.w.shGroupEdit();f.type('sh-group-name','<img src=x> Продукты');f.check(1,true);f.check(3,true);f.btn('Сохранить группу').click();await tick();assert.deepEqual(f.requests[0].body.item_ids,[1,3]);assert.equal(f.el('shared-group-sheet'),null);assert.equal(f.w.document.querySelectorAll('img').length,0);const heads=[...f.w.document.querySelectorAll('.sh-group-head h3')].map(el=>el.textContent);assert.deepEqual(heads,['Без группы','<img src=x> Продукты','<img src=x> Продукты']);const texts=[...f.w.document.querySelectorAll('.shop-text')].map(el=>el.firstChild.textContent);assert.deepEqual(texts,['Работа','Молоко','Хлеб']);assert.deepEqual(Object.keys(f.w.NPWorkspace.drafts()),[]);}finally{await f.close();}
});
test('group name and chosen positions survive form closing, reopening and another account',async()=>{
 const f=await fixture();let storage;try{f.w.shGroupEdit();f.type('sh-group-name','Дом');f.check(2,true);f.btn('Закрыть').click();storage=f.saved();assert.equal(f.w.NPWorkspace.drafts()['shared-group-sheet:9:new'].fields['sh-group-item-2'],true);}finally{await f.close();}
 const other=await fixture({storage,uid:222});try{other.w.shGroupEdit();assert.equal(other.el('sh-group-name').value,'');}finally{await other.close();}
 const next=await fixture({storage});try{await next.w.NPWorkspace.openDraft('shared-group-sheet:9:new');assert.equal(next.el('sh-group-name').value,'Дом');assert.equal(next.el('sh-group-item-2').checked,true);}finally{await next.close();}
});
test('lost group save reply persists the original request across app reopening and cannot create a duplicate',async()=>{
 const f=await fixture();let storage,body;try{f.w.shGroupEdit();f.type('sh-group-name','Дом');f.check(1,true);f.lost(true);f.btn('Сохранить группу').click();await tick();body=f.requests[0].body;assert.equal(f.el('sh-group-name').disabled,true);assert.equal(f.w.NPWorkspace.drafts()['shared-group-sheet:9:new'].groupIntent.body.request_id,body.request_id);storage=f.saved();}finally{await f.close();}
 const next=await fixture({storage,data:f.data,receipts:f.receipts});try{await next.w.NPWorkspace.openDraft('shared-group-sheet:9:new');assert.equal(next.el('sh-group-name').disabled,true);next.btn('Сохранить группу').click();await tick();assert.deepEqual(next.requests[0].body,body);assert.equal(next.data.groups.length,1);assert.equal(next.w.NPWorkspace.drafts()['shared-group-sheet:9:new'],undefined);}finally{await next.close();}
});
test('unchanged existing group still retains a pending receipt after a lost save reply',async()=>{
 const data=initial();data.groups=[{id:17,title:'Дом'}];data.items[0].group_id=17;
 const f=await fixture({data});try{f.w.shGroupEdit(17);assert.deepEqual(Object.keys(f.w.NPWorkspace.drafts()),[]);f.lost(true);f.btn('Сохранить группу').click();await tick();assert.equal(f.w.NPWorkspace.drafts()['shared-group-sheet:9:17'].groupIntent.uncertain,true);}finally{await f.close();}
});
test('arrows move only within a group and deletion returns its positions without removing them',async()=>{
 const data=initial();data.items.forEach(item=>item.done=false);data.groups=[{id:17,title:'Дом'}];data.items[0].group_id=data.items[2].group_id=17;
 const f=await fixture({data});try{await f.w.shMoveItem(3,-1);assert.deepEqual(f.requests[0].body.ids,[3,2,1]);await f.w.shGroupDelete(17);assert.equal(f.data.items.length,3);assert.equal(f.data.groups.length,0);assert.ok(f.data.items.every(item=>item.group_id===null));}finally{await f.close();}
});
test('Today widget shows the escaped group name while keeping the item checkbox identity',async()=>{
 const data=initial();data.groups=[{id:17,title:'<Дом>'}];data.items[0].group_id=17;
 const f=await fixture({data});try{f.w.currentTab='today';Object.defineProperty(f.w.document,'hidden',{value:false,configurable:true});const host=f.w.document.createElement('div');host.innerHTML='<div id="shared-widget-items"></div><select id="shared-widget-select"></select><button id="shared-widget-open"></button><p id="shared-widget-status"></p><p id="shared-widget-members"></p>';f.w.document.body.append(host);f.w.NPWorkspace.readJson=async url=>url==='/api/shared'?{ok:true,lists:[{id:9,title:'Список',members:[]}]}:{ok:true,...data};const start=html.indexOf('// ─────── Общий список на «Сегодня»');f.w.eval(html.slice(start,html.indexOf('// ─────── PAGEWATCH v1:',start)));await f.w.loadSharedWidget(true);assert.match(f.el('shared-widget-items').innerHTML,/&lt;Дом&gt;/);assert.equal(f.el('shared-widget-items').querySelector('input').getAttribute('onchange'),'shWidgetDone(1,this.checked)');assert.equal(f.el('shared-widget-items').querySelectorAll('img').length,0);}finally{await f.close();}
});
test('a changed server group requires explicit draft restoration, and closing keeps the original edit',async()=>{
 const data=initial();data.groups=[{id:17,title:'Дом'}];data.items[0].group_id=17;
 const f=await fixture({data});let storage;try{f.w.shGroupEdit(17);f.type('sh-group-name','Мой вариант');f.check(2,true);f.btn('Закрыть').click();storage=f.saved();}finally{await f.close();}
 data.groups[0].title='Правка коллеги';data.rev++;
 const next=await fixture({data,storage});try{next.w.shGroupEdit(17);assert.equal(next.el('sh-group-name').value,'Правка коллеги');assert.ok(next.w.document.querySelector('[data-restore-draft]'));next.btn('Закрыть').click();assert.equal(next.w.NPWorkspace.drafts()['shared-group-sheet:9:17'].fields['sh-group-name'],'Мой вариант');next.w.shGroupEdit(17);next.w.document.querySelector('[data-restore-draft]').click();assert.equal(next.el('sh-group-name').value,'Мой вариант');assert.equal(next.el('sh-group-item-2').checked,true);}finally{await next.close();}
});
