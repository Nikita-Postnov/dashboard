'use strict';
// НП: Регрессии отзывчивости интерфейса и параллельной загрузки заметок.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const workspace = fs.readFileSync(__dirname + '/miniapp_workspace.js', 'utf8');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');

function extract(src, a, b) {
  const start = src.indexOf(a);
  const end = src.indexOf(b, start + a.length);
  assert.ok(start >= 0 && end > start, 'Не найден тестируемый код: ' + a);
  return src.slice(start, end);
}

const mutationsSource = extract(
  workspace, '  function affectedWorkspaceMutations(changes) {', '  function fields(root) {'
);
const observerSource = extract(
  workspace, '    const pendingRoots = new Set();',
  "    window.addEventListener('pagehide',"
);
const notesSource = extract(
  html, 'async function loadNotes() {', 'let _noteFilter = null;'
);

const delay = () => new Promise(resolve => setTimeout(resolve, 20));

function observerFixture() {
  const dom = new JSDOM(
    '<!doctype html><body><div id="unrelated"></div><div id="notes-list"></div>' +
    '<div id="qc-overlay"></div><div id="today-list"></div>' +
    '<div id="workspace-today"><div data-workspace-block="fx">' +
    '<span data-today-rates></span></div></div></body>',
    {url:'https://miniapp.test',runScripts:'outside-only'}
  );
  const w = dom.window;
  w.eval([
    "const ROOTS = ['notes-list','qc-overlay','today-list'];",
    "const ROOT_IDS = new Set(ROOTS);",
    "const ROOT_SELECTOR = ROOTS.map(id => '#' + id).join(',');",
    "const $ = id => document.getElementById(id);",
    "let restoreTimer;",
    "const activated = [];",
    "let todayCalls = 0;",
    "function visible(root) { return root.isConnected && root.style.display !== 'none'; }",
    "function activate(root) { activated.push(root.id); }",
    "function applyToday() { todayCalls++; }",
    mutationsSource,
    observerSource,
    "window._performanceObserver = () => ({activated:activated.slice(), todayCalls});",
    "window._affectedWorkspaceMutations = affectedWorkspaceMutations;"
  ].join('\n'));
  return {w, doc:w.document, close:()=>w.close()};
}


test('workspace top-level initialization exposes draft and synchronization methods',()=>{
  // НП: Проверяем весь реальный модуль, а не только извлечённые функции.
  // НП: Раннее использование ROOTS раньше объявления сразу вызывает ReferenceError.
  const dom = new JSDOM('<!doctype html><html><body></body></html>',{
    url:'https://miniapp.test',runScripts:'outside-only'
  });
  try {
    assert.doesNotThrow(()=>dom.window.eval(workspace));
    const api=dom.window.NPWorkspace;
    for (const key of ['refreshFailed','sync','snapshot','captureAll','readJson','applyToday']) {
      assert.equal(typeof api?.[key],'function',key + ' должен существовать после загрузки модуля');
    }
  }finally{dom.window.close();}
});

test('unrelated interface mutations never scan draft roots or reorder Today',async()=>{
  const f=observerFixture();
  try {
    const other=f.doc.getElementById('unrelated');
    for(let i=0;i<75;i++) {
      other.style.opacity=String((i%10)/10);
      other.appendChild(f.doc.createElement('div'));
    }
    await delay();
    assert.deepEqual(JSON.parse(JSON.stringify(f.w._performanceObserver())),{activated:[],todayCalls:0});
  }finally{f.close();}
});

test('multiple changes to one editor are processed only once',async()=>{
  const f=observerFixture();
  try {
    const notes=f.doc.getElementById('notes-list');
    for(let i=0;i<20;i++)notes.appendChild(f.doc.createElement('div'));
    await delay();
    assert.deepEqual(JSON.parse(JSON.stringify(f.w._performanceObserver())),{activated:['notes-list'],todayCalls:0});
  }finally{f.close();}
});

test('tab switch still refreshes Today and activates only changed forms',async()=>{
  const f=observerFixture();
  try {
    f.doc.getElementById('notes-list').style.display='none';
    f.doc.getElementById('qc-overlay').classList.add('show');
    await delay();
    assert.deepEqual(JSON.parse(JSON.stringify(f.w._performanceObserver())),{
      activated:['qc-overlay'],todayCalls:1
    });
  }finally{f.close();}
});

