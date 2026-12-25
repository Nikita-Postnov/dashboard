const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
// Finance buttons are rendered from a lazily loaded module, not inline HTML.
const actionMarkup=html+'\n'+fs.readFileSync(__dirname+'/miniapp_finance.js','utf8');
const source=html.slice(html.indexOf('(function floatingControlLayout()'),html.indexOf('</script>',html.indexOf('(function floatingControlLayout()')));
function fixture(width,height){
 const d=new JSDOM('<body><button id="qadd-fab"></button><button id="fab"></button><button id="scroll-top"></button><div id="sel-bar"></div><div id="undo-bar"></div></body>',{runScripts:'outside-only'}),w=d.window;
 Object.defineProperty(w,'innerWidth',{value:width,writable:true});Object.defineProperty(w,'innerHeight',{value:height,writable:true});
 w.Telegram={WebApp:{safeAreaInset:{top:28,bottom:24},contentSafeAreaInset:{top:0,bottom:0},onEvent:()=>{}}};
 let callback,scheduled=0;w.requestAnimationFrame=fn=>{scheduled++;callback=fn;return scheduled;};
 for(const [id,size]of [['qadd-fab',44],['fab',44],['scroll-top',44]]){const el=w.document.getElementById(id);el.style.left=(width-62)+'px';el.style.top=(height-110)+'px';el.getBoundingClientRect=()=>{let left=parseFloat(el.style.left),top=parseFloat(el.style.top);return{left,top,width:size,height:size,right:left+size,bottom:top+size};};}
 w.document.getElementById('sel-bar').getBoundingClientRect=()=>({left:12,right:width-12,top:height-108,bottom:height-16,height:92});
 w.document.getElementById('undo-bar').getBoundingClientRect=()=>{let bottom=height-(parseFloat(w.document.getElementById('undo-bar').style.bottom)||16);return{left:12,right:width-12,top:bottom-52,bottom,height:52};};
 w.eval(source);return{d,w,scheduled:()=>scheduled,flush(){if(callback){let f=callback;callback=null;f();}}};
}
function separated(a,b){return a.right+10<=b.left||b.right+10<=a.left||a.bottom+10<=b.top||b.bottom+10<=a.top;}
function check(f){const boxes=['qadd-fab','fab','scroll-top'].map(id=>f.w.document.getElementById(id).getBoundingClientRect());for(let i=0;i<boxes.length;i++){const b=boxes[i];assert.ok(b.left>=8&&b.right<=f.w.innerWidth-8);assert.ok(b.top>=36&&b.bottom<=f.w.innerHeight-32);for(let j=i+1;j<boxes.length;j++)assert.ok(separated(b,boxes[j]),JSON.stringify(boxes));}return boxes;}
test('saved quick button position cannot overlap create or scroll-top controls at phone sizes',()=>{
 for(const [width,height]of [[320,568],[360,640],[390,844],[412,915],[844,390]]){const f=fixture(width,height);try{f.flush();check(f);}finally{f.d.window.close();}}
});
test('idle mouse motion never schedules floating layout, dragging does',()=>{
 const f=fixture(390,844);try{
  f.flush();
  const before=f.scheduled();
  for(let i=0;i<50;i++)f.w.document.dispatchEvent(new f.w.Event('pointermove'));
  assert.equal(f.scheduled(),before,'idle mouse motion must not request layout frames');
  f.w.document.getElementById('qadd-fab').classList.add('dragging');
  f.w.document.dispatchEvent(new f.w.Event('pointermove'));
  assert.equal(f.scheduled(),before+1,'moving a dragged button still requests one frame');
  f.flush();
 }finally{f.d.window.close();}
});
test('floating create and scroll-top buttons respect visibility on other tabs and at page top',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const rule=css.match(/#npcore-miniapp body button:is\(#fab,#qadd-fab,#scroll-top\)\s*\{([^}]+)\}/);
 assert.ok(rule,'floating control geometry rule exists');
 assert.doesNotMatch(rule[1],/display\s*:\s*inline-flex\s*!important/,'CSS must not override dynamic display:none');
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head>'+
   '<body><button id="fab" class="fab" style="display:none">+</button>'+
   '<button id="qadd-fab">✨</button>'+
   '<button id="scroll-top" style="display:none">↑</button></body></html>');
 try{
  const doc=d.window.document,style=el=>d.window.getComputedStyle(el);
  const fab=doc.getElementById('fab'),top=doc.getElementById('scroll-top'),quick=doc.getElementById('qadd-fab');
  assert.equal(style(fab).display,'none','create stays hidden on other tabs');
  assert.equal(style(top).display,'none','scroll-top stays hidden at the top');
  assert.equal(style(quick).display,'inline-flex','quick capture remains visible');
  fab.style.display='';
  assert.equal(style(fab).display,'inline-flex','create appears on reminders, notes, tasks');
  fab.style.display='none';
  assert.equal(style(fab).display,'none','create hides after leaving a creation tab');
  top.style.display='block';
  assert.equal(style(top).display,'block','scroll-top appears only when the scroll handler enables it');
  top.style.display='none';
  assert.equal(style(top).display,'none','scroll-top hides again');
 }finally{d.window.close();}
});

