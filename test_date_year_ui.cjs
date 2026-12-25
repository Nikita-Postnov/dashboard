const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const opening = '<script id="npcore-year-normalizer-20261028">';
const start = html.indexOf(opening);
assert.ok(start !== -1, 'global date normalizer is included');
const end = html.indexOf('</script>', start);
const script = html.slice(start + opening.length, end);
const source = new vm.Script(script);
function setup() {
  const listeners = new Map();
  const sandbox = {document: {addEventListener(name, handler, capture) {
    assert.equal(capture, true);
    listeners.set(name, handler);
  }}};
  vm.createContext(sandbox);
  source.runInContext(sandbox);
  return function (type, value, event = 'change', id = '', focused = false) {
    const input = { tagName: 'INPUT', type, value, id };
    sandbox.document.activeElement = focused ? input : null;
    listeners.get(event)({ target: input });
    return input.value;
  };
}
test('two-digit years in native date inputs normalize before onchange handlers', () => {
  const date = setup();
  assert.equal(date('date', '0026-10-28'), '2026-10-28');
  assert.equal(date('datetime-local', '0026-10-28T13:45'), '2026-10-28T13:45');
  assert.equal(date('month', '0026-10'), '2026-10');
  assert.equal(date('week', '0026-W44'), '2026-W44');
});
test('normal date years and unsupported fields remain unchanged', () => {
  const date = setup();
  assert.equal(date('date', '2026-10-28'), '2026-10-28');
  assert.equal(date('date', '1926-10-28'), '1926-10-28');
  assert.equal(date('text', '0026-10-28'), '0026-10-28');
  assert.equal(date('date', '0000-10-28'), '0000-10-28');
  assert.equal(date('date', ''), '');
  assert.equal(date('date', '0012-01-01', 'input'), '2012-01-01');
});
test('global placeholder contrast respects MiniApp theme; spelling history remove stays attached', () => {
  assert.match(html, /html#npcore-miniapp body input::placeholder/);
  assert.match(html, /html#npcore-miniapp body textarea::placeholder/);
  assert.match(html, /color:\s*inherit\s*!important/);
  assert.match(html, /#spell-list \.sp-hist-entry > button\.sp-hist-x/);
  assert.match(html, /flex:\s*0 0 28px\s*!important/);
});

test('numeric birthday year is corrected only when editing completes', () => {
  const date = setup();
  assert.equal(date('number', '26', 'input', 'bday-year'), '26');
  assert.equal(date('number', '26', 'change', 'bday-year'), '2026');
  assert.equal(date('number', '26', 'blur', 'bday-year'), '2026');
  assert.equal(date('number', '2026', 'change', 'bday-year'), '2026');
  assert.equal(date('number', '26', 'change', 'other-number'), '26');
});

 test('focused native dates preserve intermediate digits and commit short year on blur', () => {
  const date = setup();
  assert.equal(date('date', '0019-10-28', 'input', '', true), '0019-10-28');
  assert.equal(date('date', '0019-10-28', 'change', '', true), '0019-10-28');
  assert.equal(date('date', '1995-10-28', 'blur', '', true), '1995-10-28');
  assert.equal(date('datetime-local', '0026-10-28T13:45', 'blur', '', true), '2026-10-28T13:45');
  assert.equal(date('datetime-local', '', 'blur', '', true), '');
  assert.equal(date('month', '0027-10', 'blur', '', true), '2027-10');
  assert.equal(date('week', '0030-W44', 'blur', '', true), '2030-W44');
});

test('legacy month editor still accepts short years', () => {
  const {JSDOM}=require('jsdom');
  const dom=new JSDOM('<body><input id="month" type="month"></body>',{runScripts:'outside-only'});
  try {
    const w=dom.window,d=w.document;w.eval(script);
    const field=d.getElementById('month');field.focus();
    const editor=d.getElementById('np-date-year-editor'),year=editor.querySelector('input');
    year.focus();year.value='26';editor.querySelector('button').click();
    assert.equal(field.value,'');
    field.value='0026-11';field.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(field.value,'2026-11');
  } finally {dom.window.close();}
});
test('task deadline calendar and time wheels support leap dates, cancellation and clearing', () => {
  const {JSDOM}=require('jsdom');
  const dom=new JSDOM('<body><div id="qc-overlay" class="show"><input id="qc-deadline" type="datetime-local"><button id="qc-deadline-wheel"></button></div></body>',{runScripts:'outside-only'});
  try {
    const w=dom.window,d=w.document,field=d.getElementById('qc-deadline'),trigger=d.getElementById('qc-deadline-wheel');
    const tag='<script id="np-task-date-wheel-script">';
    const at=html.indexOf(tag);assert.ok(at>=0);
    w.eval(html.slice(at+tag.length,html.indexOf('</script>',at)));
    field.value='2028-01-31T13:45';
    trigger.click();
    const panel=d.getElementById('np-task-wheel'),cols=panel.querySelectorAll('[role=listbox]');
    assert.equal(cols.length,2);
    const choose=(label,value)=>{const el=panel.querySelector('select[aria-label="'+label+'"]');el.value=value;el.dispatchEvent(new w.Event('change'));};
    choose('Месяц','2');
    assert.equal(panel.querySelectorAll('[data-day]').length,29);
    assert.equal(panel.querySelector('[data-day][aria-pressed=true]').dataset.day,'29');
    choose('Год','2027');
    assert.equal(panel.querySelectorAll('[data-day]').length,28);
    const button=t=>Array.from(panel.querySelectorAll('button')).find(b=>b.textContent===t);
    button('Отмена').click();assert.equal(field.value,'2028-01-31T13:45');
    trigger.click();choose('Месяц','2');
    panel.querySelector('[data-day="14"]').click();
    cols[0].querySelector('[data-value="9"]').click();
    cols[1].querySelector('[data-value="5"]').click();
    button('Выбрать').click();assert.equal(field.value,'2028-02-14T09:05');
    trigger.click();button('Без срока').click();assert.equal(field.value,'');
  } finally {dom.window.close();}
});

test('shared picker handles dynamic date and time fields, constraints and existing handlers', () => {
  const {JSDOM}=require('jsdom');
  const dom=new JSDOM('<body><input id="rem-time" type="time" value="13:45"><input id="since-date" type="date" value="2026-11-25" max="2026-11-25" required></body>',{runScripts:'outside-only'});
  try {
    const w=dom.window,d=w.document;
    const tag='<script id="np-task-date-wheel-script">',at=html.indexOf(tag);
    w.eval(html.slice(at+tag.length,html.indexOf('</script>',at)));
    const time=d.getElementById('rem-time'),date=d.getElementById('since-date');
    let changes=0;time.addEventListener('change',()=>changes++);
    time.click();
    const panel=d.getElementById('np-task-wheel'),cols=panel.querySelectorAll('[role=listbox]');
    const button=t=>Array.from(panel.querySelectorAll('button')).find(b=>b.textContent===t);
    assert.equal(panel.querySelector('.np-task-calendar').hidden,true);
    cols[0].querySelector('[data-value="8"]').click();cols[1].querySelector('[data-value="9"]').click();
    button('Выбрать').click();assert.equal(time.value,'08:09');assert.equal(changes,1);
    date.click();assert.equal(panel.querySelector('.np-wheel-columns').hidden,true);
    assert.equal(button('Очистить').hidden,true);
    panel.querySelector('[data-day="26"]').click();button('Выбрать').click();
    assert.equal(date.value,'2026-11-25');assert.equal(panel.hidden,false);
    assert.ok(panel.querySelector('[role=alert]').textContent);
    panel.querySelector('[data-day="24"]').click();button('Выбрать').click();
    assert.equal(date.value,'2026-11-24');assert.equal(panel.hidden,true);
    const dynamic=d.createElement('input');dynamic.type='datetime-local';dynamic.value='2027-01-03T12:00';d.body.appendChild(dynamic);
    dynamic.click();assert.equal(panel.querySelector('.np-task-calendar').hidden,false);assert.equal(panel.querySelector('.np-wheel-columns').hidden,false);
    panel.querySelector('[data-day="4"]').click();button('Выбрать').click();assert.equal(dynamic.value,'2027-01-04T12:00');
    dynamic.disabled=true;dynamic.click();assert.equal(panel.hidden,true);
  } finally {dom.window.close();}
});

test('task deadline presets use explicit Moscow times, preserve the wheel and never select a past preset',()=>{
  const {JSDOM}=require('jsdom');
  const dom=new JSDOM('<body><div id="qc-overlay" class="show"><div id="qc-planning"><input id="qc-deadline" type="datetime-local"><div id="qc-deadline-presets">'+['today','tomorrow','week','clear'].map(x=>'<button data-qc-deadline="'+x+'">'+x+'</button>').join('')+'</div><button id="qc-deadline-wheel"></button></div></div></body>',{runScripts:'outside-only'});
  try{
    const w=dom.window,d=w.document,field=d.getElementById('qc-deadline');
    let now=Date.parse('2026-12-31T20:30:00Z'),changes=0;w.Date.now=()=>now;
    const tag='<script id="np-task-date-wheel-script">',at=html.indexOf(tag);
    w.eval(html.slice(at+tag.length,html.indexOf('</script>',at)));
    const b=name=>d.querySelector('[data-qc-deadline="'+name+'"]');
    field.addEventListener('change',()=>changes++);
    b('today').click();assert.equal(field.value,'2026-12-31T23:59');
    assert.equal(b('today').getAttribute('aria-pressed'),'true');
    b('tomorrow').click();assert.equal(field.value,'2027-01-01T09:00');
    b('week').click();assert.equal(field.value,'2027-01-07T09:00');
    assert.equal(d.getElementById('qc-deadline-wheel').textContent,'07.01.2027  09:00');
    // Stale visible button is revalidated at click time.
    now=Date.parse('2026-12-31T20:59:30Z');b('today').click();
    assert.equal(field.value,'2027-01-07T09:00');assert.equal(b('today').disabled,true);
    now=Date.parse('2026-12-31T21:00:00Z');b('week').click();
    assert.equal(field.value,'2027-01-08T09:00','Moscow midnight changes the day');
    b('clear').click();assert.equal(field.value,'');
    assert.equal(changes,5);
    field.disabled=true;b('tomorrow').click();assert.equal(field.value,'');
  }finally{dom.window.close();}
});
