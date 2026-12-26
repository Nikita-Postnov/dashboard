const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html','utf8');
function extract(start,end) {
  const a=html.indexOf(start);
  const b=html.indexOf(end,a);
  assert.ok(a>=0 && b>a);
  return html.slice(a,b);
}
const patch=extract('function _patchCalGrid(', 'function renderCalGrid()');
const display=extract('function showDayEvents(day, events) {','function escAttr(s)');

test('настоящая панель событий обновляется только при изменении данных',()=>{
  const dom=new JSDOM(
    '<div id="cal-grid"></div><div id="cal-events"></div>',
    {runScripts:'outside-only'}
  );
  try {
    const w=dom.window;
    w.eval(`
      var calData={year:2026,month:10,days:{
        '2':[{type:'birthday',text:'Событие А'}]
      }};
      var npProdEnabled=false;
      function getShowBirthdays(){return true;}
      function escCal(s){return String(s);}
      ${display}
      ${patch}
    `);
    const grid=w.document.getElementById('cal-grid');
    const details=w.document.getElementById('cal-events');

    function update() {
      const next=w.document.createElement('div');
      for(let day=1;day<=3;day++){
        const c=w.document.createElement('div');
        c.className='cal-cell';
        c.dataset.calDay=String(day);
        c.textContent=String(day);
        c._npcoreCalEvents=JSON.stringify(
          w.calData.days[String(day)]||[]
        );
        next.appendChild(c);
      }
      w._patchCalGrid(grid,next,2026,10);
    }

    update();
    grid.children[1].classList.add('selected');
    update();
    const original=details.firstElementChild;
    assert.ok(original);
    assert.match(details.textContent,/Событие А/);

    update();
    assert.equal(details.firstElementChild,original);

    w.calData.days['2']=[
      {type:'birthday',text:'Событие Б'}
    ];
    update();
    assert.notEqual(details.firstElementChild,original);
    assert.match(details.textContent,/Событие Б/);
    assert.ok(grid.children[1].classList.contains('selected'));
  } finally {
    dom.window.close();
  }
});


test('единый календарь различает план, срок, напоминание, событие и ДР; переход на точную дату',()=>{
  const dom=new JSDOM(html,{url:'https://npcore.test/miniapp',runScripts:'outside-only'});
  const w=dom.window;
  try{
    w.eval(`
      var calData={year:2027,month:1,plans_included:true,days:{
        '2':[{type:'plan',id:10,text:'<img src=x>',time:'09:30',deadline_time:'18:00',done:false},
          {type:'plan',id:11,text:'Без времени',time:null,done:true},
          {type:'todo',id:12,text:'Только срок',time:'13:00'},
          {type:'reminder',id:13,text:'Напоминание',time:'14:00'},
          {type:'event',id:14,text:'Событие',time:'15:00'},
          {type:'birthday',text:'ДР'}]}}
      var npProdEnabled=false;
      function getShowBirthdays(){return true;}
      function npProdUpdateControls(){}
      function npProdShowSummary(){}
      function _icon(){return '';}
      function escCal(s){return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');}
      ${extract('function _patchCalGrid(', 'window.revealLinkedCalendarEvent =')}
      ${display}
    `);
    w.renderCalGrid();
    const d=w.document,cell=d.querySelector('[data-cal-day="2"]');
    assert.equal(cell.querySelectorAll('.cal-dot').length,6);
    assert.ok(cell.querySelector('.cal-dot-plan-with-deadline'));
    assert.ok(cell.querySelector('.cal-dot-todo'));
    cell.click();
    const events=d.getElementById('cal-events');
    assert.equal(events.querySelectorAll('.cal-record').length,6);
    assert.equal(events.querySelector('img'),null);
    const plan=events.querySelector('[data-cal-kind="plan"]');
    assert.match(plan.textContent,/План: 09:30 МСК/);assert.match(plan.textContent,/Срок: 18:00 МСК/);
    const completed=events.querySelector('.cal-plan-done');
    assert.match(completed.textContent,/без времени/);assert.match(completed.textContent,/Выполнен/);
    assert.equal(plan.querySelector('button').dataset.calPlanDate,'2027-01-02');
    assert.match(plan.querySelector('button').getAttribute('onclick'),/openTodayPlanDay\('2027-01-02'\)/);
    assert.match(events.querySelector('[data-cal-kind="todo"]').textContent,/Срок задачи/);
    assert.match(events.querySelector('[data-cal-kind="reminder"]').textContent,/Напоминание/);
    assert.equal(d.getElementById('cal-unified-status').hidden,true);
    w.calData.plans_included=false;w.renderCalGrid();
    assert.equal(d.getElementById('cal-unified-status').hidden,false);
    assert.match(d.getElementById('cal-unified-status').textContent,/недоступны/);
  }finally{w.close();}
});
