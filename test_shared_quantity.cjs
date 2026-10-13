const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom'),{IDBFactory}=require('fake-indexeddb');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8'),workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const tick=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));};
const until=async predicate=>{const deadline=Date.now()+5000;while(!predicate()){if(Date.now()>deadline)throw Error('Timed out waiting for save');await new Promise(r=>setTimeout(r,10));}};
async function fixture({storage={},db=new IDBFactory(),uid=111}={}){
 const dom=new JSDOM('<body><div id="shared-list"></div></body>',{url:'https://test.local',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 let detail={ok:true,id:9,title:'Покупки',kind:'shop',rev:1,members:[],groups:[],role:'editor',items:[{id:1,text:'Картофель',quantity:'1.5',unit:'кг',version:1,done:false}]},offline=false,requests=[];
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:uid}}}};w.indexedDB=db;w.structuredClone=structuredClone;w.Response=Response;w.Headers=Headers;w.Request=Request;w.AbortController=AbortController;
 w._shOpen=9;w.currentTab='shared';w._shReminderBadge=()=>'';w._icon=()=>'';w.toast=()=>{};w.scrollTo=()=>{};w.showTab=()=>{};w.escHtml=s=>{const node=w.document.createElement('span');node.textContent=s;return node.innerHTML;};
 for(const [k,v] of Object.entries(storage))w.localStorage.setItem(k,v);
 w.fetch=async(url,opt={})=>{const path=new URL(url,'https://test.local').pathname;const json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'Content-Type':'application/json'}});
  if(offline)throw new w.TypeError('Нет связи');
  if(path==='/api/shared/9')return json(detail);
  if(path==='/api/workspace/update'){const envelope=JSON.parse(opt.body);requests.push(envelope);const item=detail.items[0];if(envelope.base.version!==item.version)return json({ok:false,conflict:true,error:'Количество изменилось'},409);Object.assign(item,envelope.body,{version:item.version+1});return json({ok:true,version:item.version});}
  return json({ok:true,items:[],lists:[],revision:'one',today:{order:[],hidden:[],compact:false}});
 };
 w.eval(html.slice(html.indexOf('function shQuantityValue('),html.indexOf('async function _shPost(')));
 w.eval(html.slice(html.indexOf('window.shQuantityEdit='),html.indexOf('window.shGroupEdit =')));
 w._shPost=async(url,method,body)=>{const r=await w.fetch(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return r.json();};
 w._shLoadList=async()=>{const data=await w.NPWorkspace.readJson('/api/shared/9');w._shRenderList(w.document.getElementById('shared-list'),data,null);};w.loadShared=w._shLoadList;w.shOpen=w._shLoadList;
 try{w.eval(workspace);await w.NPWorkspace.ready;await tick();await w._shLoadList();await tick();}catch(error){w.close();throw error;}
 return{w,db,requests,detail,el:id=>w.document.getElementById(id),offline:v=>offline=v,type:(id,value)=>{const el=w.document.getElementById(id);el.value=value;el.dispatchEvent(new w.Event('input',{bubbles:true}));},button:text=>[...w.document.querySelectorAll('button')].find(el=>el.textContent===text),storage:()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{const k=w.localStorage.key(i);return[k,w.localStorage.getItem(k)];})),close:async()=>{w.dispatchEvent(new w.Event('pagehide'));await tick();w.close();}};
}
test('quantity controls use decimal steps, custom units and safe explicit edits',async()=>{const f=await fixture();try{
 assert.ok(f.w.document.querySelector('.sh-quantity-controls').textContent.includes('1,5 кг'));await f.w.shQuantityAdjust(1,1);assert.equal(f.detail.items[0].quantity,'1.6');
 f.w.shQuantityEdit(1);f.type('sh-quantity-value','2,75');f.el('sh-quantity-unit').value='custom';f.el('sh-quantity-unit').dispatchEvent(new f.w.Event('change',{bubbles:true}));f.type('sh-quantity-custom','коробки');f.button('Сохранить количество').click();await until(()=>!f.el('shared-quantity-sheet'));await tick();
 assert.equal(f.detail.items[0].quantity,'2.75');assert.equal(f.detail.items[0].unit,'коробки');assert.equal(f.el('shared-quantity-sheet'),null);assert.equal(f.requests[1].base.version,2);
 }finally{await f.close();}});
test('quantity draft survives reopening and is isolated by account',async()=>{const f=await fixture();let storage;try{f.w.shQuantityEdit(1);f.type('sh-quantity-value','3,125');f.button('Закрыть').click();storage=f.storage();assert.equal(f.w.NPWorkspace.drafts()['shared-quantity-sheet:9:1'].fields['sh-quantity-value'],'3,125');}finally{await f.close();}
 const next=await fixture({storage});try{await next.w.NPWorkspace.openDraft('shared-quantity-sheet:9:1');assert.equal(next.el('sh-quantity-value').value,'3,125');assert.equal(next.el('sh-quantity-unit').value,'кг');}finally{await next.close();}
 const other=await fixture({storage,uid:222});try{other.w.shQuantityEdit(1);assert.equal(other.el('sh-quantity-value').value,'1,5');}finally{await other.close();}});
test('offline quantity is durable, previews in the list and sends once after reopening',async()=>{const f=await fixture();let storage;try{f.offline(true);f.w.shQuantityEdit(1);f.type('sh-quantity-value','4,5');f.button('Сохранить количество').click();await until(()=>!f.el('shared-quantity-sheet'));await tick();assert.equal(f.el('shared-quantity-sheet'),null);assert.ok(f.w.document.querySelector('.sh-quantity-controls').textContent.includes('4,5 кг'));assert.equal((await f.w.NPWorkspace.operations()).length,1);storage=f.storage();}finally{await f.close();}
 const next=await fixture({storage,db:f.db});try{await next.w.NPWorkspace.flush();await until(()=>next.detail.items[0].quantity==='4.5');await tick();assert.equal(next.detail.items[0].quantity,'4.5');assert.equal((await next.w.NPWorkspace.operations()).length,0);assert.equal(next.requests.length,1);}finally{await next.close();}});
