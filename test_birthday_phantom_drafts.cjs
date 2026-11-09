// НП: Фоновые снимки не должны создавать ложные черновики существующих дней рождения.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'miniapp_workspace.js'), 'utf8');
const start = source.indexOf('  W.snapshot = function (root, typed = false) {');
const end = source.indexOf('\n  W.formOpened =', start);
assert.ok(start > 0 && end > start, 'Функция снимка должна присутствовать');
const code = source.slice(start, end);

function simulate({id = 'bday-overlay:0', changed = false, typed = false, prev = null} = {}) {
  const all = prev ? {[id]: prev} : {};
  const baseline = {'bday-name':'ДР человека','bday-day':'22','bday-year':'','bday-gifts':''};
  const current = {...baseline, ...(changed ? {'bday-name':'Моя правка'} : {})};
  let writes = 0;
  const root = {
    id: 'bday-overlay', _workspaceContext:id, _workspaceBaseline:baseline,
    querySelector() { return null; }
  };
  const W = {drafts() {return all;}};
  const context = {
    W, window:{}, owned:()=>true, visible:()=>true, activate:()=>{},
    fields:()=>current, hasDraftFiles:()=>false,
    editContext:id=>/:(?!new$)[0-9]+$/.test(id),
    hasContent:()=>true, metadata:()=>[], badge:()=>{},
    write(name,value) {assert.equal(name,'drafts');writes++; assert.equal(value,all);}
  };
  vm.runInNewContext(code,context);
  W.snapshot(root,typed);
  return {draft:all[id],writes,baseline,current};
}

test('Фоновый снимок существующего ДР не создаёт черновик без ввода',()=>{
  const result=simulate({changed:true,typed:false});
  assert.equal(result.draft,undefined);
  assert.equal(result.writes,0);
});

test('Просмотр неизменённого ДР не создаёт черновик',()=>{
  const result=simulate({changed:false,typed:false});
  assert.equal(result.draft,undefined);
});

test('После ручного ввода черновик сохраняется',()=>{
  const result=simulate({changed:true,typed:true});
  assert.equal(result.draft.fields['bday-name'],'Моя правка');
  assert.equal(result.draft.baseline['bday-name'],'ДР человека');
  assert.equal(result.writes,1);
});

test('Ранее созданный пользовательский черновик не удаляется фоновым снимком',()=>{
  const prior=simulate({changed:true,typed:true}).draft;
  const result=simulate({changed:true,typed:false,prev:prior});
  assert.ok(result.draft);
  assert.equal(result.draft.fields['bday-name'],'Моя правка');
});

test('Новая запись дня рождения не затронута условием для существующих',()=>{
  assert.match(source,/root\.id === 'bday-overlay' && editContext\(id\) && !previous && !typed/);
  assert.match(source,/const emptyNew = !editContext\(id\)/);
});
