const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html','utf8');
const a = html.indexOf('async function delRem(id) {');
const b = html.indexOf('function onToggleBdaysCal(',a);
assert.ok(a >= 0 && b > a);
const code = html.slice(a,b);

async function run(status, body, allowed=true) {
  const calls = [];
  const ctx = {
    confirm:()=>allowed,
    fetch:async(url,options)=>{
      calls.push(['fetch',url,options.method]);
      return {
        ok:status>=200 && status<300,
        status,
        json:async()=>body
      };
    },
    showUndoBar:()=>calls.push(['undo']),
    toast:text=>calls.push(['toast',text]),
    loadReminders:async()=>calls.push(['reload'])
  };
  vm.createContext(ctx);
  vm.runInContext(code,ctx);
  await vm.runInContext('delRem(42)',ctx);
  return calls;
}

test('успешное удаление обновляет список',async()=>{
  const c=await run(200,{ok:true});
  assert.deepEqual(c[0],['fetch','/api/reminders/42','DELETE']);
  assert.ok(c.some(x=>x[0]==='undo'));
  assert.ok(c.some(x=>x[0]==='reload'));
});

test('ошибка HTTP не выдаётся за удаление',async()=>{
  const c=await run(500,{error:'Сбой'});
  assert.ok(!c.some(x=>x[0]==='undo'||x[0]==='reload'));
  assert.ok(c.some(x=>x[0]==='toast'&&x[1].includes('Сбой')));
});

test('серверный отказ не выдаётся за удаление',async()=>{
  const c=await run(200,{ok:false,error:'Запрещено'});
  assert.ok(!c.some(x=>x[0]==='undo'));
  assert.ok(!c.some(x=>x[0]==='reload'));
});

test('отмена не отправляет запрос',async()=>{
  assert.deepEqual(await run(200,{ok:true},false),[]);
});

test('для напоминаний настроен перенос кнопок',()=>{
  assert.match(html,
    /#npcore-miniapp body #reminders-list \.card \.actions\s*\{[^}]*flex-wrap:wrap!important/s);
  assert.match(html,
    /#npcore-miniapp body #reminders-list \.card \.actions > button\.del\s*\{[^}]*margin-left:auto/s);
});
