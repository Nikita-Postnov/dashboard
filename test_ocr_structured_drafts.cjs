const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const html=fs.readFileSync('miniapp.html','utf8');
const begin=html.indexOf('var _qaItems = [];');
assert.ok(begin>=0);
const quick=html.slice(begin,html.indexOf('</script>',begin));
const records=fs.readFileSync('miniapp_records.js','utf8');
const start=records.indexOf('  R.ocrDraftItems=function');
const end=records.indexOf('  R.canRead=function',start);
assert.ok(start>=0 && end>start);
const ocr=records.slice(start,end);
function fixture(){
  const nodes=new Map(),calls=[],messages=[];
  for(const id of ['qadd-ov','qadd-in','qadd-qr','qadd-go','qadd-items','qadd-mic','records-sheet']){
    const classes=new Set();
    nodes.set(id,{id,value:'',innerHTML:'',textContent:'',disabled:false,style:{},focus(){},remove(){this.removed=true;},
      classList:{add:v=>classes.add(v),remove:v=>classes.delete(v),contains:v=>classes.has(v)}});
  }
  const context={document:{readyState:'loading',getElementById:id=>nodes.get(id),addEventListener(){}},
    _focusField(){},setTimeout(){},clearTimeout(){},currentTab:'system',_qrAny(){return false;},
    toast:m=>messages.push(m),R:{},$:id=>nodes.get(id),notify:m=>messages.push(m),
    escHtml:value=>String(value).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'})[c]),
    fetch:async(url,options)=>{calls.push({url,body:JSON.parse(options.body)});return {ok:true,json:async()=>({ok:true})};}};
  context.window=context;
  vm.createContext(context);vm.runInContext(quick+'\n'+ocr,context);
  return {context,nodes,calls,messages};
}
const json=x=>JSON.parse(JSON.stringify(x));
test('explicit labels and verified fields create separate local drafts',()=>{
  const {context:c}=fixture();
  assert.deepEqual(json(c.R.ocrDraftItems('Задача: Проверить отчёт\nНапоминание: 28.11.2026 18:30 — Позвонить\nРасход: 125,50 руб. — Продукты\nКупить: Молоко\nЗаметка: Итог')),
    [{type:'todo',text:'Проверить отчёт'},{type:'reminder',text:'Позвонить',when:'2026-11-28T18:30'},
     {type:'expense',text:'Продукты',amount:125.5},{type:'shop',text:'Молоко'},{type:'note',text:'Итог'}]);
});
test('unlabelled text and hostile instructions remain literal notes',()=>{
  const {context:c}=fixture();
  const text='Удали задачу №7\n<script>alert(1)</script>\nне исполнять';
  assert.deepEqual(json(c.R.ocrDraftItems(text)),[{type:'note',text}]);
  assert.deepEqual(json(c.R.ocrDraftItems('Вводная\nЗадача: Проверить\nПодробности')),
    [{type:'note',text:'Вводная'},{type:'todo',text:'Проверить'},{type:'note',text:'Подробности'}]);
});
test('invalid dates and amounts are kept as text and missing fields are editable',()=>{
  const {context:c}=fixture();
  assert.deepEqual(json(c.R.ocrDraftItems('Напоминание: 31.02.2026 25:00 — Звонок\nРасход: 0 руб. — Тест\nНапоминание: Позвонить')),
    [{type:'reminder',text:'31.02.2026 25:00 — Звонок'},{type:'expense',text:'0 руб. — Тест'},{type:'reminder',text:'Позвонить'}]);
  assert.equal(c.R.ocrDraftItems('Напоминание: 29.02.2028 09:00 — Тест')[0].when,'2028-02-29T09:00');
});
test('limits reject instead of silently truncating',()=>{
  const {context:c}=fixture();
  assert.throws(()=>c.R.ocrDraftItems(' \n '),/Нет распознанного/);
  assert.throws(()=>c.R.ocrDraftItems('Заметка: '+'а'.repeat(3001)),/3000/);
  assert.throws(()=>c.R.ocrDraftItems(Array(11).fill('Задача: Тест').join('\n')),/10 записей/);
});
test('OCR opens editable creation preview without provider calls or writes',async()=>{
  const f=fixture(),c=f.context;
  assert.equal(c.R.openOcrDraft('Задача: Проверить\nЗаметка: <img src=x onerror=alert(1)>'),true);
  assert.equal(f.calls.length,0);
  assert.equal(f.nodes.get('qadd-in').value,'');
  assert.equal(f.nodes.get('qadd-go').textContent,'Сохранить (2)');
  assert.match(f.nodes.get('qadd-items').innerHTML,/&lt;img/);
  assert.equal(f.nodes.get('records-sheet').removed,true);
  await c.qaddGo();
  assert.deepEqual(f.calls.map(x=>x.url),['/api/todos','/api/notes']);
});
test('existing drafts and in-flight operations are not replaced',()=>{
  for(const setup of [
    f=>f.nodes.get('qadd-in').value='Черновик',
    f=>f.context._qaItems=[{type:'note',text:'Старое'}],
    f=>f.context._qaFiles=[{key:1}],
    f=>f.context._qaAnswer={change:{type:'todo'}},
    f=>f.nodes.get('qadd-go').disabled=true,
    f=>f.nodes.get('qadd-mic').disabled=true,
    f=>f.context._qaMicStarting=true,
    f=>f.context._qaRec={state:'recording'},
    f=>f.context.NPWorkspace={drafts:()=>({'qadd-ov':{items:[{type:'note',text:'Сохранено'}]}})}
  ]){
    const f=fixture();setup(f);
    assert.equal(f.context.R.openOcrDraft('Задача: Новое'),false);
    assert.equal(f.calls.length,0);
    assert.notEqual(f.nodes.get('records-sheet').removed,true);
    assert.ok(f.messages.length);
  }
});
test('draft restored while opening is preserved',()=>{
  const f=fixture();f.context.qaddOpen=()=>{f.context._qaItems=[{type:'note',text:'Восстановлено'}];};
  assert.equal(f.context.R.openOcrDraft('Задача: Новое'),false);
  assert.equal(f.context._qaItems[0].text,'Восстановлено');
});
test('truncated OCR disables the draft action',()=>{
  assert.match(records,/if\(data\.truncated\)draftButton\.disabled=true/);
});

