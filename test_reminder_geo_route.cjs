const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

const source=fs.readFileSync('miniapp_workspace.js','utf8');

test('геонапоминание направляется прямо в API',()=>{
  assert.match(source,/const reminderGeoEdit/);
  assert.match(source,/key\.startsWith\('geo_'\)/);

  const start=source.indexOf('if(reminderGeoEdit) {');
  const end=source.indexOf('if(body && updatePath',start);

  assert.ok(start>=0 && end>start);
  const branch=source.slice(start,end);

  assert.match(branch,/nativeFetch\(input,options\)/);
  assert.doesNotMatch(branch,/enqueue\(/);
  assert.match(branch,/response\.ok/);
  assert.match(branch,/W\.acknowledgeSaved\(editCheckpoint\)/);
  assert.match(source,/editCheckpoint=W\.saveCheckpoint\(root\.id\)/);
  const ack=source.slice(source.indexOf('W.acknowledgeSaved ='),source.indexOf('W.fieldCheckpoint ='));
  assert.match(ack,/root\._workspaceContext === id/);
  assert.match(ack,/root\._workspaceGeneration === generation/);
  assert.match(ack,/JSON\.stringify\(fields\(root\)\) === checkpoint\.fields/);
  assert.match(ack,/clearDraft\(id\)/);
});

test('обычная очередь изменения записей сохранена',()=>{
  assert.match(source,/if\(body && updatePath\(url\.pathname,method\)\)/);
  assert.match(source,/enqueue\(url\.pathname,queuedBody,undefined,method,base\)/);
});

test('ветка геонапоминаний не перехватывает другие API',()=>{
  assert.match(source,/method === 'PATCH'/);
  assert.match(source,/api\\.*reminders/);
});

test('пустые геополя исключаются из офлайн-очереди',()=>{
  assert.match(source,/const queuedBody/);
  assert.match(source,/Object\.fromEntries/);
  assert.match(source,/!key\.startsWith\('geo_'\) \|\| value != null/);
  assert.match(source,/enqueue\(url\.pathname,queuedBody,undefined,method,base\)/);
});