test('selection and undo bars stack and floating buttons stay clear after drag and resizing',()=>{
 const f=fixture(360,740);try{f.w.document.getElementById('sel-bar').classList.add('show');f.w.document.getElementById('undo-bar').classList.add('show');f.flush();const bars=['sel-bar','undo-bar'].map(id=>f.w.document.getElementById(id).getBoundingClientRect());assert.ok(separated(...bars));for(const box of check(f))for(const bar of bars)assert.ok(separated(box,bar));
 const q=f.w.document.getElementById('qadd-fab');q.style.top=f.w.document.getElementById('fab').style.top;q.style.left=f.w.document.getElementById('fab').style.left;q.dispatchEvent(new f.w.Event('pointerup',{bubbles:true}));f.flush();check(f);
 f.w.innerWidth=320;f.w.innerHeight=600;f.w.dispatchEvent(new f.w.Event('resize'));f.flush();check(f);
 }finally{f.d.window.close();}
});
test('action rows wrap on narrow screens and fixed icon controls keep zero padding',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));const d=new JSDOM('<html id="npcore-miniapp"><style>'+css+'</style><body><div class="modal-buttons"><button>Длинное название кнопки</button><button>Сохранить</button></div><button id="fs-btn"></button></body></html>');try{assert.equal(d.window.getComputedStyle(d.window.document.querySelector('.modal-buttons')).flexWrap,'wrap');assert.equal(d.window.getComputedStyle(d.window.document.getElementById('fs-btn')).padding,'0px');}finally{d.window.close();}
});

