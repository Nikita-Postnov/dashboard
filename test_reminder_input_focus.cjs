'use strict';
// Регрессия: новая форма напоминания должна быть доступна поверх ранее открытых панелей.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const css = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
function source(begin, end, from = 0) {
  const a = html.indexOf(begin, from);
  const b = html.indexOf(end, a + begin.length);
  assert.ok(a >= 0 && b > a, 'Отсутствует участок исходного кода: ' + begin);
  return html.slice(a, b);
}
const open = source('function openCreateModal() {', 'function openEditModal(r)');
const focus = source('function _focusField(target) {', 'function _kbReset()');
const save = source('async function saveReminder() {', 'async function toggleRemTemplate', html.indexOf('function openCreateModal() {'));
function fixture(sheetId) {
  const fields = [
    '<h3 id="modal-title"></h3><div id="rem-link-caption"></div>',
    '<textarea id="rem-text" rows="8"></textarea><input id="rem-datetime" type="hidden">',
    '<div id="rem-dow"></div><div id="rem-time2-box" style="display:none"></div>',
    '<input id="rem-datetime2" type="hidden"><button id="rem-add-time-btn"></button>',
    '<input id="rem-geo-enabled" type="checkbox"><div id="rem-geo-fields"></div>',
    '<input id="rem-geo-coords"><input id="rem-geo-name"><input id="rem-geo-radius">',
    '<div id="rem-attach-sec"></div><button id="modal-save"></button>'
  ].join('');
  const sheet = sheetId ? '<div id="' + sheetId + '" class="workspace-sheet"><input id="sheet-field"></div>' : '';
  const markup = '<!doctype html><html id="npcore-miniapp"><head><style>' + css +
    '</style><style>.workspace-sheet{position:fixed;inset:0;z-index:99990;display:flex}</style></head><body>' +
    sheet + '<div id="modal-overlay" class="modal-overlay"><div class="modal">' + fields +
    '</div></div></body></html>';
  const dom = new JSDOM(markup, {url:'https://miniapp.test',runScripts:'outside-only'});
  const w = dom.window, requests = [], messages = [];
  w.NPRecords = {clearReminderLink(){},reminderLink(){return null;}};
  w.NPWorkspace = {formOpened(){}};
  w.hideFabPopover = ()=>{};
  w._syncInputViewport = ()=>{};
  w._stHide = ()=>{};
  w._kbReset = ()=>{};
  w._localNowDatetime = ()=>'2026-11-14T08:00';
  w._updateRemDow = ()=>{};
  w._syncCalFromInput = ()=>{};
  w.toast = value=>messages.push(value);
  w.closeModal = ()=>w.document.getElementById('modal-overlay').classList.remove('show');
  w.loadReminders = ()=>{};
  w.fetch = async (url,options)=>{
    requests.push({url,options});
    return {ok:true,status:200,json:async()=>({ok:true,id:42})};
  };
  w.eval('var editingRemId=null, _remNewFiles=[];');
  w.eval(focus + '\n' + open + '\n' + save);
  return {w,requests,messages,close:()=>w.close()};
}
for (const sheetId of [null, 'records-sheet', 'workspace-sheet']) {
  test('фокус нового напоминания' + (sheetId ? ' поверх ' + sheetId : ' без панелей'), ()=>{
    const f = fixture(sheetId);
    try {
      f.w.openCreateModal();
      const doc=f.w.document, overlay=doc.getElementById('modal-overlay');
      assert.ok(overlay.classList.contains('show'));
      assert.equal(doc.activeElement,doc.getElementById('rem-text'));
      if (sheetId) {
        const z1=parseInt(f.w.getComputedStyle(overlay).zIndex,10);
        const z2=parseInt(f.w.getComputedStyle(doc.getElementById(sheetId)).zIndex,10);
        assert.ok(z1>z2,'Модальное окно перекрыто панелью');
      }
    } finally {f.close();}
  });
}
test('закрытое окно не перехватывает фокус',()=>{
  const f=fixture('records-sheet');
  try {
    const doc=f.w.document, previous=doc.getElementById('sheet-field');
    previous.focus();
    f.w._focusField('rem-text');
    assert.equal(doc.activeElement,previous);
  } finally {f.close();}
});
test('введённая кириллица и перенос строки сохраняются после смены даты и отправляются',async()=>{
  const f=fixture('records-sheet');
  try {
    f.w.openCreateModal();
    const field=f.w.document.getElementById('rem-text');
    const typed='Купить лекарства\nПозвонить в 18:00';
    for(const ch of typed) {
      const before=new f.w.InputEvent('beforeinput',{bubbles:true,cancelable:true,data:ch,inputType:'insertText'});
      assert.equal(field.dispatchEvent(before),true);
      field.setRangeText(ch,field.selectionStart,field.selectionEnd,'end');
      field.dispatchEvent(new f.w.InputEvent('input',{bubbles:true,data:ch,inputType:'insertText'}));
    }
    assert.equal(field.value,typed);
    assert.equal(f.w.document.activeElement,field);
    f.w.document.getElementById('rem-datetime').value='2026-11-15T18:00';
    f.w._syncCalFromInput();
    assert.equal(field.value,typed);
    await f.w.saveReminder();
    assert.equal(f.requests.length,1);
    assert.equal(f.requests[0].url,'/api/reminders');
    assert.equal(f.requests[0].options.method,'POST');
    const body=JSON.parse(f.requests[0].options.body);
    assert.equal(body.text,typed);
    assert.equal(body.datetime,'2026-11-15T18:00');
    assert.equal(f.messages.at(-1),'✅ Создано');
  } finally {f.close();}
});
