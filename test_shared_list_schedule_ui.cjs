const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'), vm=require('node:vm');
const html=fs.readFileSync('miniapp.html','utf8');
test('scheduled list form has explicit recipient, future time and separate confirmation',()=>{
  const start=html.indexOf('window._shScheduleRequests ='), end=html.indexOf('window.shPersonalReminders =',start);
  assert.ok(start>=0&&end>start);
  const source=html.slice(start,end);
  new vm.Script(source);
  assert.match(source,/recipients:selected\(\)/);
  assert.match(source,/input.checked=previous.includes\(m.uid\)/);
  assert.match(source,/Подтвердить отправку по расписанию/);
  assert.match(source,/Date.parse\(date.value\+':00\+03:00'\)/);
  assert.match(source,/body.request_id=saved.token/);
  assert.match(source,/request\('POST','',body\)/);
  assert.match(source,/request\('DELETE','\/'\+s.id\)/);
  assert.match(html,/onclick="shListSchedules\('/);
});
