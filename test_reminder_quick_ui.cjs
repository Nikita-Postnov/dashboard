'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');

function section(start,end){
  const i=html.indexOf(start);
  const j=html.indexOf(end,i+start.length);
  assert.ok(i>=0&&j>i,'Не найден участок: '+start);
  return html.slice(i,j);
}

const calendarCode=section('// cal widget','function openCreateModal() {');
const modalCode=section('function openCreateModal() {','function _focusField(target) {');
const secondCalendarCode=section('// cal2 widget (второй календарь)','async function saveReminder() {');

function fixture() {
  const dom=new JSDOM(html,{url:'https://miniapp.test/miniapp',runScripts:'outside-only'});
  const w=dom.window;
  w.eval([
    "function _localNowDatetime(){return '2026-12-31T23:40';}",
    'function _updateRemDow(){ _remQuickUpdatePreview(); }',
    calendarCode,
    'var editingRemId=null;',
    'function _kbReset() {}',
    'function _focusField() {}',
    modalCode,
    secondCalendarCode
  ].join('\n'));
  w.NPRecords={clearReminderLink(){}};
  // Modal fixture evaluates only part of miniapp.html; stub the external renderer.
  w.remRenderAttach=()=>{};
  w._remMoscowNow=()=>({date:'2026-12-31',time:'22:40'});
  return {w,close:()=>w.close(),get:id=>w.document.getElementById(id)};
}

test('Russian reminder form keeps calendar, recurrence, location and attachments',()=>{
  const f=fixture();
  try {
    assert.equal(f.get('rem-text').getAttribute('lang'),'ru');
    assert.equal(f.get('rem-text').getAttribute('rows'),'4');
    assert.ok(f.get('rem-calendar-details').contains(f.get('rem-cal')));
    for (const id of ['rem-add-time-btn','rem-time2-box','rem-geo-enabled','rem-attach-sec']) {
      assert.ok(f.get('rem-more-options').contains(f.get(id)),id+' должен остаться доступным');
    }
    assert.deepEqual(Array.from(f.w.document.querySelectorAll('#rem-date-shortcuts button'),
      button=>button.textContent.trim()),['Сегодня','Завтра','Послезавтра','Через 3 дня','Через неделю']);
    assert.deepEqual(Array.from(f.w.document.querySelectorAll('.rem-quick-times button'),
      button=>button.textContent.trim()),['09:00','12:00','18:00','21:00']);
  }finally{f.close();}
});

test('tomorrow and a week presets handle year boundary in Moscow',()=>{
  const f=fixture();
  try {
    f.get('rem-datetime').value='2026-12-31T12:00';
    f.w._syncCalFromInput();
    f.w._remQuickDay(1);
    assert.equal(f.get('rem-datetime').value,'2027-01-01T12:00');
    assert.equal(f.get('rem-time').value,'12:00');
    assert.match(f.get('rem-when-preview').textContent,/1 января 2027/);
    assert.equal(f.w.document.querySelector('[data-rem-day-offset="1"]').getAttribute('aria-pressed'),'true');
    f.w._remQuickDay(7);
    assert.equal(f.get('rem-datetime').value,'2027-01-07T12:00');
  }finally{f.close();}
});

test('day after tomorrow preset handles year boundary in Moscow',()=>{
  const f=fixture();
  try {
    f.get('rem-datetime').value='2026-12-31T12:00';
    f.w._syncCalFromInput();
    f.w._remQuickDay(2);
    assert.equal(f.get('rem-datetime').value,'2027-01-02T12:00');
    assert.equal(f.get('rem-time').value,'12:00');
    assert.match(f.get('rem-when-preview').textContent,/2 января 2027/);
    assert.equal(f.w.document.querySelector('[data-rem-day-offset="2"]').getAttribute('aria-pressed'),'true');
  }finally{f.close();}
});

test('today shortcut never schedules a past Moscow time near midnight',()=>{
  const f=fixture();
  try {
    f.get('rem-datetime').value='2026-12-31T09:00';
    f.w._syncCalFromInput();
    f.w._localNowDatetime=()=> '2027-01-01T00:30';
    f.w._remQuickDay(0);
    assert.equal(f.get('rem-datetime').value,'2027-01-01T00:30');
    assert.equal(f.get('rem-time').value,'00:30');
    assert.equal(f.get('rem-when-preview').dataset.past,'false');
  }finally{f.close();}
});

test('quick time changes the actual saved timestamp and highlights selection',()=>{
  const f=fixture();
  try {
    f.get('rem-datetime').value='2027-01-03T09:00';
    f.w._syncCalFromInput();
    f.w._remQuickTime('18:00');
    assert.equal(f.get('rem-datetime').value,'2027-01-03T18:00');
    assert.equal(f.get('rem-time').value,'18:00');
    assert.equal(f.w.document.querySelector('[data-rem-time="18:00"]').getAttribute('aria-pressed'),'true');
    assert.match(f.get('rem-when-preview').textContent,/18:00 \(Москва\)/);
  }finally{f.close();}
});

test('new reminder closes additional settings, editing a georeminder expands them',()=>{
  const f=fixture();
  try {
    f.w.openCreateModal();
    assert.equal(f.get('rem-more-options').open,false);
    assert.equal(f.get('rem-calendar-details').open,false);
    f.w.openEditModal({
      id:17,text:'Забрать посылку',datetime_local:'2027-01-02T14:00',
      geo_lat:55.7,geo_lon:37.6,geo_radius_m:200,geo_place_name:'Почта'
    });
    assert.equal(f.get('rem-more-options').open,true);
    assert.equal(f.get('rem-geo-enabled').checked,true);
    assert.equal(f.get('rem-datetime').value,'2027-01-02T14:00');
    assert.equal(f.get('rem-text').value,'Забрать посылку');
    assert.equal(f.get('rem-geo-name').value,'Почта');
    f.w.openCreateModal();
    assert.equal(f.get('rem-more-options').open,false);
    assert.equal(f.get('rem-geo-enabled').checked,false);
    assert.equal(f.get('rem-geo-name').value,'');
  }finally{f.close();}
});

