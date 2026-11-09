const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'),'utf8');
const document = new JSDOM(html).window.document;

test('центр уведомлений содержит все реально подключённые параметры',()=>{
  const d=document.getElementById('notify-time-box');
  assert.ok(d && d.tagName==='DETAILS');
  for(const id of ['ns-digest-on','notify-time','ns-weekend','ns-birthday-on',
    'ns-birthday-time','ns-birthday-days','ns-reminder-sound','ns-shared-sound',
    'ns-escalate','ns-quiet-on','ns-quiet-start','ns-quiet-end','ns-quiet-days',
    'ns-quiet-urgent','ns-shared-changes','ns-shared-nudges','ns-shared-invites',
    'ns-system-errors','ns-system-errors-sound','ns-test','ns-save','ns-status']) {
    assert.ok(d.querySelector('#'+id),id+' отсутствует');
  }
  assert.equal(d.querySelectorAll('#ns-birthday-days input[type=checkbox]').length,6);
  assert.equal(d.querySelectorAll('#ns-quiet-days input[type=checkbox]').length,7);
});

test('резервное копирование перенесено в отдельный раздел Системы',()=>{
  const notify=document.getElementById('notify-time-box');
  const backup=document.getElementById('backup-settings-box');
  assert.ok(backup && backup.querySelector('#backup-time'));
  assert.equal(notify.querySelector('#backup-time'),null);
  assert.match(html,/tab === 'system'.*507121583/);
});

test('кнопки сохранения и сброса связаны с реальными обработчиками',()=>{
  assert.match(html,/function loadNotificationCenter\(\)/);
  assert.match(html,/function saveNotificationCenter\(\)/);
  assert.match(html,/function resetNotificationCenter\(\)/);
  assert.match(html,/fetch\('\/api\/notification_center'/);
  assert.match(html,/fetch\('\/api\/rem_settings'/);
  const b=document.getElementById('ns-save');
  assert.equal(b.getAttribute('onclick'),'saveNotificationCenter()');
});

test('все обычные inline scripts продолжают компилироваться',()=>{
  for(const script of document.querySelectorAll('script:not([src])')) {
    const type=(script.getAttribute('type')||'').toLowerCase();
    if(type && type!=='text/javascript' && type!=='application/javascript' && type!=='module')continue;
    const code=script.textContent;
    if(!code.trim())continue;
    if(type==='module')continue;
    assert.doesNotThrow(()=>new vm.Script(code), 'Ошибка компиляции inline JavaScript');
  }
});


test('системные уведомления не доступны в разделе без роли владельца',()=>{
  const system=document.getElementById('ns-system-panel');
  assert.ok(system);
  assert.equal(system.style.display,'none');
  assert.match(html,/system\.style\.display = data\.is_owner \? '' : 'none'/);
});

test('тестовое уведомление использует защищённый API и ожидает подтверждения',()=>{
  const testBtn=document.getElementById('ns-test');
  assert.equal(testBtn.getAttribute('onclick'),'sendNotificationTest()');
  assert.match(html,/fetch\('\/api\/notification_center\/test'/);
  assert.match(html,/!response\.ok \|\| !result\.ok \|\| !result\.sent/);
});
