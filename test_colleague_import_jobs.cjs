const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom'),{IDBFactory}=require('fake-indexeddb');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8'),source=html.slice(html.indexOf('// Manually maintained, private colleague contacts.'),html.indexOf('// ─────── SHARED v1:')),workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const tick=async()=>{for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));};
async function fixture({db=new IDBFactory(),storage={}}={}){
 const dom=new JSDOM('<div id="colleagues-list"></div>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window;let polling='lost',htmlError=false,requests=[];
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};w.indexedDB=db;w.structuredClone=structuredClone;w.Response=Response;w.Headers=Headers;w.Request=Request;w.AbortController=AbortController;w.toast=()=>{};w.confirm=()=>true;w.showTab=()=>{};
 for(const[k,v]of Object.entries(storage))w.localStorage.setItem(k,v);
 w.fetch=async(url,opt={})=>{requests.push({url,opt});const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
 if(url.endsWith('/recognize')){if(htmlError)return new Response('<html>504 Gateway Timeout</html>',{status:504});return json({ok:true,job:opt.headers['X-NPCore-Import-Request']},202);}
 if(url.includes('/recognize/')){if(polling==='lost')throw new w.TypeError('Failed to fetch');if(polling==='missing')return json({detail:'Попытка не найдена'},404);return json({ok:true,status:'done',items:[{name:'Иванов Иван',contact:'00123',position:'QA'}],warnings:[]});}
 return json({ok:true,items:[],revision:'one',today:{order:[],hidden:[],compact:false}});};
 w.eval(source);w.eval(workspace);await w.NPWorkspace.ready;await tick();
 return{w,db,requests,mode:v=>polling=v,htmlError:v=>htmlError=v,el:id=>w.document.getElementById('colleague-import-'+id),btn:text=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===text),save:()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{const k=w.localStorage.key(i);return[k,w.localStorage.getItem(k)];})),close:async()=>{w.dispatchEvent(new w.Event('pagehide'));await tick();w.close();}};
}
test('PDF background polling survives a broken connection and reopening without another upload',async()=>{const f=await fixture();let storage,job;try{
 f.w.colleagueImport();Object.defineProperty(f.el('file'),'files',{value:[new f.w.File(['%PDF-test'],'contacts.pdf')]});f.el('file').dispatchEvent(new f.w.Event('change'));f.btn('Распознать список').click();await tick();assert.match(f.el('error').textContent,/Распознавание продолжается/);assert.ok(f.btn('Получить результат'));job=f.w.NPWorkspace.drafts()['colleague-import-sheet'].importData.recognitionJob;assert.ok(job);f.btn('Закрыть').click();storage=f.save();
 }finally{await f.close();}
 const next=await fixture({db:f.db,storage});try{await next.w.NPWorkspace.openDraft('colleague-import-sheet');next.mode('done');next.btn('Получить результат').click();await tick();assert.equal(next.el('0-name').value,'Иванов Иван');assert.equal(next.requests.filter(r=>r.url.endsWith('/recognize')).length,0);assert.ok(next.requests.some(r=>r.url.endsWith('/recognize/'+job)));assert.equal(next.w.NPWorkspace.drafts()['colleague-import-sheet'].importData.recognitionJob,null);}finally{await next.close();}});
test('HTML proxy errors show the HTTP status and keep the recognition request recoverable',async()=>{const f=await fixture();try{f.w.colleagueImport();Object.defineProperty(f.el('file'),'files',{value:[new f.w.File(['pdf'],'contacts.pdf')]});f.htmlError(true);f.btn('Распознать список').click();await tick();assert.match(f.el('error').textContent,/HTTP 504/);assert.doesNotMatch(f.el('error').textContent,/Не удалось прочитать ответ/);assert.ok(f.w.NPWorkspace.drafts()['colleague-import-sheet'].importData.recognitionJob);f.mode('missing');f.btn('Получить результат').click();await tick();assert.equal(f.w.NPWorkspace.drafts()['colleague-import-sheet'],undefined);assert.ok(f.btn('Распознать список'));}finally{await f.close();}});

test('slow upload keeps its connection past 45 seconds and uses a separate seven-minute deadline',async()=>{const f=await fixture();try{
 const timers=new Map();let next=0,uploadSignal;const originalSet=f.w.setTimeout.bind(f.w),originalClear=f.w.clearTimeout.bind(f.w);
 f.w.setTimeout=(fn,ms)=>{if([420000,45000,15000,30000].includes(ms)){const id=--next;timers.set(id,{fn,ms});return id;}return originalSet(fn,ms);};
 f.w.clearTimeout=id=>{if(timers.has(id))timers.delete(id);else originalClear(id);};
 const originalFetch=f.w.fetch;f.w.fetch=(url,opt={})=>url.endsWith('/recognize')?new Promise((resolve,reject)=>{uploadSignal=opt.signal;opt.signal.addEventListener('abort',()=>reject(new f.w.DOMException('Aborted','AbortError'))); }):originalFetch(url,opt);
 f.w.colleagueImport();Object.defineProperty(f.el('file'),'files',{value:[new f.w.File(['pdf'],'contacts.pdf')]});f.btn('Распознать список').click();await tick();
 assert.deepEqual([...timers.values()].map(t=>t.ms),[420000]);assert.equal(uploadSignal.aborted,false);
 for(const timer of timers.values())if(timer.ms<=45000)timer.fn();assert.equal(uploadSignal.aborted,false);
 [...timers.values()].find(t=>t.ms===420000).fn();await tick();assert.equal(uploadSignal.aborted,true);assert.match(f.el('error').textContent,/передачу файла за 7 минут/);assert.ok(f.w.NPWorkspace.drafts()['colleague-import-sheet'].importData.recognitionJob);
 }finally{await f.close();}});