test('Today retains the current quick-entry container and voice/text entry paths',()=>{
  const f=fixture();
  try {
    const quickEntry=f.get('today-quick-entry');
    assert.ok(quickEntry,'Today quick-entry container must exist');
    assert.equal(quickEntry.getAttribute('role'),'group');
    assert.match(html,/quickEntry\.style\.display = tab === 'today' \? '' : 'none'/);
    assert.match(html,/window\.qaddOpen = function \(options\)/);
    assert.match(html,/qaddOpen\(\{\s*autoVoice:\s*false\s*\}\)/);
    assert.match(html,/if \(autoVoice && !alreadyOpen\) \{\s*window\.qaddMic\(\)/);
    assert.match(html,/window\.qaddMic = async function \(\)/);
  }finally{f.close();}
});


function attachSharedPicker(f) {
  const tag='<script id="np-task-date-wheel-script">';
  const start=html.indexOf(tag);
  assert.ok(start>=0,'shared date-time picker script exists');
  const end=html.indexOf('</script>',start);
  f.w.eval(html.slice(start+tag.length,end));
  return f.w.document;
}
function changePickerSelect(w,label,value){
  const panel=w.document.getElementById('np-task-wheel');
  const select=panel.querySelector('select[aria-label="'+label+'"]');
  assert.ok(select,'missing picker select '+label);
  select.value=String(value);
  select.dispatchEvent(new w.Event('change',{bubbles:true}));
}
function pickerButton(w,label) {
  return Array.from(w.document.querySelectorAll('#np-task-wheel button'))
    .find(el=>el.textContent===label);
}

test('first reminder uses shared date and time dialog with independent year and leap-day correction',()=>{
  const f=fixture();
  try {
    const d=attachSharedPicker(f);
    f.get('rem-datetime').value='2028-02-29T13:45';
    f.w._syncCalFromInput();
    const trigger=d.querySelector('#rem-cal [data-np-datetime-trigger="rem-datetime"]');
    assert.ok(trigger,'primary reminder has shared picker trigger');
    assert.match(trigger.textContent,/29.02.2028/);
    trigger.click();
    const panel=d.getElementById('np-task-wheel');
    assert.equal(panel.hidden,false);
    assert.equal(panel.querySelector('.np-task-calendar').hidden,false);
    assert.equal(panel.querySelector('.np-calendar-today-row button').textContent,'Сегодня');
    assert.equal(panel.querySelector('.np-wheel-columns').hidden,false);
    changePickerSelect(f.w,'Год','2027');
    assert.equal(panel.querySelectorAll('button[data-day]').length,28);
    pickerButton(f.w,'Выбрать').click();
    assert.equal(f.get('rem-datetime').value,'2027-02-28T13:45');
    assert.equal(f.get('rem-time').value,'13:45');
    assert.match(d.querySelector('#rem-cal button').textContent,/28.02.2027/);
    assert.match(f.get('rem-when-preview').textContent,/28 февраля 2027/);

    d.querySelector('#rem-cal button').click();
    changePickerSelect(f.w,'Год','2028');
    panel.querySelector('[data-day="29"]').click();
    pickerButton(f.w,'Выбрать').click();
    assert.equal(f.get('rem-datetime').value,'2028-02-29T13:45');
  }finally{f.close();}
});

test('second reminder time shares same dialog and cancellation preserves original date',()=>{
  const f=fixture();
  try {
    const d=attachSharedPicker(f);
    f.get('rem-datetime').value='2027-01-14T09:27';
    f.w._syncCalFromInput();
    f.w._toggleSecondTime();
    const second=f.get('rem-datetime2');
    second.value='2027-01-15T17:05';
    f.w._sync2CalFromInput();
    const trigger=d.querySelector('#rem-cal2 [data-np-datetime-trigger="rem-datetime2"]');
    assert.ok(trigger);
    trigger.click();
    changePickerSelect(f.w,'Месяц','2');
    pickerButton(f.w,'Отмена').click();
    assert.equal(second.value,'2027-01-15T17:05');
    trigger.click();
    changePickerSelect(f.w,'Год','2029');
    pickerButton(f.w,'Выбрать').click();
    assert.equal(second.value,'2029-01-15T17:05');
    assert.equal(f.get('rem-datetime').value,'2027-01-14T09:27');
    assert.match(d.querySelector('#rem-cal2 button').textContent,/15.01.2029/);
  }finally{f.close();}
});

test('native date and time inputs keep using the same shared picker',()=>{
  const f=fixture();
  try {
    const d=attachSharedPicker(f);
    const time=f.get('rem-time');
    time.value='12:00';
    time.click();
    const panel=d.getElementById('np-task-wheel');
    assert.equal(panel.hidden,false);
    assert.equal(panel.querySelector('.np-task-calendar').hidden,true);
    pickerButton(f.w,'Отмена').click();

    const other=d.createElement('input');
    other.type='date';other.value='2026-12-31';d.body.appendChild(other);
    other.click();
    assert.equal(panel.hidden,false);
    assert.equal(panel.querySelector('.np-wheel-columns').hidden,true);
    changePickerSelect(f.w,'Год','2027');
    pickerButton(f.w,'Выбрать').click();
    assert.equal(other.value,'2027-12-31');
  }finally{f.close();}
});
