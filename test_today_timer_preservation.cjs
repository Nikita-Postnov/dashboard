const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html','utf8');
const a = html.indexOf('async function loadToday() {');
const b = html.indexOf('function _updateTodayBadge(',a);
assert.ok(a >= 0 && b > a);
const code = html.slice(a,b);

function setup() {
  const dom = new JSDOM(
    '<div id="today-list"><div class="today-sec">Старые данные</div></div>',
    {runScripts:'outside-only'}
  );
  const w = dom.window;
  w.eval(`
    var _todayFxSequence = 0, _todayLoadSequence = 0;
    function _todayIdentity(){return "synthetic-owner";}
    function loadSharedWidget(){}
    function _todaySharedWidgetBoot(){loadSharedWidget(false);}
    async function _cachedJson(){return {reminders:[],todos:[]};}
    function _renderToday(){return '<div class="today-sec">Новые данные</div>';}
    function _patchTodayDOM(box,markup){box.innerHTML=markup;}
    function _updateTodayBadge(){}
    function _tmTick(){window.timerChecks=(window.timerChecks||0)+1;}
    window.NPWorkspace={
      isRefreshing:()=>false,
      deferRender:()=>false,
      applyToday:()=>{}
    };
    ${code}
  `);
  return {dom,w,box:w.document.getElementById('today-list')};
}

test('обновление Сегодня сохраняет работающий секундомер',async()=>{
  const f=setup();
  try {
    const timer=f.w.document.createElement('div');
    timer.id='tm-box';
    const clock=f.w.document.createElement('span');
    clock.className='tm-clock';
    clock.textContent='00:12:34';
    timer.append(clock);
    f.box.prepend(timer);

    await f.w.loadToday();

    assert.equal(f.box.querySelector('#tm-box'),timer);
    assert.equal(f.box.querySelector('.tm-clock'),clock);
    assert.equal(clock.textContent,'00:12:34');
    assert.equal(f.box.firstElementChild,timer);
    assert.match(f.box.textContent,/Новые данные/);

    await f.w.loadToday();

    assert.equal(f.box.querySelector('#tm-box'),timer);
    assert.equal(clock.textContent,'00:12:34');
    assert.equal(f.w.timerChecks,2);
  } finally {
    f.dom.window.close();
  }
});
