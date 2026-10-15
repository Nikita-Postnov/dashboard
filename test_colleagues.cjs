const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const source=html.slice(html.indexOf('// Manually maintained, private colleague contacts.'),html.indexOf('// ─────── SHARED v1:'));
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
test('colleague CRUD escapes text and retains fields on network failure',async()=>{
 const dom=new JSDOM('<body><div id="colleagues-list"></div>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window;
 let items=[],requests=[],failed=false;w.confirm=()=>true;w.toast=()=>{};w._focusField=e=>e.focus();
 w.fetch=async(url,opt)=>{const body=opt.body?JSON.parse(opt.body):null;requests.push({url,method:opt.method,body});if(failed)throw new w.TypeError('Нет связи');if(opt.method==='POST')items.push({...body,id:1,version:1});if(opt.method==='PUT')items=[{...body,id:1,version:2}];if(opt.method==='DELETE')items=[];return {ok:true,json:async()=>({ok:true,items})};};
 w.eval(source);const btn=t=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===t);
 try{await w.loadColleagues();btn('Добавить коллегу').click();assert.equal(w.document.activeElement.id,'colleague-name');w.document.getElementById('colleague-name').value='<img src=x onerror=evil()> Игорь';w.document.getElementById('colleague-contact').value='@igor';failed=true;btn('Сохранить').click();await flush();assert.ok(w.document.getElementById('colleagues-sheet'));assert.equal(w.document.getElementById('colleague-contact').value,'@igor');failed=false;btn('Повторить сохранение').click();await flush();assert.equal(w.document.querySelectorAll('img').length,0);assert.equal(w.document.getElementById('colleagues-sheet'),null);btn('Изменить').click();w.document.getElementById('colleague-name').value='Игорь';btn('Сохранить').click();await flush();assert.equal(requests.find(r=>r.method==='PUT').body.version,1);btn('Удалить').click();await flush();assert.equal(items.length,0);}finally{dom.window.close();}
});
test('storage links and controls have white text',()=>{const style=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));const dom=new JSDOM('<style>'+style+'</style><div id="storage-list"><a href="#">Файл</a><button class="sys-btn">Сервер</button></div>');try{for(const el of dom.window.document.querySelectorAll('a,button'))assert.equal(dom.window.getComputedStyle(el).color,'rgb(255, 255, 255)');}finally{dom.window.close();}});
test('colleague buttons and cards use the application theme and spaced actions',async()=>{
 const style=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const dom=new JSDOM('<style>'+style+'</style><div id="colleagues-list"></div>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window;
 try{w.document.documentElement.id='npcore-miniapp';w.toast=()=>{};w.fetch=async()=>({ok:true,json:async()=>({ok:true,items:[{id:1,name:'Анна'}]})});w.eval(source);await w.loadColleagues();const add=w.document.querySelector('.colleague-primary'),actions=w.document.querySelector('.colleague-actions');assert.equal(w.getComputedStyle(add).borderRadius,'8px');assert.equal(w.getComputedStyle(actions).gap,'8px');assert.equal(w.getComputedStyle(w.document.querySelector('.workspace-card')).borderRadius,'14px');assert.equal(w.getComputedStyle(w.document.querySelector('.colleague-delete')).getPropertyValue('--np-control-foreground'),'var(--np-danger-text)');}finally{w.close();}
});

test('colleague search matches FIO substrings and position word starts',async()=>{
 const dom=new JSDOM('<body><div id="colleagues-list"></div>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window;
 const people=[
  {id:1,name:'Поляков Пётр',position:'Ведущий инженер',contact:'8 (999) 123-45-67',notes:'Резервный контакт',version:1},
  {id:2,name:'Ленская Мария Анатольевна',position:'«92» Помощник исполнительного директора',contact:'',notes:'',version:1},
  {id:3,name:'Рассказов Владимир Владимирович',position:'Исполнительный директор',contact:'',notes:'',version:1},
  {id:4,name:'Сидоров Алексей',position:'Главный полиграфист',contact:'',notes:'',version:1}
 ];
 w.fetch=async()=>({ok:true,json:async()=>({ok:true,items:people})});
 try{
  w.eval(source);await w.loadColleagues();
  const input=w.document.getElementById('colleagues-search');
  const found=query=>{
   input.value=query;input.dispatchEvent(new w.Event('input',{bubbles:true}));
   return [...w.document.querySelectorAll('#colleagues-list .workspace-card')]
    .filter(card=>!card.hidden).map(card=>card.querySelector('h3').textContent).sort();
  };
  assert.deepEqual(found('Пол'),['Поляков Пётр','Сидоров Алексей']);
  assert.deepEqual(found('олн'),[]);
  assert.deepEqual(found('дир'),['Ленская Мария Анатольевна','Рассказов Владимир Владимирович']);
  assert.deepEqual(found('енск'),['Ленская Мария Анатольевна']);
  assert.deepEqual(found('инжен'),['Поляков Пётр']);
  assert.deepEqual(found('999123'),['Поляков Пётр']);
  assert.deepEqual(found('резерв'),['Поляков Пётр']);
 }finally{w.close();}
});