test('Today sections remain viewport-sized when the list is display:contents',()=>{
 const match=html.match(/<style>\s*(#npcore-miniapp body #workspace-today[\s\S]*?)<\/style>/);
 assert.ok(match,'responsive Today CSS exists');
 for(const width of [320,375,390]){
  const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+match[1]+'</style></head><body><div class="tabs"></div><div id="workspace-bar"></div><section id="workspace-today"><button id="workspace-today-settings">⚙ Мой экран</button><div id="today-list" style="display:contents"><div class="today-sec"><div class="today-card"><span class="text">Длинная задача</span><span class="today-list-label">very-long-no-spaces-label-to-check-wrapping</span></div></div></div></section></body></html>');
  try{
   const w=d.window,styles=w.getComputedStyle.bind(w),doc=w.document;
   doc.documentElement.style.width=width+'px';
   const sec=doc.querySelector('.today-sec'),card=doc.querySelector('.today-card');
   assert.equal(styles(doc.documentElement).overflowX,'clip');
   assert.equal(styles(doc.body).overflowX,'clip');
   assert.equal(styles(doc.body).maxWidth,'100%');
   assert.equal(styles(doc.querySelector('#workspace-today')).maxWidth,'100%');
   assert.equal(styles(doc.querySelector('#workspace-today-settings')).width,'100%');
   for(const el of [sec,card]){
    assert.equal(styles(el).maxWidth,'100%');
    assert.match(styles(el).minWidth,/^0(?:px)?$/);
   }
   assert.equal(styles(sec).width,'100%');
   assert.equal(styles(doc.querySelector('.today-list-label')).whiteSpace,'normal');
   assert.equal(styles(doc.querySelector('.today-list-label')).overflowWrap,'anywhere');
  }finally{d.window.close();}
 }
});

test('Today uses one grid column despite the global button-row wrapping selector',()=>{
 const css=html.match(/<style>\s*(#npcore-miniapp body #workspace-today[\s\S]*?)<\/style>/)?.[1];
 assert.ok(css);
 // JSDOM does not reliably honor !important when a later style element conflicts.
 // The priority check below covers the actual browser's later legacy flex rule.
 assert.match(css,/#workspace-today\{display:grid!important;/);
 for(const width of [320,360,390]){
  const d=new JSDOM('<html id="npcore-miniapp"><head><style>#workspace-today{display:flex;flex-direction:column}</style><style>'+css+'</style></head><body><section id="workspace-today"><button id="workspace-today-settings">Мой экран</button><div id="today-list" style="display:contents"><div class="today-sec">Запланировано</div></div><details id="shared-widget" open><summary>Общий список</summary><select><option>Дела</option></select></details><details id="cd-box"><summary>Обратный отсчёт</summary></details><details id="fx-box"><summary>Конвертер валют</summary></details><div id="today-qr"><button>Камера</button><button>Галерея</button></div></section></body></html>');
  try {
   const w=d.window,doc=w.document,host=doc.getElementById('workspace-today'),style=w.getComputedStyle(host);
   doc.documentElement.style.width=width+'px';
   assert.equal(style.display,'grid');
   assert.equal(style.gridTemplateColumns,'minmax(0,1fr)');
   for(const id of ['workspace-today-settings','shared-widget','cd-box','fx-box','today-qr']){
    const item=w.getComputedStyle(doc.getElementById(id));
    assert.equal(item.width,'100%',id+' width at '+width);
    assert.equal(item.maxWidth,'100%',id+' max width at '+width);
    assert.match(item.minWidth,/^0(?:px)?$/,id+' min width at '+width);
   }
   host.querySelector('#cd-box').style.order='3';
   host.querySelector('#fx-box').style.order='2';
   assert.equal(w.getComputedStyle(doc.getElementById('fx-box')).order,'2');
  } finally {d.window.close();}
 }
});

test('shared-list remove button stays compact and add button stays 44px square',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 assert.match(html, /class="sh-chip-remove" onclick="shKick/);
 assert.match(html, /class="sh-add-submit" onclick="shAdd/);
 for(const width of [320,360,390]){
  const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body><div id="shared-list"><div class="sh-people"><span class="sh-chip">Соня<button class="sh-chip-remove" aria-label="Убрать">✕</button></span></div><div class="sh-add"><input id="sh-add-in"><button class="sh-add-submit" aria-label="Добавить">+</button></div></div></body></html>');
  try{
   const w=d.window,doc=w.document;doc.documentElement.style.width=width+'px';
   const row=w.getComputedStyle(doc.querySelector('.sh-add'));
   const input=w.getComputedStyle(doc.getElementById('sh-add-in'));
   assert.equal(row.flexWrap,'nowrap');
   assert.match(input.minWidth,/^0(?:px)?$/);
   const chip=w.getComputedStyle(doc.querySelector('.sh-chip'));
   assert.equal(chip.minHeight,'32px');
   for(const [klass,size,fontSize] of [['sh-chip-remove',28,'16px'],['sh-add-submit',44,'24px']]){
    const button=w.getComputedStyle(doc.querySelector('.'+klass));
    for(const key of ['width','height','minWidth','maxWidth','minHeight','maxHeight'])assert.equal(button[key],size+'px',klass+' '+key+' at '+width);
    assert.equal(button.fontSize,fontSize);
    assert.equal(button.padding,'0px');
   }
   assert.match(css, /\.sh-chip \.sh-chip-remove\{flex:0 0 28px!important;/);
   assert.match(css, /\.sh-add \.sh-add-submit\{flex:0 0 44px!important;/);
  }finally{d.window.close();}
 }
});

test('Today-only settings and cards hide when the Today tab is inactive',()=>{
 const css=html.match(/<style>\s*(#npcore-miniapp body #workspace-today[\s\S]*?)<\/style>/)?.[1];
 assert.ok(css,'Today responsive stylesheet must exist');
 assert.match(css,/#npcore-miniapp body #workspace-today\{display:grid!important;/);
 assert.match(css,/#npcore-miniapp body #workspace-today\[hidden\]\{display:none!important\}/);
 const workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
 assert.match(workspace,/const show = typeof currentTab === 'undefined' \|\| currentTab === 'today';/);
 assert.match(workspace,/if \(host.hidden === show\) host.hidden = !show;/);
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body><section id="workspace-today"><button id="workspace-today-settings">Мой экран</button><div class="today-card">Сегодня</div></section></body></html>');
 try {
  const doc=d.window.document,host=doc.getElementById('workspace-today');
  assert.equal(d.window.getComputedStyle(host).display,'grid');
  host.hidden=true;
  assert.equal(d.window.getComputedStyle(host).display,'none');
  assert.ok(host.contains(doc.getElementById('workspace-today-settings')));
  host.hidden=false;
  assert.equal(d.window.getComputedStyle(host).display,'grid');
 } finally {d.window.close();}
});

test('all inline add buttons stay square across MiniApp tabs at phone widths',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const cases=[
  {name:'expenses and subscriptions',row:'subs-quick',id:'exp-in'},
  {name:'shopping',row:'shop-add',id:'shop-in'},
  {name:'new shared list',row:'sh-new',id:'sh-new-title',extra:'<select><option>🛒</option></select>'},
  {name:'shared list items',row:'sh-add',id:'sh-add-in',button:'class="sh-add-submit"',parent:'shared-list'},
  {name:'dictionary',row:'wd-add',id:'wd-in',extra:'<button class="wd-own-btn">Своё</button>',button:'id="wd-btn"'},
  {name:'new checklist',row:'rem-toolbar',id:'new-check-name',after:'<button>Шаблоны</button>'},
  {name:'checklist entry',row:'test-entry',id:'add-check-0'},
  {name:'checklist subentry',row:'test-subentry',id:'add-sub-0-0'},
  {name:'QA notes',row:'test-qa',id:'qa-note-search'}
 ];
 for(const width of [320,360,390]){
  let markup=cases.map((x,i)=>{const row='<div data-case="'+i+'" class="'+x.row+'"><input id="'+x.id+'" value="текст">'+(x.extra&&!x.id.startsWith('wd-')?x.extra:'')+'<button '+(x.button||'')+' aria-label="Добавить">+</button>'+(x.id==='wd-in'?x.extra:'')+(x.after||'')+'</div>';return x.parent?'<div id="'+x.parent+'">'+row+'</div>':row;}).join('');
  const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+markup+'</body></html>');
  try {
   const w=d.window,doc=w.document;doc.documentElement.style.width=width+'px';
   for(const [i,item] of cases.entries()){
    const row=doc.querySelector('[data-case="'+i+'"]');
    const button=row.querySelector('[aria-label="Добавить"]');
    const style=w.getComputedStyle(button);
    const wrapper=w.getComputedStyle(row);
    const input=w.getComputedStyle(row.querySelector('input'));
    assert.equal(wrapper.flexWrap,'nowrap',item.name+' wrapping at '+width);
    assert.match(input.minWidth,/^0(?:px)?$/,item.name+' input minWidth');
    for(const key of ['width','minWidth','maxWidth','height','minHeight','maxHeight'])
     assert.equal(style[key],'44px',item.name+' '+key+' at '+width);
    assert.equal(style.padding,'0px',item.name+' padding at '+width);
   }
  } finally {d.window.close();}
 }
});

test('shared task and purchase photo picker never collapses alongside the add control',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 assert.match(html,/id="sh-add-photo" onclick="NPSharedImages\.chooseNewPhoto\(\)"/);
 for(const width of [320,360,390]){
  const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body><div id="shared-list"><div class="sh-add"><input id="sh-add-in"><button id="sh-add-photo" aria-label="Прикрепить фото">📎</button><button class="sh-add-submit" aria-label="Добавить">+</button></div></div></body></html>');
  try{
   const doc=d.window.document,style=el=>d.window.getComputedStyle(el);
   doc.documentElement.style.width=width+'px';
   const row=doc.querySelector('.sh-add'),input=doc.getElementById('sh-add-in');
   assert.equal(style(row).flexWrap,'nowrap');
   assert.match(style(input).minWidth,/^0(?:px)?$/);
   for(const selector of ['#sh-add-photo','.sh-add-submit']){
    const button=style(doc.querySelector(selector));
    for(const key of ['width','minWidth','maxWidth','height','minHeight','maxHeight'])
     assert.equal(button[key],'44px',selector+' '+key+' at '+width);
    assert.equal(button.padding,'0px');
   }
  }finally{d.window.close();}
 }
});

test('NPCore primary, neutral and destructive buttons use shared semantic themes',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+
 '<button id="regular">Обычная</button>'+
 '<button id="primary" class="np-action-primary">Добавить</button>'+
 '<button id="event" class="cd-add-btn np-action-primary">+ Событие</button>'+
 '<button id="meter" class="mtr-add np-action-primary">Добавить счётчик</button>'+
 '<button id="danger" class="np-action-danger">Удалить</button>'+
 '<button id="icon-danger" class="np-danger-icon">✕</button>'+
 '<button id="delete" class="icon-btn del">🗑</button>'+
 '</body></html>');
 try{
  const w=d.window,by=id=>w.getComputedStyle(w.document.getElementById(id));
  assert.equal(by('regular').getPropertyValue('--np-control-background').trim(),'var(--overlay)');
  for(const id of ['primary','event','meter']){
   assert.equal(by(id).getPropertyValue('--np-control-background').trim(),'var(--btn)',id);
   assert.equal(by(id).minHeight,'44px',id);
  }
  for(const id of ['danger','icon-danger','delete']){
   assert.equal(by(id).getPropertyValue('--np-control-background').trim(),'var(--np-danger-background)',id);
   assert.equal(by(id).getPropertyValue('--np-control-foreground').trim(),'var(--np-danger-text)',id);
  }
  assert.equal(by('icon-danger').width,'34px');
  assert.equal(by('icon-danger').padding,'0px');
 }finally{d.window.close();}
});

test('all native MiniApp dropdowns use one 44px-high theme-controlled style',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const markup='<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+
 '<select id="a"><option>Обычный</option></select>'+
 '<div class="sh-new"><select id="b"><option>Общий список</option></select></div>'+
 '<div class="modal"><select id="c"><option>Диалог</option></select></div>'+
 '<div class="mtr-set"><select id="d"><option>Счётчики</option></select></div></body></html>';
 const d=new JSDOM(markup);
 try{
  for(const id of ['a','b','c','d']){
   const style=d.window.getComputedStyle(d.window.document.getElementById(id));
   assert.equal(style.minHeight,'44px',id);
   assert.equal(style.borderRadius,'8px',id);
   assert.equal(style.fontSize,'14px',id);
   assert.equal(style.padding,'7px 10px',id);
  }
 }finally{d.window.close();}
});

test('dangerous commands and add actions are explicitly tagged in their tab markup',()=>{
 for(const snippet of [
  'class="btn-primary" onclick="NPReceipts.add()"',
  'id="receipt-delete" class="btn-secondary np-action-danger"',
  'class="np-action-primary" onclick="shGroupEdit()"',
  'class="np-action-primary" onclick="shPicker()"',
  'class="np-action-danger" onclick="shArchive(',
  'class="mtr-add np-action-primary" onclick="mtrAddOpen()"',
  'class="np-danger-icon" onclick="mtrDelReading(',
  'class="np-action-danger" onclick="mtrDel(',
  'class="np-action-danger" onclick="cdDel('
 ])assert.ok(actionMarkup.includes(snippet),'Missing semantic action: '+snippet);
});

test('all major create, save and delete actions share semantic classes',()=>{
 const workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
 for(const literal of [
  'class="btn-primary" onclick="expEdit(null)"',
  'class="np-action-primary" onclick="gptNewChat()"',
  'class="cd-add-btn np-action-primary"',
  "save.className='np-action-primary'",
  "saveButton.className='np-action-primary'",
  "addDuplicate.className='np-action-primary'",
  "createFromTemplate.className='np-action-primary'",
  "deleteTemplate.className='np-action-danger'",
  "cancel.className='np-action-danger'",
  'class="np-action-danger" onclick="shClear(',
  'class="np-action-danger" onclick="shLeave(',
  'class="np-action-danger" onclick="mtrDel('
 ])assert.ok(actionMarkup.includes(literal),'Expected unified action: '+literal);
 for(const literal of [
  "removeDraft.className='np-action-danger'",
  "removeQueued.className='np-action-danger'",
  "yes.className='np-action-danger'"
 ])assert.ok(workspace.includes(literal),'Expected unified workspace action: '+literal);
});

test('tabs keep equal-width grid cells, including an incomplete last row',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 for(const width of [320,360,390,412]){
  const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body><div class="tabs"><button class="tab">Сегодня</button><button class="tab">Заметки</button><button class="tab">Задачи</button><button class="tab">Игра</button></div></body></html>');
  try{
   const doc=d.window.document;doc.documentElement.style.width=width+'px';
   const tabs=d.window.getComputedStyle(doc.querySelector('.tabs'));
   assert.equal(tabs.display,'grid',width+'px');
   assert.match(tabs.gridTemplateColumns,/repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
   for(const button of doc.querySelectorAll('.tabs > button')){
    const style=d.window.getComputedStyle(button);
    assert.equal(style.width,'100%');
    assert.match(style.minWidth,/^0(?:px)?$/);
    assert.equal(style.minHeight,'60px');
   }
  }finally{d.window.close();}
 }
});

test('each tab centers its emoji above a single-line title while keeping counters',()=>{
 const start=html.indexOf('<div class="tabs">');
 const htmlTabs=html.slice(start,html.indexOf('</div>',start)+6);
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+htmlTabs+'</body></html>');
 try{
  const w=d.window,buttons=[...w.document.querySelectorAll('.tabs > .tab')];
  const tabIds = buttons.map(button => button.dataset.tab);
  assert.equal(new Set(tabIds).size,tabIds.length,'each tab must have a unique ID');
  assert.equal(buttons.length,33);
  assert.ok(tabIds.includes('dayplans') && tabIds.includes('calculator') && tabIds.includes('inbox'));
  for(const button of buttons){
   const icon=button.querySelector(':scope > .tab-icon');
   const label=button.querySelector(':scope > .tab-label');
   assert.ok(icon&&label,button.dataset.tab+' is missing emoji or label');
   assert.ok(icon.textContent.trim());
   assert.ok(label.textContent.trim());
   assert.equal(icon.getAttribute('aria-hidden'),'true');
   assert.equal(button.children[0],icon);
   assert.equal(button.children[1],label);
   const style=w.getComputedStyle(button);
   assert.equal(style.flexDirection,'column');
   assert.equal(style.alignItems,'center');
   assert.equal(w.getComputedStyle(icon).textAlign,'center');
   assert.equal(w.getComputedStyle(label).textAlign,'center');
   assert.equal(w.getComputedStyle(label).whiteSpace,'nowrap');
   const counter=button.querySelector(':scope > .counter');
   if(counter)assert.equal(w.getComputedStyle(counter).position,'absolute');
  }
  assert.equal(buttons.filter(b=>b.classList.contains('active')).length,1);
  assert.equal(buttons.find(b=>b.dataset.tab==='today').querySelector('.tab-label').textContent,'Сегодня');
 }finally{d.window.close();}
});

test('lone last visible tab spans a full row after hiding and reordering tabs',async ()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const src=html.slice(html.indexOf('/* TAB-LAST-SINGLE:'),html.indexOf('</script>',html.indexOf('/* TAB-LAST-SINGLE:')));
 const markup=Array.from({length:7},(_,i)=>'<button class="tab" data-tab="'+i+'">📁 <span>Tab</span></button>').join('');
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body><div class="tabs">'+markup+'</div></body></html>',{runScripts:'outside-only'});
 try{
  const w=d.window,bar=w.document.querySelector('.tabs');
  const tabs=[...bar.children];
  w.eval(src);
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const stretched=()=>[...bar.children].filter(x=>x.classList.contains('tab-last-single'));
  assert.deepEqual(stretched(),[tabs[6]],'7 visible tabs');
  assert.equal(w.getComputedStyle(tabs[6]).gridColumn,'1 / -1');
  tabs[6].classList.add('np-tab-hidden'); await settle();
  assert.deepEqual(stretched(),[],'6 visible tabs');
  tabs[5].classList.add('np-tab-hidden'); await settle();
  assert.deepEqual(stretched(),[],'5 visible tabs');
  tabs[4].style.display='none'; await settle();
  assert.deepEqual(stretched(),[tabs[3]],'4 visible tabs; hidden DOM children follow it');
  bar.appendChild(tabs[0]); await settle();
  assert.deepEqual(stretched(),[tabs[0]],'reordered visible tab fills row');
  tabs[4].style.display=''; await settle();
  assert.deepEqual(stretched(),[],'5 visible tabs');
  tabs[4].style.display='none'; tabs[3].hidden=true; await settle();
  assert.deepEqual(stretched(),[],'3 visible tabs');
  tabs[2].hidden=true; await settle();
  assert.deepEqual(stretched(),[],'2 visible tabs');
  tabs[1].hidden=true; await settle();
  assert.deepEqual(stretched(),[tabs[0]],'1 visible tab');
 }finally{d.window.close();}
});

test('ordinary action buttons share at least 44px height without enlarging icon controls',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+
 '<div class="vc-bar"><button class="vc-btn">Голос</button></div>'+
 '<div class="rem-toolbar"><button>Ближайшие</button></div>'+
 '<div class="receipt-toolbar"><button>Чек</button></div>'+
 '<button class="btn-primary">Создать</button>'+
 '<button id="workspace-drafts">Мои черновики</button>'+
 '<button class="icon-btn">✎</button></body></html>');
 try{
  for(const sel of ['.vc-btn','.rem-toolbar button','.receipt-toolbar button','.btn-primary','#workspace-drafts']){
   assert.equal(d.window.getComputedStyle(d.window.document.querySelector(sel)).minHeight,'44px',sel);
  }
  const icon=d.window.getComputedStyle(d.window.document.querySelector('.icon-btn'));
  assert.equal(icon.height,'34px');
  assert.notEqual(icon.minHeight,'44px');
 }finally{d.window.close();}
});

test('Reminder voice and template controls divide their row evenly',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body><div id="vc-bar-reminder" class="vc-bar"><button class="vc-btn">Голос</button><button class="vc-btn" style="margin-left:8px">Из шаблона</button></div></body></html>');
 try{
  const buttons=[...d.window.document.querySelectorAll('#vc-bar-reminder > .vc-btn')].map(x=>d.window.getComputedStyle(x));
  assert.equal(buttons.length,2);
  assert.equal(buttons[0].flex,buttons[1].flex);
  assert.equal(buttons[0].minWidth,buttons[1].minWidth);
  assert.equal(buttons[0].minHeight,'44px');
  assert.equal(buttons[1].minHeight,'44px');
  assert.match(css,/#vc-bar-reminder\s*>\s*\.vc-btn\{[^}]*flex:1 1 0;/);
 }finally{d.window.close();}
});

test('card action icons and floating buttons have one square footprint',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 for(const width of [320,390,430]){
  const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head>'+
   '<body><div class="card"><div class="actions">'+
   '<button class="icon-btn">✎</button><button class="icon-btn del">🗑</button>'+
   '<button class="icon-btn">↑</button><button class="icon-btn">↓</button></div></div>'+
   '<button id="qadd-fab">✨</button><button id="fab" class="fab">+</button><button id="scroll-top">↑</button></body></html>');
  try{
   d.window.document.documentElement.style.width=width+'px';
   for(const el of d.window.document.querySelectorAll('.card .actions > button, #qadd-fab, #fab, #scroll-top')){
    const cs=d.window.getComputedStyle(el);
    for(const prop of ['width','height','minWidth','minHeight','maxWidth','maxHeight'])
     assert.equal(cs[prop],'44px',width+' '+el.outerHTML+' '+prop);
    assert.equal(cs.padding,'0px');
    assert.equal(cs.boxSizing,'border-box');
   }
   const row=d.window.getComputedStyle(d.window.document.querySelector('.card .actions'));
   assert.equal(row.flexWrap,'wrap');
  } finally {d.window.close();}
 }
});

