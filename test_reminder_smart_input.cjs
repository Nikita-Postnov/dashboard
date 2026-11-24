'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');

function section(start,end){
  const from=html.indexOf(start);
  const until=html.indexOf(end,from+start.length);
  assert.ok(from>=0 && until>from,'Не найден раздел '+start);
  return html.slice(from,until);
}
const calendarCode=section('// cal widget','function openCreateModal() {');
const modalCode=section('function openCreateModal() {','function _focusField(target) {');

function fixture(clock={date:'2026-12-31',time:'11:00'}){
  const dom=new JSDOM(html,{url:'https://miniapp.test/miniapp',runScripts:'outside-only'});
  const w=dom.window;
  w.eval([
    "function _localNowDatetime(){return '2026-12-31T12:00';}",
    'function _updateRemDow(){ if(typeof _remQuickUpdatePreview==="function") _remQuickUpdatePreview(); }',
    calendarCode,
    'var editingRemId=null;',
    'function _kbReset() {}',
    'function _focusField() {}',
    modalCode
  ].join('\n'));
  w.NPRecords={clearReminderLink(){}};
  // The isolated modal fixture does not load the attachment renderer.
  w.remRenderAttach=()=>{};
  w._remMoscowNow=()=>clock;
  return {w,get:id=>w.document.getElementById(id),close:()=>w.close()};
}

test('smart input is visible in Russian and does not save automatically',()=>{
  const f=fixture();
  try{
    const input=f.get('rem-text');
    assert.equal(input.getAttribute('oninput'),'_remSmartPreview()');
    assert.equal(input.getAttribute('onblur'),'_remSmartApply()');
    assert.match(f.get('rem-smart-hint').textContent,/послезавтра/);
    assert.ok(html.includes("if (typeof _remSmartApply === 'function' && !_remSmartApply()) return;"));
    assert.ok(f.get('modal-save'));
  }finally{f.close();}
});

test('tomorrow works at the end of the year in Moscow',()=>{
  const f=fixture();
  try{
    const p=f.w._remSmartParse('Напомни мне завтра в 15:00 позвонить клиенту');
    assert.equal(p.datetime,'2027-01-01T15:00');
    assert.equal(p.text,'позвонить клиенту');
  }finally{f.close();}
});

test('day after tomorrow works at the end of the year',()=>{
  const f=fixture();
  try{
    const p=f.w._remSmartParse('Напомни послезавтра в 15:00 позвонить клиенту');
    assert.equal(p.datetime,'2027-01-02T15:00');
    assert.equal(p.text,'позвонить клиенту');
  }finally{f.close();}
});

test('three days and one week cross month and year boundaries',()=>{
  const f=fixture();
  try{
    assert.equal(f.w._remSmartParse('через 3 дня в 17:30 забрать заказ').datetime,'2027-01-03T17:30');
    assert.equal(f.w._remSmartParse('через неделю в 12:00 встреча').datetime,'2027-01-07T12:00');
  }finally{f.close();}
});

test('date without stated time keeps current form time',()=>{
  const f=fixture();
  try{
    const p=f.w._remSmartParse('напомни завтра отправить отчёт',undefined,'18:20');
    assert.equal(p.datetime,'2027-01-01T18:20');
    assert.equal(p.text,'отправить отчёт');
    assert.equal(p.explicitTime,false);
  }finally{f.close();}
});

test('time without date takes the nearest future occurrence',()=>{
  const f=fixture();
  try{
    assert.equal(f.w._remSmartParse('Напомни в 18:00 позвонить').datetime,'2026-12-31T18:00');
    assert.equal(f.w._remSmartParse('Напомни в 09:00 позвонить').datetime,'2027-01-01T09:00');
  }finally{f.close();}
});

test('colloquial morning and evening hours are interpreted',()=>{
  const f=fixture();
  try{
    assert.equal(f.w._remSmartParse('завтра в 9 вечера позвонить').datetime,'2027-01-01T21:00');
    assert.equal(f.w._remSmartParse('завтра в 9 утра позвонить').datetime,'2027-01-01T09:00');
    assert.equal(f.w._remSmartParse('завтра в 3 дня встреча').datetime,'2027-01-01T15:00');
  }finally{f.close();}
});

test('invalid and past times cannot be applied',()=>{
  const f=fixture();
  try{
    assert.match(f.w._remSmartParse('завтра в 25:00 звонок').error,/Проверь время/);
    assert.match(f.w._remSmartParse('сегодня в 09:00 звонок').error,/прошло/);
    assert.match(f.w._remSmartParse('через 90 дней в 12:00 звонок').error,/от 1 до 30/);
  }finally{f.close();}
});

test('text with no scheduling phrase remains untouched',()=>{
  const f=fixture();
  try{
    assert.equal(f.w._remSmartParse('Купить хлеб и молоко'),null);
    f.get('rem-text').value='Купить хлеб и молоко';
    assert.equal(f.w._remSmartApply(),true);
    assert.equal(f.get('rem-text').value,'Купить хлеб и молоко');
  }finally{f.close();}
});

test('automatic apply fills date and time and cleans task text',()=>{
  const f=fixture();
  try{
    f.w.openCreateModal();
    f.get('rem-text').value='Напомни послезавтра в 15:00 позвонить клиенту';
    f.w._remSmartPreview();
    assert.match(f.get('rem-smart-hint').textContent,/2027-01-02, 15:00/);
    assert.equal(f.w._remSmartApply(),true);
    assert.equal(f.get('rem-text').value,'позвонить клиенту');
    assert.equal(f.get('rem-datetime').value,'2027-01-02T15:00');
    assert.equal(f.get('rem-time').value,'15:00');
    assert.equal(f.w.document.querySelector('[data-rem-day-offset="2"]').getAttribute('aria-pressed'),'true');
  }finally{f.close();}
});

test('editing an existing reminder does not reinterpret its text',()=>{
  const f=fixture();
  try{
    f.w.openEditModal({id:17,text:'Встреча завтра в 15:00',datetime_local:'2027-01-10T18:00'});
    assert.equal(f.w._remSmartApply(),true);
    assert.equal(f.get('rem-text').value,'Встреча завтра в 15:00');
    assert.equal(f.get('rem-datetime').value,'2027-01-10T18:00');
  }finally{f.close();}
});
