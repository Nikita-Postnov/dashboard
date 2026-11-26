const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const source=html.slice(
  html.indexOf('// Manually maintained, private colleague contacts.'),
  html.indexOf('// ─────── SHARED v1:')
);
const flush=async()=>{for(let i=0;i<12;i++)await new Promise(r=>setImmediate(r));};
function fixture(){
  const dom=new JSDOM('<div id="colleagues-list"></div>',{url:'https://example.test',runScripts:'outside-only'});
  const w=dom.window,requests=[],toasts=[];
  let fails=false;
  let items=[
    {id:1,name:'Анна',position:'QA',contact:'',notes:'',version:1,pinned:false},
    {id:2,name:'Борис',position:'Dev',contact:'',notes:'',version:1,pinned:false},
    {id:3,name:'Яна',position:'QA',contact:'',notes:'',version:1,pinned:true}
  ];
  w.toast=message=>toasts.push(message);
  w.confirm=()=>true;
  w.fetch=async(url,opt={})=>{
    requests.push({url,opt});
    if(opt.method==='PATCH'){
      if(fails)throw new w.TypeError('Нет связи');
      const id=Number(url.split('/').at(-2)),body=JSON.parse(opt.body);
      const item=items.find(x=>x.id===id);
      if(item.version!==body.version)return {ok:false,status:409,json:async()=>({detail:'Конфликт версий'})};
      item.pinned=body.pinned;item.version++;
      return {ok:true,status:200,json:async()=>({ok:true,pinned:item.pinned,version:item.version})};
    }
    return {ok:true,status:200,json:async()=>({ok:true,items:items.map(x=>({...x}))})};
  };
  w.eval(source);
  const cards=()=>[...w.document.querySelectorAll('#colleagues-list .workspace-card')];
  const names=()=>cards().filter(x=>!x.hidden).map(x=>x.querySelector('h3').textContent);
  const card=id=>cards().find(c=>c.querySelector('h3')?.textContent===id);
  return {w,requests,toasts,card,cards,names,fail:v=>fails=v,close:()=>w.close()};
}
test('pin/unpin sorts first, preserves search, uses versioned PATCH',async()=>{
 const f=fixture();
 try{
   await f.w.loadColleagues();
   assert.deepEqual(f.names(),['Яна','Анна','Борис']);
   assert.equal(f.card('Яна').querySelector('.colleague-pin').textContent,'Открепить');
   assert.match(f.card('Яна').textContent,/Закреплён/);
   f.card('Борис').querySelector('.colleague-pin').click();
   await flush();
   assert.deepEqual(f.names(),['Борис','Яна','Анна']);
   const send=f.requests.find(x=>x.opt.method==='PATCH');
   assert.equal(send.url,'/api/colleagues/2/pin');
   assert.deepEqual(JSON.parse(send.opt.body),{pinned:true,version:1});
   assert.equal(f.card('Борис').querySelector('.colleague-pin').getAttribute('aria-pressed'),'true');
   const search=f.w.document.getElementById('colleagues-search');
   search.value='QA';search.dispatchEvent(new f.w.Event('input'));
   assert.deepEqual(f.names(),['Яна','Анна']);
   f.card('Яна').querySelector('.colleague-pin').click();
   await flush();
   assert.equal(f.w.document.getElementById('colleagues-search').value,'QA');
   assert.deepEqual(f.names(),['Анна','Яна']);
   assert.equal(f.requests.filter(x=>x.opt.method==='PATCH').length,2);
 }finally{f.close();}
});
test('network failure keeps pin state and permits another attempt',async()=>{
 const f=fixture();
 try{
   await f.w.loadColleagues();
   f.fail(true);
   f.card('Анна').querySelector('.colleague-pin').click();
   await flush();
   assert.deepEqual(f.names(),['Яна','Анна','Борис']);
   assert.equal(f.card('Анна').querySelector('.colleague-pin').disabled,false);
   assert.equal(f.card('Анна').querySelector('.colleague-pin').getAttribute('aria-pressed'),'false');
   assert.equal(f.toasts.length,1);
   f.fail(false);
   f.card('Анна').querySelector('.colleague-pin').click();
   await flush();
   assert.equal(f.names()[0],'Анна');
 }finally{f.close();}
});
test('bulk selection prevents pin changes and card names remain escaped',async()=>{
 const f=fixture();
 try{
   await f.w.loadColleagues();
   [...f.w.document.querySelectorAll('#colleagues-list button')].find(b=>b.textContent==='Выбрать').click();
   assert.ok(f.cards().every(c=>c.querySelector('.colleague-pin').disabled));
   assert.equal(f.requests.filter(x=>x.opt.method==='PATCH').length,0);
   assert.equal(f.w.document.querySelectorAll('#colleagues-list img').length,0);
 }finally{f.close();}
});