test('record link and attachment OCR controls share text-button height without full-card stretching',()=>{
 const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
 const d=new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+
 '<div class="card"><button class="record-link-btn">🔗 Связанные записи</button>'+
 '<div class="note-att-row"><span class="note-att-item"><img class="note-att-thumb"><button class="record-ocr-btn">Текст</button></span></div></div>'+
 '</body></html>');
 try{
  const link=d.window.getComputedStyle(d.window.document.querySelector('.record-link-btn'));
  const ocr=d.window.getComputedStyle(d.window.document.querySelector('.record-ocr-btn'));
  assert.equal(link.minHeight,'44px');
  assert.equal(ocr.minHeight,'44px');
  assert.equal(link.alignSelf,'flex-start');
  assert.equal(link.width,'auto');
  assert.equal(ocr.display,'inline-flex');
  assert.equal(link.display,'inline-flex');
 }finally{d.window.close();}
});

test('quick capture FAB does not hide reminder sort heading and ignores inactive tab',()=>{
 const f=fixture(390,844);
 try {
   const doc=f.w.document,q=doc.getElementById('qadd-fab');
   q.style.left='14px';q.style.top='700px';
   const list=doc.createElement('div');list.id='reminders-list';
   const bar=doc.createElement('div');bar.className='rem-toolbar';
   bar.getBoundingClientRect=()=>({left:12,right:378,top:696,bottom:742,width:366,height:46});
   list.appendChild(bar);doc.body.appendChild(list);
   f.flush();
   assert.ok(separated(q.getBoundingClientRect(),bar.getBoundingClientRect()),'quick FAB overlaps «Ближайшие»');
   list.style.display='none';f.w.dispatchEvent(new f.w.Event('scroll'));f.flush();
   assert.equal(parseFloat(q.style.left),14,'saved X position is preserved');
   assert.equal(parseFloat(q.style.top),700,'hidden reminders do not move the quick FAB');
 }finally{f.d.window.close();}
});

