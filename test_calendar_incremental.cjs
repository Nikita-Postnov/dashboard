const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp.html','utf8');
const a = html.indexOf('function _patchCalGrid(');
const b = html.indexOf('function renderCalGrid()',a);
assert.ok(a > 0 && b > a);
const code = html.slice(a,b);

function setup() {
  const dom = new JSDOM(
    '<div id="cal-grid"></div><div id="cal-events"></div>',
    {runScripts:'outside-only'}
  );
  dom.window.eval(`
    var calData = {year:2026,month:10,days:{'2':[{text:'A'}]}};
    var npProdEnabled = false;
    function getShowBirthdays(){return true;}
    function showDayEvents(day,events){
      const host = document.getElementById('cal-events');
      window.__calDetailRenders = (window.__calDetailRenders || 0) + 1;
      host.textContent = day + ':' + events.map(e=>e.text).join(',');
      host.dataset.calSignature = JSON.stringify([
        2026, 10, String(day), events, npProdEnabled
      ]);
    }
    ${code}
  `);
  const grid = dom.window.document.getElementById('cal-grid');
  const details = dom.window.document.getElementById('cal-events');

  function update(year,month,labels=['A','B','C']) {
    const next = dom.window.document.createElement('div');
    labels.forEach((label,i)=>{
      const cell = dom.window.document.createElement('div');
      cell.className = 'cal-cell';
      cell.dataset.calDay = String(i+1);
      cell.textContent = label;
      cell._npcoreCalEvents = JSON.stringify([label]);
      next.appendChild(cell);
    });
    dom.window._patchCalGrid(grid,next,year,month);
  }
  return {dom,grid,details,update};
}

test('неизменившиеся дни сохраняют DOM',()=>{
  const f=setup();
  try {
    f.update(2026,10);
    const old=f.grid.children[1];
    f.update(2026,10,['X','B','C']);
    assert.equal(f.grid.children[1],old);
  } finally {f.dom.window.close();}
});

test('изменившийся день заменяется',()=>{
  const f=setup();
  try {
    f.update(2026,10);
    const old=f.grid.children[0];
    f.update(2026,10,['X','B','C']);
    assert.notEqual(f.grid.children[0],old);
  } finally {f.dom.window.close();}
});

test('выделенный день сохраняется и события обновляются',()=>{
  const f=setup();
  try {
    f.update(2026,10);
    f.grid.children[1].classList.add('selected');
    f.update(2026,10,['X','B','C']);
    assert.equal(f.grid.children[1].classList.contains('selected'),true);
    assert.equal(f.details.textContent,'2:A');
  } finally {f.dom.window.close();}
});

test('открытый редактор не уничтожается',()=>{
  const f=setup();
  try {
    f.update(2026,10);
    f.grid.children[1].classList.add('selected');
    f.details.innerHTML = '<input value="черновик">';
    const input = f.details.querySelector('input');
    f.update(2026,10,['X','B','C']);
    assert.equal(f.details.querySelector('input'),input);
  } finally {f.dom.window.close();}
});

test('новый месяц сбрасывает прежнее выделение',()=>{
  const f=setup();
  try {
    f.update(2026,10);
    f.grid.children[1].classList.add('selected');
    f.details.textContent = 'Октябрь';
    f.update(2026,11);
    assert.equal(f.grid.querySelector('.selected'),null);
    assert.equal(f.details.textContent,'');
  } finally {f.dom.window.close();}
});

test('изменение текста события обновляет ячейку с теми же точками',()=>{
  const f=setup();
  try {
    f.update(2026,10);
    const changed=f.grid.children[0];
    const unchanged=f.grid.children[1];

    const next=f.dom.window.document.createElement('div');
    for (const old of Array.from(f.grid.children)) {
      const fresh=old.cloneNode(true);
      fresh.classList.remove('selected');
      fresh._npcoreCalEvents=old._npcoreCalEvents;
      if (fresh.dataset.calDay==='1') {
        fresh._npcoreCalEvents=JSON.stringify(['Новое событие']);
      }
      next.appendChild(fresh);
    }

    f.dom.window._patchCalGrid(f.grid,next,2026,10);
    assert.notEqual(f.grid.children[0],changed);
    assert.equal(f.grid.children[1],unchanged);
  } finally {f.dom.window.close();}
});

test('повторная синхронизация не пересоздаёт события выбранного дня',()=>{
  const f=setup();
  try {
    f.update(2026,10);
    f.grid.children[1].classList.add('selected');
    f.update(2026,10);
    const node=f.details.firstChild;
    f.update(2026,10);
    assert.equal(f.details.firstChild,node);
    assert.equal(f.dom.window.__calDetailRenders,1);
  } finally {f.dom.window.close();}
});