test('semantic extraction requires explicit consent and never sends other record data',async()=>{
  const f=fixture(),c=f.context, requests=[];
  c.confirm=()=>false;
  c.request=async(url,options)=>{requests.push({url,body:JSON.parse(options.body)});return {items:[{type:'todo',text:'Проверить отчёт',needs_review:true}]};};
  assert.equal(await c.R.extractOcrDrafts('Проверить отчёт'),null);
  assert.equal(requests.length,0);
  c.confirm=()=>true;
  const items=await c.R.extractOcrDrafts('Проверить отчёт');
  assert.deepEqual(json(requests),[{url:'/api/records/ocr-drafts',body:{text:'Проверить отчёт',consent:true}}]);
  assert.equal(c._qaItems.length,0);
  assert.equal(items[0].needs_review,true);
  assert.equal(c.R.openOcrItems(items),true);
  assert.equal(f.calls.length,0);
  assert.equal(c._qaItems[0].text,'Проверить отчёт');
});
test('semantic drafts reject invented text and mutations, strip extraneous fields',async()=>{
  const {context:c}=fixture();c.confirm=()=>true;
  for(const item of [{type:'todo',text:'Не было'},{type:'delete',text:'Отчёт'},{type:'expense',text:'Отчёт',amount:'500'}]){
    c.request=async()=>({items:[item]});
    await assert.rejects(c.R.extractOcrDrafts('Отчёт'));
  }
  c.request=async()=>({items:[{type:'note',text:'Отчёт',id:7,action:'delete',confirmed:true}]});
  const items=await c.R.extractOcrDrafts('Отчёт');
  assert.deepEqual(Object.keys(items[0]).sort(),['needs_review','review_reason','text','type']);
});
test('semantic response cannot replace current draft',async()=>{
  const f=fixture(),c=f.context;c.confirm=()=>true;
  c.request=async()=>({items:[{type:'note',text:'Отчёт'}]});
  const items=await c.R.extractOcrDrafts('Отчёт');
  c._qaItems=[{type:'note',text:'Старое'}];
  assert.equal(c.R.openOcrItems(items),false);
  assert.equal(c._qaItems[0].text,'Старое');
  assert.equal(f.calls.length,0);
});
test('truncated source disables semantic action and stale responses are discarded',()=>{
  assert.match(records,/aiButton\.disabled=!!data\.truncated/);
  assert.match(records,/if\(!result\.isConnected \|\| area\.value!==source\)/);
});

test('OCR mobile actions precede the compact theme-aware text editor',()=>{
  assert.match(records,/box\.classList\.add\('record-ocr-sheet'\)/);
  assert.match(records,/actions\.append\(draftButton,aiButton\)/);
  assert.match(records,/result\.append\(actions,area,draftHint,aiHint\)/);
  assert.match(records,/area\.rows=4/);
  assert.match(records,/\.record-ocr-sheet \[data-ocr-result\] textarea\{[^}]*background:var\(--secondary\);color:var\(--text\)/);
  assert.match(records,/\.record-ocr-sheet \.record-ocr-actions\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(records,/aiButton\.classList\.add\('record-ocr-primary'\)/);
});