test('floating buttons do not cover visible help headings',()=>{
 const f=fixture(390,844);
 try {
   const doc=f.w.document,q=doc.getElementById('qadd-fab');
   q.style.left='14px';q.style.top='710px';
   const list=doc.createElement('div');list.id='reminders-list';doc.body.appendChild(list);
   const settings=doc.createElement('div');settings.id='esc-settings';doc.body.appendChild(settings);
   const details=doc.createElement('details');details.className='rem-settings-details';
   const heading=doc.createElement('summary');details.appendChild(heading);settings.appendChild(details);
   heading.getBoundingClientRect=()=>({left:12,right:378,top:704,bottom:746,width:366,height:42});
   f.flush();
   assert.ok(separated(q.getBoundingClientRect(),heading.getBoundingClientRect()),'FAB overlaps help header');
 }finally{f.d.window.close();}
});

test('floating buttons never cover the notification accordion on reminders or birthdays',()=>{
 for(const page of ['reminders','birthdays']){
  const f=fixture(390,844);
  try{
   const doc=f.w.document;
   const reminderList=doc.createElement('div');
   reminderList.id='reminders-list';
   if(page==='birthdays')reminderList.style.display='none';
   doc.body.appendChild(reminderList);
   const accordion=doc.createElement('details');
   accordion.id='notify-time-box';
   accordion.className='rem-settings-details';
   const heading=doc.createElement('summary');
   heading.textContent='Настройки уведомлений';
   heading.getBoundingClientRect=()=>({left:12,right:378,top:704,bottom:790,width:366,height:86});
   accordion.appendChild(heading);
   doc.body.appendChild(accordion);
   const quick=doc.getElementById('qadd-fab');
   quick.style.left='14px';quick.style.top='736px';
   const add=doc.getElementById('fab');
   add.style.left='330px';add.style.top='736px';
   f.flush();
   for(const id of ['qadd-fab','fab','scroll-top']){
    const button=doc.getElementById(id);
    assert.ok(separated(button.getBoundingClientRect(),heading.getBoundingClientRect()),id+' overlaps notification accordion on '+page);
   }
   check(f);
  }finally{f.d.window.close();}
 }
});

