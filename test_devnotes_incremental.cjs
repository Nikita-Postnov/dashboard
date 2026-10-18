'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');

const source=fs.readFileSync(__dirname+'/miniapp_devtools.js','utf8');
const sample=(id,text)=>({id,text,tags:['Dev'],created_at:'2026-10-18'});

function fixture(fetchNotes) {
  const dom=new JSDOM('<!doctype html><body><div id="dev-learn"></div></body>',{
    //НП: Выполняем встроенный oninput, как в реальном MiniApp, при вводе каждого символа.
    url:'https://miniapp.test/',runScripts:'dangerously',
  });
  const w=dom.window;
  w.escHtml=function(input) {
    return String(input).replace(/&/g,'&amp;').replace(/</g,'&lt;')
      .replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
  };
  w._mdPlain=t=>t;
  w.fetch=fetchNotes;
  w.eval(source);
  return {w,dom};
}
const flush=()=>new Promise(resolve=>setTimeout(resolve,0));

test('each search keystroke only hides and shows existing note cards',async()=>{
  const entries=[sample(1,'Первая заметка'),sample(2,'Вторая заметка')];
  const {w,dom}=fixture(async()=>({json:async()=>entries}));
  try{
    w.devSec('learn');await flush();
    const box=w.document.getElementById('dl-notes');
    const search=w.document.getElementById('dl-ns');
    assert.equal(box.children.length,2);
    const first=box.children[0],second=box.children[1];
    first.classList.add('expanded');
    for(const q of ['в','вт','вто','']) {
      search.value=q;
      search.dispatchEvent(new w.Event('input',{bubbles:true}));
      assert.strictEqual(box.children[0],first,'search must reuse the first DOM card');
      assert.strictEqual(box.children[1],second,'search must reuse the second DOM card');
      assert.equal(first.classList.contains('expanded'),true);
    }
    search.value='вторая';
    search.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(first.hidden,true);
    assert.equal(second.hidden,false);
    search.value='';
    search.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(first.hidden,false);
    assert.equal(second.hidden,false);

    // A repeated load with identical content does not replace the cards.
    w.devSec('learn');await flush();
    assert.strictEqual(box.children[0],first);
    assert.strictEqual(box.children[1],second);
    assert.equal(first.classList.contains('expanded'),true);
  }finally{dom.window.close();}
});

test('changed notes still update locally and preserve expanded state by identifier',async()=>{
  let entries=[sample(1,'Старый текст'),sample(2,'Вторая заметка')];
  const {w,dom}=fixture(async()=>({json:async()=>entries}));
  try{
    w.devSec('learn');await flush();
    const box=w.document.getElementById('dl-notes');
    box.children[0].classList.add('expanded');
    entries=[sample(1,'Обновлённый текст'),sample(3,'Новая заметка')];
    w.devSec('learn');await flush();
    assert.equal(box.children.length,2);
    assert.deepEqual(Array.from(box.children,n=>n.dataset.noteId),['1','3']);
    assert.match(box.children[0].textContent,/Обновлённый текст/);
    assert.equal(box.children[0].classList.contains('expanded'),true);
    assert.doesNotMatch(box.textContent,/Вторая заметка/);
  }finally{dom.window.close();}
});

test('late older note response cannot replace more recent notes',async()=>{
  const pending=[];
  const {w,dom}=fixture(()=>new Promise(resolve=>pending.push(resolve)));
  try{
    w.devSec('learn');
    w.devSec('learn');
    assert.equal(pending.length,2);
    pending[1]({json:async()=>[sample(1,'Последняя версия')]});
    await flush();
    pending[0]({json:async()=>[sample(1,'Старая версия')]});
    await flush();
    const box=w.document.getElementById('dl-notes');
    assert.match(box.textContent,/Последняя версия/);
    assert.doesNotMatch(box.textContent,/Старая версия/);
  }finally{dom.window.close();}
});
