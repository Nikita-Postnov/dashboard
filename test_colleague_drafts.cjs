const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom'),{IDBFactory}=require('fake-indexeddb');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const colleagueSource=html.slice(html.indexOf('// Manually maintained, private colleague contacts.'),html.indexOf('// ─────── SHARED v1:'));
const workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const tick=async()=>{for(let n=0;n<12;n++)await new Promise(r=>setImmediate(r));};
async function fixture({uid=111,storage={},db=new IDBFactory(),items=[]}={}){
 const dom=new JSDOM('<body><div id="colleagues-list"></div></body>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window;
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:uid}}}};w.indexedDB=db;w.Response=Response;w.Headers=Headers;w.Request=Request;w.AbortController=AbortController;
 w.toast=()=>{};w.confirm=()=>true;w._focusField=e=>e.focus();w.showTab=()=>{};
 let fail=false,lost=false,requests=[];
 for(const [key,value] of Object.entries(storage))w.localStorage.setItem(key,value);
 w.fetch=async(url,opt={})=>{
  const path=new URL(url,'https://test.local').pathname;requests.push({path,opt});
  if(fail&&path.startsWith('/api/colleagues'))throw Error('Нет связи');
  let data={ok:true,items:[],revision:'one',today:{order:[],hidden:[],compact:false}};
  if(path==='/api/colleagues')data.items=items;
  if(path.endsWith('/recognize'))data.items=[{name:'Анна',contact:'00123'},{name:'Иван',notes:'Заметка'}];
  if(path.endsWith('/save')&&lost)throw Error('Нет ответа');
  return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}});
 };
 w.eval(colleagueSource);w.eval(workspace);await tick();await w.NPWorkspace.ready;await tick();
 return{w,dom,db,requests,setFail:v=>fail=v,setLost:v=>lost=v,type:(id,value)=>{const el=w.document.getElementById(id);el.value=value;el.dispatchEvent(new w.Event('input',{bubbles:true}));},btn:text=>[...w.document.querySelectorAll('button')].find(el=>el.textContent===text),saved:()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{let key=w.localStorage.key(i);return[key,w.localStorage.getItem(key)];})),close:async()=>{w.dispatchEvent(new w.Event('pagehide'));await tick();w.close();}};
}
test('colleague draft survives failed saving and reopening, is account isolated, and clears only after success',async()=>{
 const f=await fixture();let storage,body;
 try{f.w.colleagueEdit();f.type('colleague-name','Анна');f.type('colleague-contact','00123');f.setFail(true);f.btn('Сохранить').click();await tick();assert.equal(f.w.NPWorkspace.drafts()['colleagues-sheet:new'].fields['colleague-contact'],'00123');body=JSON.parse(f.requests.find(r=>r.path==='/api/colleagues'&&r.opt.method==='POST').opt.body);f.btn('Закрыть').click();storage=f.saved();}finally{await f.close();}
 const other=await fixture({storage,uid:222});try{other.w.colleagueEdit();assert.equal(other.w.document.getElementById('colleague-name').value,'');}finally{await other.close();}
 const next=await fixture({storage});try{await next.w.NPWorkspace.openDraft('colleagues-sheet:new');assert.equal(next.w.document.getElementById('colleague-contact').value,'00123');assert.equal(next.w.document.getElementById('colleague-name').disabled,true);next.btn('Повторить сохранение').click();await tick();assert.deepEqual(JSON.parse(next.requests.find(r=>r.path==='/api/colleagues'&&r.opt.method==='POST').opt.body),body);assert.equal(next.w.NPWorkspace.drafts()['colleagues-sheet:new'],undefined);}finally{await next.close();}
});
test('existing colleague edits retain a changed baseline without creating untouched record drafts',async()=>{
 const f=await fixture({items:[{id:7,name:'Анна',position:'QA',contact:'',notes:'',version:1}]});try{await f.w.loadColleagues();f.w.colleagueEdit(7);await tick();assert.deepEqual(Object.keys(f.w.NPWorkspace.drafts()),[]);f.type('colleague-position','Разработчик');f.btn('Закрыть').click();await f.w.NPWorkspace.openDraft('colleagues-sheet:7');assert.equal(f.w.document.getElementById('colleague-position').value,'Разработчик');}finally{await f.close();}
});
test('recognized import edits and selection survive reopening and reuse the receipt after a lost reply',async()=>{
 const f=await fixture();let storage,body;
 try{f.w.colleagueImport();Object.defineProperty(f.w.document.getElementById('colleague-import-file'),'files',{value:[new f.w.File(['data'],'staff.csv')]});f.btn('Распознать список').click();await tick();f.type('colleague-import-0-contact','+700000000');const include=f.w.document.getElementById('colleague-import-include-1');include.checked=false;include.dispatchEvent(new f.w.Event('change',{bubbles:true}));f.setLost(true);f.btn('Сохранить выбранных коллег').click();await tick();body=JSON.parse(f.requests.find(r=>r.path.endsWith('/save')).opt.body);storage=f.saved();assert.equal(f.w.NPWorkspace.drafts()['colleague-import-sheet'].importData.uncertain,true);}finally{await f.close();}
 const next=await fixture({storage});try{await next.w.NPWorkspace.openDraft('colleague-import-sheet');assert.equal(next.w.document.getElementById('colleague-import-0-contact').value,'+700000000');assert.equal(next.w.document.getElementById('colleague-import-include-1').checked,false);assert.equal(next.w.document.getElementById('colleague-import-0-name').disabled,true);next.btn('Сохранить выбранных коллег').click();await tick();assert.deepEqual(JSON.parse(next.requests.find(r=>r.path.endsWith('/save')).opt.body),body);assert.equal(next.w.NPWorkspace.drafts()['colleague-import-sheet'],undefined);}finally{await next.close();}
});
test('failed shared-list refresh retains the unfocused input and its durable draft',async()=>{
 const f=await fixture();try{
  const w=f.w;w.currentTab='shared';w._shOpen=9;w._shRev=1;w._shPicker=false;w.escHtml=s=>s;w._icon=()=>'';w._shReminderBadge=()=>'';
  const box=w.document.createElement('div');box.id='shared-list';w.document.body.append(box);
  w.eval(html.slice(html.indexOf('async function _shLoadList('),html.indexOf('async function _shPost(')));
  const detail={id:9,title:'Список',kind:'shop',rev:1,members:[],role:'editor',items:[]};
  w._shRenderList(box,detail,null);f.type('sh-add-in','Молоко, хлеб');w.document.getElementById('sh-add-in').blur();
  w.NPWorkspace.readJson=async()=>{throw Error('Нет связи');};await w._shLoadList(true);
  assert.equal(w.document.getElementById('sh-add-in').value,'Молоко, хлеб');
  assert.equal(w.NPWorkspace.drafts()['shared-list:9'].fields['sh-add-in'],'Молоко, хлеб');
  w._shRenderList(box,{...detail,rev:2},null);assert.equal(w.document.getElementById('sh-add-in').value,'Молоко, хлеб');
 }finally{await f.close();}
});
