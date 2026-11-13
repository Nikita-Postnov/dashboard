'use strict';
// Все редакторы должны принимать текст поверх вспомогательных панелей,
// сохранять курсор и не перехватывать ввод из закрытых окон.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
const begin = html.indexOf('function _focusField(target) {');
const end = html.indexOf('function _kbReset()', begin);
assert.ok(begin >= 0 && end > begin);
const focusSource = html.slice(begin, end);

function fixture({sheet='records-sheet', modal='qc-overlay', hiddenSheet=false, extraModal=false}={}) {
  const sheetHtml = sheet ? '<div id="' + sheet + '" class="workspace-sheet" style="z-index:99990;' +
      (hiddenSheet ? 'display:none;' : '') + '"><input id="sheet-input" value="Черновик"></div>' : '';
  const modalHtml = '<div id="' + modal + '" class="modal-overlay show"><input id="target-field" value=""></div>';
  const nextHtml = extraModal ? '<div id="other-overlay" class="modal-overlay show" style="z-index:99992"><input id="other-field"></div>' : '';
  const markup = '<!doctype html><html id="npcore-miniapp"><head><style>' + css +
    '</style><style>.workspace-sheet{position:fixed;inset:0;display:flex;z-index:99990}</style></head><body>' +
    sheetHtml + modalHtml + nextHtml +
    '<div id="closed-overlay" class="modal-overlay"><input id="closed-field"></div>' +
    '<input id="inline-field"></body></html>';
  const dom = new JSDOM(markup, {url:'https://miniapp.test',runScripts:'outside-only'});
  const w = dom.window, doc = w.document;
  let hideCalls = 0, viewportCalls = 0;
  w.hideFabPopover = () => {hideCalls++;};
  w._syncInputViewport = () => {viewportCalls++;};
  w.eval(focusSource);
  return {w,doc,hideCalls:()=>hideCalls,viewportCalls:()=>viewportCalls,close:()=>w.close()};
}
const modes = [
  ['modal-overlay','Напоминания'],
  ['qc-overlay','Заметки и задачи'],
  ['rec-overlay','Повторяющиеся напоминания'],
  ['bday-overlay','Дни рождения'],
  ['subs-overlay','Подписки'],
  ['exp-overlay','Расходы'],
  ['mtr-add-overlay','Счётчики'],
  ['shop-edit-overlay','Покупки'],
];
for(const [id,title] of modes) {
  for(const sheet of ['records-sheet','workspace-sheet']) {
    test(title + ' принимает ввод над ' + sheet,()=>{
      const f=fixture({sheet,modal:id});
      try {
        const {doc,w}=f;
        const el=doc.getElementById('target-field');
        w._focusField(el);
        assert.equal(doc.activeElement,el,'поле должно получить фокус');
        const modal=doc.getElementById(id), panel=doc.getElementById(sheet);
        const zModal=parseInt(w.getComputedStyle(modal).zIndex,10);
        const zSheet=parseInt(w.getComputedStyle(panel).zIndex,10);
        assert.ok(zModal>zSheet,'модальное окно должно быть поверх панели');
        assert.equal(f.hideCalls(),1);
        assert.equal(f.viewportCalls(),1);
        const value='Русский текст 😀';
        el.value=value;
        el.setSelectionRange(3,3);
        w._focusField(el);
        assert.equal(el.value,value,'текст не должен стираться');
        assert.equal(el.selectionStart,3,'курсор не должен сбрасываться');
      }finally{f.close();}
    });
  }
}
test('новое поле в панели не перекрывается старой скрытой панелью',()=>{
  const f=fixture({sheet:'records-sheet',hiddenSheet:true,modal:'qc-overlay'});
  try {
    f.w._focusField('target-field');
    assert.equal(f.doc.activeElement.id,'target-field');
  }finally{f.close();}
});
test('закрытый редактор не перехватывает фокус у текущего поля',()=>{
  const f=fixture({modal:'qc-overlay'});
  try {
    f.w._focusField('target-field');
    const before=f.doc.activeElement;
    f.w._focusField('closed-field');
    assert.equal(f.doc.activeElement,before);
  }finally{f.close();}
});
test('нижний слой и фоновое поле не забирают фокус у верхнего диалога',()=>{
  const f=fixture({modal:'qc-overlay',extraModal:true});
  try {
    f.w._focusField('other-field');
    assert.equal(f.doc.activeElement.id,'other-field');
    f.w._focusField('target-field');
    assert.equal(f.doc.activeElement.id,'other-field');
    f.w._focusField('sheet-input');
    assert.equal(f.doc.activeElement.id,'other-field');
    f.w._focusField('inline-field');
    assert.equal(f.doc.activeElement.id,'other-field');
  }finally{f.close();}
});
test('после закрытия верхнего слоя ввод возвращается в нижний',()=>{
  const f=fixture({modal:'qc-overlay',extraModal:true});
  try {
    f.w._focusField('other-field');
    f.doc.getElementById('other-overlay').classList.remove('show');
    f.w._focusField('target-field');
    assert.equal(f.doc.activeElement.id,'target-field');
  }finally{f.close();}
});
test('без открытых панелей можно редактировать поля вкладки',()=>{
  const f=fixture({sheet:null,modal:'qc-overlay'});
  try {
    f.doc.getElementById('qc-overlay').classList.remove('show');
    f.w._focusField('inline-field');
    assert.equal(f.doc.activeElement.id,'inline-field');
  }finally{f.close();}
});
test('заблокированное поле не должно получить фокус',()=>{
  const f=fixture({modal:'qc-overlay'});
  try {
    f.doc.getElementById('target-field').disabled=true;
    f.w._focusField('target-field');
    assert.notEqual(f.doc.activeElement.id,'target-field');
  }finally{f.close();}
});
