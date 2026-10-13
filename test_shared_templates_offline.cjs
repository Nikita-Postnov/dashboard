const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom'),{IDBFactory}=require('fake-indexeddb');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8'),source=html.slice(html.indexOf('// Private shared-list templates'),html.indexOf('// ─────── SHARED v1:')),workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const tick=async()=>{for(let n=0;n<20;n++)await new Promise(r=>setImmediate(r));};
async function fixture({db=new IDBFactory(),storage={},uid=111,offline=false}={}){
 const dom=new JSDOM('<body>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window;
 let unavailable=offline,rejected=false,requests=[];
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:uid}}}};w.indexedDB=db;w.structuredClone=structuredClone;w.Response=Response;w.Headers=Headers;w.Request=Request;w.AbortController=AbortController;w.toast=()=>{};w.showTab=()=>{};w.shOpen=async()=>{};w.shQuantityCaption=i=>(i.quantity||'1')+' '+(i.unit||'шт');
 for(const[k,v]of Object.entries(storage))w.localStorage.setItem(k,v);
 w.fetch=async(url,opt={})=>{requests.push({url,opt});if(unavailable)throw new w.TypeError('Failed to fetch');const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});if(url==='/api/shared/templates'){if(rejected)return json({detail:'Нет доступа'},403);return json({ok:true,templates:[{id:7,title:'Личный шаблон Анны',version:1,kind:'todo',groups:[],items:[{text:'Личная задача',group:null}]}]});}return json({ok:true,id:99,items:[],revision:'one',today:{order:[],hidden:[],compact:false}});};
 w.eval(source);w.eval(workspace);await w.NPWorkspace.ready;await tick();
 return{w,db,requests,offline:v=>unavailable=v,rejected:v=>rejected=v,save:()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{const k=w.localStorage.key(i);return[k,w.localStorage.getItem(k)];})),close:async()=>{w.dispatchEvent(new w.Event('pagehide'));await tick();w.close();}};
}
function button(w,selector,text){return[...w.document.querySelectorAll(selector+' button')].find(b=>b.textContent===text);}
test('first opening without a connection shows all six built-ins and a selected preset is visible in drafts',async()=>{
 const f=await fixture({offline:true});let storage;
 try{await f.w.shTemplates();assert.equal(f.w.document.querySelectorAll('[data-template-kind="preset"]').length,6);assert.ok(f.w.document.querySelector('#shared-templates-sheet .sh-template-controls').textContent.includes('Мои черновики'));assert.doesNotMatch(f.w.document.body.textContent,/Failed to fetch/);assert.match(f.w.document.getElementById('shared-templates-sheet').textContent,/без связи/);
 f.w.document.querySelector('[data-template-kind="preset"] button').click();await tick();assert.ok(f.w.NPWorkspace.drafts()['shared-template-sheet']);assert.match(f.w.document.getElementById('workspace-drafts').textContent,/1/);
 button(f.w,'#shared-template-sheet','Мои черновики').click();await tick();assert.match(f.w.document.getElementById('workspace-sheet').textContent,/Продукты на неделю/);storage=f.save();
 }finally{await f.close();}
 const next=await fixture({db:f.db,storage,offline:true});try{await next.w.NPWorkspace.openDraft('shared-template-sheet');assert.equal(next.w.document.getElementById('shared-template-title').value,'Продукты на неделю');assert.match(next.w.document.getElementById('shared-template-sheet').textContent,/Картофель — 2 кг/);button(next.w,'#shared-template-sheet','Создать список').click();await tick();assert.match(next.w.document.getElementById('shared-template-sheet').textContent,/Нет связи/);assert.ok(next.w.NPWorkspace.drafts()['shared-template-sheet'].templateData.uncertain);}finally{await next.close();}
});
test('personal catalog survives reopening without connection and cannot cross accounts',async()=>{
 const f=await fixture();try{await f.w.shTemplates();assert.match(f.w.document.getElementById('shared-templates-sheet').textContent,/Личный шаблон Анны/);}finally{await f.close();}
 const next=await fixture({db:f.db,offline:true});try{await next.w.shTemplates();assert.match(next.w.document.getElementById('shared-templates-sheet').textContent,/Личный шаблон Анны/);assert.match(next.w.document.getElementById('shared-templates-sheet').textContent,/сохранённой копии/);}finally{await next.close();}
 const other=await fixture({db:f.db,uid:222,offline:true});try{await other.w.shTemplates();assert.doesNotMatch(other.w.document.getElementById('shared-templates-sheet').textContent,/Личный шаблон Анны/);assert.equal(other.w.document.querySelectorAll('[data-template-kind="preset"]').length,6);}finally{await other.close();}
});
test('rejected authentication removes personal snapshots but leaves public built-ins',async()=>{
 const f=await fixture();try{await f.w.shTemplates();f.rejected(true);await f.w.shTemplates();assert.doesNotMatch(f.w.document.getElementById('shared-templates-sheet').textContent,/Личный шаблон Анны/);f.offline(true);await f.w.shTemplates();assert.doesNotMatch(f.w.document.getElementById('shared-templates-sheet').textContent,/Личный шаблон Анны/);assert.equal(f.w.document.querySelectorAll('[data-template-kind="preset"]').length,6);}finally{await f.close();}
});
