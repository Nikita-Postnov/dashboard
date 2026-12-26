const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');
const workspace = fs.readFileSync('miniapp_workspace.js', 'utf8');
const {JSDOM}=require('jsdom');

test('Задачи участвуют в общей сортировке Сегодня', () => {
  const start=html.indexOf('function _renderToday(d) {');
  const end=html.indexOf('\nfunction _todayHuman(',start);
  assert.ok(start>=0&&end>start);
  const dom=new JSDOM('<div id="host"></div>',{runScripts:'outside-only'});
  const w=dom.window;
  try {
    w._todayFxData=null;w._ratesLine=()=>'';w.escHtml=s=>String(s??'');
    w._todayHuman=()=>'';w._noteAttachPreview=()=>'';w._todayCardBody=t=>t;
    w.eval(html.slice(start,end));
    const host=w.document.getElementById('host');
    host.innerHTML=w._renderToday({todos:[{id:1,text:'Обычная задача',list:'QA'},{id:2,text:'Просроченная задача',deadline_at:1}]});
    assert.match(host.querySelector('[data-workspace-block="todos"]').textContent,/Обычная задача/);
    assert.match(host.querySelector('[data-workspace-block="overdue"]').textContent,/Просроченная задача/);
    assert.doesNotMatch(host.querySelector('[data-workspace-block="todos"]').textContent,/Просроченная задача/);
  }finally{w.close();}
  const blocks = workspace.match(/const BLOCKS = \[([^\]]+)\]/)[1];
  assert.match(blocks, /'reminders'/);
  assert.match(blocks, /'todos'/);
  assert.match(blocks, /'overdue'/);
});

test('порядок восстанавливается после обновления Сегодня', () => {
  assert.match(
    html,
    /_patchTodayDOM\(box, markup\);[\s\S]*?window\.NPWorkspace\?\.applyToday\(\)/
  );
});

test('разделители продолжают участвовать в сортировке', () => {
  assert.match(workspace, /line\.dataset\.workspaceBlock = id/);
  assert.match(workspace, /order\.indexOf\(id\)/);
});