test('invisible accordion ancestors do not displace the saved floating position',()=>{
 const f=fixture(390,844);
 try{
  const doc=f.w.document,q=doc.getElementById('qadd-fab');
  q.style.left='14px';q.style.top='736px';
  const container=doc.createElement('div');
  container.style.display='none';
  const accordion=doc.createElement('details');
  accordion.className='rem-settings-details';
  const heading=doc.createElement('summary');
  heading.getBoundingClientRect=()=>({left:12,right:378,top:704,bottom:790,width:366,height:86});
  accordion.appendChild(heading);
  container.appendChild(accordion);
  doc.body.appendChild(container);
  f.flush();
  assert.equal(parseFloat(q.style.left),14);
  assert.equal(parseFloat(q.style.top),736,'hidden settings must not move quick FAB');
 }finally{f.d.window.close();}
});

test('opening or closing a collapsible section schedules floating collision checks',()=>{
 const f=fixture(390,844);
 try{
  f.flush();
  const before=f.scheduled();
  const accordion=f.w.document.createElement('details');
  accordion.className='rem-settings-details';
  f.w.document.body.appendChild(accordion);
  accordion.dispatchEvent(new f.w.Event('toggle'));
  assert.equal(f.scheduled(),before+1,'details toggle should request one layout frame');
 }finally{f.d.window.close();}
});


