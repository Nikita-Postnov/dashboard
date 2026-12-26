const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('let _calLoadSequence =');
const end = html.indexOf('function _patchCalGrid(', start);
assert.ok(start >= 0 && end > start);

test('запоздавший ответ не заменяет текущий месяц', async () => {
  const dom = new JSDOM(
    '<div id="cal-grid"></div><div id="cal-events"></div>',
    {runScripts: 'outside-only'}
  );
  try {
    const w = dom.window;
    const requests = [];
    w.NPWorkspace = {isRefreshing:()=>false, deferRender:()=>false};
    w._cachedJson = url => new Promise(resolve => {
      requests.push({url, resolve});
    });
    w.eval(`
      let calYear=2026, calMonth=10, calData=null;
      function renderCalGrid(){
        document.getElementById('cal-grid').dataset.rendered =
          calData.month;
      }
      ${html.slice(start,end)}
      globalThis.testCalendar = {
        load:loadCalendar,
        setMonth:m=>{calMonth=m},
        data:()=>calData
      };
    `);

    const first = w.testCalendar.load();
    w.testCalendar.setMonth(11);
    const second = w.testCalendar.load();

    assert.equal(requests.length,2);
    assert.match(requests[0].url,/2026\/10$/);
    assert.match(requests[1].url,/2026\/11$/);

    requests[1].resolve({year:2026,month:11,days:{}});
    await second;
    requests[0].resolve({year:2026,month:10,days:{}});
    await first;

    assert.equal(w.testCalendar.data().month,11);
    assert.equal(
      w.document.getElementById('cal-grid').dataset.rendered,
      '11'
    );
  } finally {
    dom.window.close();
  }
});


test('запоздавшая копия календаря другого аккаунта не появляется на экране',async()=>{
 const dom=new JSDOM('<div id="cal-grid"></div><div id="cal-events"></div>',{runScripts:'outside-only'});
 const w=dom.window;
 try{
  let uid='owner',resolve;
  w._todayIdentity=()=>uid;
  w.NPWorkspace={isRefreshing:()=>false,deferRender:()=>false};
  w._cachedJson=()=>new Promise(r=>resolve=r);
  w.eval(`
    let calYear=2027,calMonth=1,calData=null;
    function renderCalGrid(){document.getElementById('cal-grid').textContent=calData.days['2'][0].text;}
    ${html.slice(start,end)}
    window.__load=loadCalendar;
  `);
  const old=w.__load();uid='other';
  resolve({year:2027,month:1,days:{'2':[{type:'plan',text:'Личный план'}]},plans_included:true});
  await old;
  assert.doesNotMatch(w.document.getElementById('cal-grid').textContent,/Личный план/);
  const current=w.__load();
  resolve({year:2027,month:1,days:{'2':[{type:'plan',text:'Другой план'}]},plans_included:true});
  await current;assert.equal(w.document.getElementById('cal-grid').textContent,'Другой план');
 }finally{w.close();}
});