test('new Today block and rates content trigger their layout update',async()=>{
  const f=observerFixture();
  try {
    const host=f.doc.getElementById('workspace-today');
    const added=f.doc.createElement('div');added.dataset.workspaceBlock='countdown';
    host.append(added);
    await delay();
    assert.equal(f.w._performanceObserver().todayCalls,1);
    host.querySelector('[data-today-rates]').textContent='100';
    await delay();
    assert.equal(f.w._performanceObserver().todayCalls,2);
  }finally{f.close();}
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}

function notesFixture() {
  const dom=new JSDOM(
    '<!doctype html><body><div id="notes-list"><div class="card">Исходная карточка</div></div>' +
    '<span id="notes-count"></span></body>',
    {url:'https://miniapp.test',runScripts:'outside-only'}
  );
  const w=dom.window, data=deferred(), summary=deferred(), sort=deferred();
  const called=[],rendered=[];
  w._cachedJson=url=>{called.push(url);return data.promise;};
  w.NPRecords={loadSummary:()=>{called.push('summary');return summary.promise;}};
  w.NPWorkspace={isRefreshing:()=>false,deferRender:()=>false,refreshFailed(){}};
  w.fetch=url=>{called.push(url);return sort.promise;};
  w._rendered=rendered;
  w.eval([
    "var _noteSort = 'new';",
    "const _NOTE_SORT_KEY='notes_sort_v1';",
    "function _keepScroll() {}",
    "function renderNoteChips() { window._rendered.push('chips'); }",
    "function renderNotes() { window._rendered.push('notes'); }",
    "function _restoreNotesSort() { window._rendered.push('sort:' + _noteSort); }",
    notesSource,
    "window._testLoadNotes=loadNotes;",
    "window._getNoteSort=()=>_noteSort;"
  ].join('\n'));
  return {w,doc:w.document,data,summary,sort,called,rendered,close:()=>w.close()};
}

test('notes, summary and ordering requests start together without serial waits',async()=>{
  const f=notesFixture();
  try {
    const pending=f.w._testLoadNotes();
    await Promise.resolve();await Promise.resolve();
    assert.ok(f.called.includes('/api/notes'));
    assert.ok(f.called.includes('summary'));
    assert.ok(f.called.includes('/api/notes/sort'));
    assert.deepEqual(f.rendered,[]);
    f.data.resolve([{id:1,text:'Новая заметка'}]);
    f.sort.resolve({json:async()=>({ok:true,sort:'old'})});
    await Promise.resolve();
    assert.deepEqual(f.rendered,[],'until summary completes, do not overwrite old notes');
    f.summary.resolve();
    await pending;
    assert.equal(f.w._getNoteSort(),'old');
    assert.deepEqual(f.rendered,['sort:old','chips','notes']);
    assert.equal(f.doc.getElementById('notes-count').textContent,'1');
  }finally{f.close();}
});

test('sort network failure keeps the saved local sort and renders notes',async()=>{
  const f=notesFixture();
  try {
    const pending=f.w._testLoadNotes();
    f.sort.reject(Error('network'));
    f.data.resolve([{id:9,text:'Текст'}]);
    f.summary.resolve();
    await pending;
    assert.equal(f.w._getNoteSort(),'new');
    assert.deepEqual(f.rendered,['chips','notes']);
  }finally{f.close();}
});

test('empty notes list renders empty state and keeps the count blank',async()=>{
  const f=notesFixture();
  try {
    const pending=f.w._testLoadNotes();
    f.data.resolve([]);
    f.summary.resolve();
    f.sort.resolve({json:async()=>({ok:true,sort:'new'})});
    await pending;
    assert.match(f.doc.getElementById('notes-list').textContent,/Заметок нет/);
    assert.equal(f.doc.getElementById('notes-count').textContent,'');
    assert.deepEqual(f.rendered,[]);
  }finally{f.close();}
});


test('late sorting response cannot override a newer user sorting choice',async()=>{
  const f=notesFixture();
  try {
    const pending=f.w._testLoadNotes();
    await Promise.resolve();
    f.w.eval("_noteSort = 'manual'");
    f.data.resolve([{id:5,text:'Новый порядок'}]);
    f.summary.resolve();
    f.sort.resolve({json:async()=>({ok:true,sort:'old'})});
    await pending;
    assert.equal(f.w._getNoteSort(),'manual');
    assert.deepEqual(f.rendered,['chips','notes']);
  }finally{f.close();}
});