function notCoveredByExpanded(button,expanded){
 if(button.style.visibility==='hidden') return true;
 return separated(button.getBoundingClientRect(),expanded.getBoundingClientRect());
}

test('expanded Today shared list protects its complete content, not only its summary',()=>{
 const f=fixture(390,844);
 try{
  const doc=f.w.document;
  const today=doc.createElement('section');
  today.id='workspace-today';
  const details=doc.createElement('details');
  details.id='shared-widget';details.className='rem-settings-details';details.open=true;
  const summary=doc.createElement('summary');summary.textContent='Общий список';
  summary.getBoundingClientRect=()=>({left:12,right:378,top:610,bottom:650,width:366,height:40});
  details.appendChild(summary);
  const button=doc.createElement('button');button.textContent='Открыть';
  details.appendChild(button);
  details.getBoundingClientRect=()=>({left:12,right:378,top:610,bottom:810,width:366,height:200});
  today.appendChild(details);doc.body.appendChild(today);
  const quick=doc.getElementById('qadd-fab');
  quick.style.left='14px';quick.style.top='736px';
  const create=doc.getElementById('fab');
  create.style.left='330px';create.style.top='736px';
  f.flush();
  for(const id of ['qadd-fab','fab','scroll-top']){
   assert.ok(notCoveredByExpanded(doc.getElementById(id),details),id+' covers expanded Today list');
  }
 }finally{f.d.window.close();}
});

