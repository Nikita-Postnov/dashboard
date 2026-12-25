'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync(__dirname + '/miniapp_workspace.js', 'utf8');
const start = source.indexOf('function _workspaceHideRedundantSeparators(host)');
const end = source.indexOf('W.applyToday = applyToday;', start);
assert.ok(start >= 0 && end > start, 'Найдены обработчики разделителей и экрана Сегодня');
const code = source.slice(start, end + 'W.applyToday = applyToday;'.length);

function fixture(order, hidden = []) {
  const dom = new JSDOM('<!doctype html><section id="workspace-today">' +
    '<div id="today-list"><div data-workspace-block="reminders">Напоминание</div></div>' +
    '<div id="today-ocr" data-workspace-block="ocr">Текст с изображения</div>' +
    '<div data-workspace-block="separator1"></div>' +
    '<div data-workspace-block="separator2"></div>' +
    '<div data-workspace-block="separator3"></div>' +
    '<div data-workspace-block="separator4"></div>' +
    '<div data-workspace-block="separator5"></div>' +
    '<div id="shared-widget" data-workspace-block="shared">Общий список</div>' +
    '</section>', {runScripts:'outside-only'});
  const w = dom.window;
  const blocks = ['reminders','todos','birthdays','weather','shared',
    'countdown','fx','time','qr','ocr','separator1','separator2','separator3',
    'separator4','separator5'];
  w.eval('var currentTab="today";' +
    'var W={};' +
    'var BLOCKS=' + JSON.stringify(blocks) + ';' +
    'var prefs={today:' + JSON.stringify({order,hidden,compact:false}) + '};' +
    'function $(id){return document.getElementById(id);}' +
    code
  );
  return {
    window:w,
    apply:()=>w.W.applyToday(),
    hidden:id=>w.document.querySelector('[data-workspace-block="'+id+'"]').hidden,
    add:function(name){
      const el=w.document.createElement('div');
      el.dataset.workspaceBlock=name;
      el.textContent=name;
      w.document.getElementById('workspace-today').append(el);
      return el;
    },
    close:()=>w.close()
  };
}

test('На скриншоте: пять разделителей после OCR автоматически скрываются',()=>{
  const f=fixture(['reminders','ocr','separator1','separator2','separator3',
    'separator4','separator5'], ['shared']);
  try {
    f.apply();
    assert.equal(f.hidden('ocr'),false);
    for(let i=1;i<=5;i++) assert.equal(f.hidden('separator'+i),true);
    assert.match(source,/margin:7px 4px/);
  } finally {f.close();}
});

test('Две соседние линии между блоками превращаются в одну',()=>{
  const f=fixture(['ocr','separator1','separator2','separator3','shared']);
  try {
    f.apply();
    assert.equal(f.hidden('separator1'),false);
    assert.equal(f.hidden('separator2'),true);
    assert.equal(f.hidden('separator3'),true);
    assert.equal(f.hidden('shared'),false);
  } finally {f.close();}
});

test('Линии перед первым и после последнего блока скрыты',()=>{
  const f=fixture(['separator1','reminders','separator2','ocr','separator3'],['shared']);
  try {
    f.apply();
    assert.equal(f.hidden('separator1'),true);
    assert.equal(f.hidden('separator2'),false);
    assert.equal(f.hidden('separator3'),true);
  } finally {f.close();}
});

test('Явно выключенный пользователем разделитель остаётся выключенным',()=>{
  const f=fixture(['reminders','separator1','separator2','ocr'],['shared','separator1']);
  try {
    f.apply();
    assert.equal(f.hidden('separator1'),true);
    assert.equal(f.hidden('separator2'),false);
  } finally {f.close();}
});

test('При появлении нового блока линия возвращается без изменения настроек',()=>{
  const f=fixture(['ocr','separator1','shared'],['shared','reminders']);
  try {
    f.apply();
    assert.equal(f.hidden('separator1'),true);
    f.window.prefs.today.hidden=['reminders'];
    f.apply();
    assert.equal(f.hidden('separator1'),false);
    assert.equal(f.window.prefs.today.order[1],'separator1');
  } finally {f.close();}
});

test('Повторное обновление интерфейса сохраняет результат',()=>{
  const f=fixture(['reminders','ocr','separator1','separator2'],['shared']);
  try {
    f.apply();
    const first=[f.hidden('separator1'),f.hidden('separator2')];
    f.apply();
    assert.deepEqual([f.hidden('separator1'),f.hidden('separator2')],first);
  } finally {f.close();}
});

test('Разделители доступны в настройках и не удаляются из порядка',()=>{
  const f=fixture(['ocr','separator1','separator2','shared']);
  try {
    f.apply();
    assert.equal(f.window.prefs.today.order.length,4);
    assert.ok(source.includes('Разделитель 13'));
    assert.ok(source.includes('line.dataset.workspaceBlock = id'));
  } finally {f.close();}
});

test('new upcoming plans are inserted near reminders without reordering saved blocks',()=>{
  const f=fixture(['shared','reminders','ocr'],[]);
  try{
    f.window.BLOCKS.push('upcoming_plans');
    const agenda=f.add('upcoming_plans');
    f.apply();
    assert.equal(agenda.hidden,false);
    assert.deepEqual(Array.from(f.window._workspaceTodayOrder(f.window.prefs.today.order)).slice(0,4),
      ['shared','reminders','upcoming_plans','ocr']);
    f.window.prefs.today.order=['upcoming_plans','shared','reminders','ocr'];
    f.window.prefs.today.hidden=['upcoming_plans'];f.apply();
    assert.equal(agenda.hidden,true);
    assert.deepEqual(Array.from(f.window._workspaceTodayOrder(f.window.prefs.today.order)).slice(0,4),
      ['upcoming_plans','shared','reminders','ocr']);
  }finally{f.close();}
});
