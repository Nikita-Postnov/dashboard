const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const source = fs.readFileSync('miniapp_workspace.js','utf8');

test('три разделителя в настройках Сегодня',()=>{
  for(const id of ['separator1','separator2','separator3']){
    assert.match(source,new RegExp("'"+id+"'"));
  }
  for(const name of ['Разделитель 1','Разделитель 2','Разделитель 3']){
    assert.ok(source.includes(name));
  }
});

test('разделители создаются в DOM и участвуют в сортировке',()=>{
  assert.match(source,/line\.dataset\.workspaceBlock = id/);
  assert.match(source,/host\.appendChild\(line\)/);
  assert.match(source,/order\.indexOf\(id\)/);
  assert.match(source,/workspace-today-separator/);
});

test('новые разделители первоначально скрыты',()=>{
  assert.match(source,/id\.startsWith\('separator'\) && !today\.order\.includes\(id\)/);
  assert.match(source,/!value\.order\.includes\(id\) && !value\.hidden\.includes\(id\)/);
});
