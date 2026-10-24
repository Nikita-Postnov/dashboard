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
