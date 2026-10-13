const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8'),source=html.slice(html.indexOf('// Private shared-list templates'),html.indexOf('// ─────── SHARED v1:'));
const tick=async()=>{for(let i=0;i<16;i++)await new Promise(r=>setImmediate(r));};
function fixture(){const dom=new JSDOM('<body>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window,requests=[];
 const preset={id:'groceries-week',title:'Продукты на неделю',version:1,description:'Готовые покупки',kind:'shop',groups:[{title:'Овощи'}],items:[{text:'Картофель',group:0,quantity:'2',unit:'кг'}]},personal={...preset,id:7,title:'Мой шаблон'};
 let draft=null,lost=false,opened=null;
 w.shQuantityCaption=i=>i.quantity+' '+i.unit;w.NPWorkspace={drafts:()=>draft?{'shared-template-sheet':{templateData:draft}}:{},saveSharedTemplateDraft:value=>draft=JSON.parse(JSON.stringify(value)),clearContext:()=>draft=null};w.toast=()=>{};w.confirm=()=>true;w.shOpen=async id=>opened=id;
 w.fetch=async(url,opt={})=>{requests.push({url,opt});if(opt.method==='POST'&&lost)throw Error('Нет ответа');return{ok:true,status:200,json:async()=>({ok:true,id:99,presets:[preset],templates:[personal]})};};w.eval(source);
 return{w,requests,preset,setLost:value=>lost=value,draft:()=>draft,opened:()=>opened,btn:text=>[...w.document.querySelectorAll('#shared-template-sheet button')].find(b=>b.textContent===text),close:()=>w.close()};
}
test('built-in templates have a separate catalog and an editable preview before creation',async()=>{const f=fixture();try{
 await f.w.shTemplates();const builtin=f.w.document.querySelector('[data-template-kind="preset"]'),personal=f.w.document.querySelector('[data-template-kind="personal"]');
 assert.equal(builtin.querySelectorAll('button').length,1);assert.equal(personal.querySelectorAll('button').length,2);assert.ok(f.w.document.querySelector('[aria-label="Готовые шаблоны"]'));assert.ok(f.w.document.querySelector('[aria-label="Мои шаблоны"]'));
 builtin.querySelector('button').click();assert.equal(f.requests.length,1);assert.match(f.w.document.getElementById('shared-template-sheet').textContent,/Картофель — 2 кг/);f.w.document.getElementById('shared-template-title').value='Покупки для дома';f.btn('Создать список').click();f.btn('Создать список').click();await tick();
 const post=f.requests.filter(r=>r.opt.method==='POST');assert.equal(post.length,1);assert.equal(post[0].url,'/api/shared/templates/presets/groceries-week/create');assert.equal(JSON.parse(post[0].opt.body).title,'Покупки для дома');assert.equal(f.opened(),99);
 }finally{f.close();}});
test('a lost built-in creation reply restores its exact route and request without a second list',async()=>{const f=fixture();try{
 await f.w.shTemplates();f.w.document.querySelector('[data-template-kind="preset"] button').click();f.setLost(true);f.btn('Создать список').click();await tick();const original=f.requests.find(r=>r.opt.method==='POST');assert.equal(f.w.document.getElementById('shared-template-title').disabled,true);f.btn('Закрыть').click();f.w.shTemplateResume(f.draft());f.setLost(false);f.btn('Создать список').click();await tick();const post=f.requests.filter(r=>r.opt.method==='POST');assert.equal(post[1].url,original.url);assert.deepEqual(JSON.parse(post[1].opt.body),JSON.parse(original.opt.body));assert.equal(f.draft(),null);
 }finally{f.close();}});
