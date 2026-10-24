const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html','utf8');
const start = html.indexOf('function _patchTodayCardChildren(');
const end = html.indexOf('async function loadToday()',start);
assert.ok(start > 0 && end > start);

function fixture() {
  const dom = new JSDOM(
    '<div id="today-list"></div>',
    {runScripts:'outside-only'}
  );
  dom.window.eval(html.slice(start,end));
  return {
    dom,
    w:dom.window,
    box:dom.window.document.getElementById('today-list')
  };
}

const initial =
  '<div class="today-sec" data-workspace-block="reminders"><span>Напоминание</span></div>'+
  '<div class="today-sec" data-workspace-block="todos"><span>Задача 1</span></div>'+
  '<div class="today-sec" data-workspace-block="birthdays"><span>День рождения</span></div>';

test('Неизменившиеся секции сохраняются',()=>{
  const f=fixture();
  try {
    f.w._patchTodayDOM(f.box,initial);
    const nodes=Array.from(f.box.children);
    f.w._patchTodayDOM(f.box,initial);
    nodes.forEach((node,i)=>assert.equal(f.box.children[i],node));
  } finally {f.dom.window.close();}
});

test('Изменение задач не пересоздаёт напоминания и дни рождения',()=>{
  const f=fixture();
  try {
    f.w._patchTodayDOM(f.box,initial);
    const [rem,todo,bday]=Array.from(f.box.children);
    f.w._patchTodayDOM(f.box,initial.replace('Задача 1','Задача 2'));
    assert.equal(f.box.children[0],rem);
    assert.notEqual(f.box.children[1],todo);
    assert.equal(f.box.children[2],bday);
  } finally {f.dom.window.close();}
});

test('Сохраняется состояние неизменившейся секции',()=>{
  const f=fixture();
  try {
    f.w._patchTodayDOM(f.box,initial);
    const reminder=f.box.children[0];
    reminder.dataset.localState='expanded';
    f.w._patchTodayDOM(f.box,initial.replace('Задача 1','Задача 3'));
    assert.equal(f.box.children[0],reminder);
    assert.equal(reminder.dataset.localState,'expanded');
  } finally {f.dom.window.close();}
});

test('Удалённая секция убирается из DOM',()=>{
  const f=fixture();
  try {
    f.w._patchTodayDOM(f.box,initial);
    f.w._patchTodayDOM(f.box,initial.replace(
      /<div class="today-sec" data-workspace-block="birthdays">.*?<\/div>/,''
    ));
    assert.equal(f.box.children.length,2);
  } finally {f.dom.window.close();}
});