test('when an expanded section fills the viewport, floating controls hide and later reappear',()=>{
 const f=fixture(390,844);
 try{
  const doc=f.w.document;
  const details=doc.createElement('details');
  details.className='rem-settings-details';details.open=true;
  details.getBoundingClientRect=()=>({left:0,right:390,top:0,bottom:844,width:390,height:844});
  doc.body.appendChild(details);
  f.flush();
  for(const id of ['qadd-fab','fab','scroll-top']){
   const el=doc.getElementById(id);
   assert.equal(el.style.visibility,'hidden',id+' must hide when there is no safe place');
   assert.equal(el.dataset.npFloatingOccluded,'1');
  }
  details.open=false;
  f.w.document.dispatchEvent(new f.w.Event('toggle'));
  f.flush();
  for(const id of ['qadd-fab','fab','scroll-top']){
   const el=doc.getElementById(id);
   assert.notEqual(el.style.visibility,'hidden',id+' must return once the expanded panel closes');
   assert.equal(el.dataset.npFloatingOccluded,undefined);
  }
  check(f);
 }finally{f.d.window.close();}
});

test('expanded sections hidden by their parent do not obstruct the active page',()=>{
 const f=fixture(390,844);
 try{
  const doc=f.w.document,q=doc.getElementById('qadd-fab');
  q.style.left='14px';q.style.top='736px';
  const parent=doc.createElement('div');parent.style.display='none';
  const details=doc.createElement('details');details.open=true;
  details.getBoundingClientRect=()=>({left:0,right:390,top:0,bottom:844,width:390,height:844});
  parent.appendChild(details);doc.body.appendChild(parent);
  f.flush();
  assert.equal(q.style.visibility,'');
  assert.equal(parseFloat(q.style.top),736);
 }finally{f.d.window.close();}
});
