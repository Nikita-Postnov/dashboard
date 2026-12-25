const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const start = html.indexOf('window.shPersonalReminders = function');
const source = html.slice(start, html.indexOf('window.shAdd =', start));
const flush = async () => { for (let i=0;i<8;i++) await new Promise(resolve=>setImmediate(resolve)); };

function fixture() {
  const dom = new JSDOM('<!doctype html><body>', {url:'https://miniapp.test',runScripts:'outside-only'});
  const w=dom.window, requests=[], toasts=[];
  let reminders=[], fail=false, hold=null;
  const items=[{id:10,text:'Хлеб <img src=x onerror=evil()>'}];
  w.AbortController=AbortController;
  w._focusField=el=>el.focus(); w.toast=text=>toasts.push(text);
  w.fetch=async (url,opt)=>{
    const body=opt.body ? JSON.parse(opt.body) : null;
    requests.push({url,method:opt.method,body});
    if(opt.method==='GET') return {ok:true,json:async()=>({ok:true,title:'Покупки <script>evil()</script>',items,reminders:reminders.slice()})};
    if(opt.method==='POST') {
      if(hold) await hold;
      if(fail) throw new w.TypeError('offline');
      reminders.push({id:7,...body,status:'scheduled'});
      return {ok:true,json:async()=>({ok:true,id:7,status:'scheduled'})};
    }
    if(opt.method==='PATCH') {reminders=reminders.map(r=>r.id===7?{...r,...body}:r);return {ok:true,json:async()=>({ok:true,id:7,status:'scheduled'})};}
    reminders=[];
    return {ok:true,json:async()=>({ok:true,changed:true})};
  };
  w.eval(source);
  const open=async()=>{w.shPersonalReminders(42);await flush();};
  const el=id=>w.document.getElementById('sh-reminder-'+id);
  const btn=text=>[...w.document.querySelectorAll('button')].find(el=>el.textContent===text);
  return {dom,w,requests,toasts,items,open,el,btn,
          setFail:v=>{fail=v;}, setHold:v=>{hold=v;},setReminders:v=>{reminders=v;}};
}

test('list offers a personal reminder and dialog focuses immediately without dismissing on misclick',async()=>{
  assert.match(html, /button\('Личное напоминание',function\(\)\{if\(!busy&&alive\(\)\)window\.shPersonalReminders\(listId\);\}\)/);
  assert.match(html,/onclick="shListSchedules\('/);
  const f=fixture();try{
    f.w.shPersonalReminders(42);
    assert.equal(f.w.document.activeElement,f.el('text'));
    await flush();
    const copy = f.w.document.body.textContent;
    assert.match(copy, /Владельцу бота.*в тему общих списков.*видят участники темы/);
    assert.match(copy, /Остальным — в личные сообщения/);
    assert.doesNotMatch(copy, /получаю только я/i);
    assert.equal(f.w.document.querySelectorAll('script,img').length,0);
    const sheet=f.w.document.getElementById('records-sheet');
    sheet.dispatchEvent(new f.w.MouseEvent('click',{bubbles:true}));
    assert.equal(f.w.document.getElementById('records-sheet'),sheet);
    sheet.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(f.w.document.getElementById('records-sheet'),null);
  }finally{f.dom.window.close();}
});

test('date is sent as epoch, selected item and text go to scoped API and cancellation retains form',async()=>{
  const f=fixture();try{
    await f.open();f.el('target').value='10';f.el('text').value='  Проверить хлеб  ';
    const stamp=new f.w.Date(f.el('date').value).getTime()/1000;
    f.btn('Сохранить напоминание').click();await flush();
    const req=f.requests.find(r=>r.method==='POST');
    assert.equal(req.url,'/api/shared/42/reminders');
    assert.deepEqual(Object.keys(req.body).sort(),['due_at','item_id','request_id','text']);
    assert.equal(req.body.due_at,stamp);assert.equal(req.body.item_id,10);
    assert.equal(req.body.text,'Проверить хлеб');assert.match(req.body.request_id,/^[a-f0-9]{32}$/);
    assert.equal(f.el('text').value,'');assert.match(f.w.document.body.textContent,/Проверить хлеб/);
    f.el('text').value='Следующий текст';f.btn('Удалить').click();await flush();
    assert.equal(f.requests.find(r=>r.method==='DELETE').url,'/api/shared/42/reminders/7');
    assert.equal(f.el('text').value,'Следующий текст');assert.match(f.w.document.body.textContent,/Напоминаний нет/);
  }finally{f.dom.window.close();}
});

test('network failure preserves fields, retry uses same nonce, changed content uses a new nonce',async()=>{
  const f=fixture();try{
    await f.open();f.setFail(true);f.el('text').value='Мой текст';
    const date=f.el('date').value;
    for(let i=0;i<2;i++){f.btn('Сохранить напоминание').click();await flush();}
    let posts=f.requests.filter(r=>r.method==='POST');
    assert.equal(posts.length,2);assert.equal(posts[0].body.request_id,posts[1].body.request_id);
    assert.equal(f.el('text').value,'Мой текст');assert.equal(f.el('date').value,date);
    assert.match(f.w.document.querySelector('[role=alert]').textContent,/Нет связи/);
    f.el('text').value='Другой текст';f.btn('Сохранить напоминание').click();await flush();
    posts=f.requests.filter(r=>r.method==='POST');assert.notEqual(posts[1].body.request_id,posts[2].body.request_id);
    f.setFail(false);f.btn('Сохранить напоминание').click();await flush();
    posts=f.requests.filter(r=>r.method==='POST');assert.equal(posts[2].body.request_id,posts[3].body.request_id);
    assert.equal(f.el('text').value,'');
  }finally{f.dom.window.close();}
});

test('double click and Escape during save cannot interrupt or duplicate the submission',async()=>{
  const f=fixture();try{
    await f.open();let release;f.setHold(new Promise(resolve=>{release=resolve;}));
    f.btn('Сохранить напоминание').click();f.btn('Сохранить напоминание').click();
    assert.equal(f.requests.filter(r=>r.method==='POST').length,1);
    assert.equal(f.el('text').disabled,true);
    const sheet=f.w.document.getElementById('records-sheet');
    sheet.dispatchEvent(new f.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    assert.equal(f.w.document.getElementById('records-sheet'),sheet);
    release();await flush();assert.equal(f.el('text').disabled,false);
  }finally{f.dom.window.close();}
});

test('uncertain save can be retried after its due time using the original receipt',async()=>{
  const f=fixture();try{
    await f.open();f.setFail(true);f.el('text').value='Сохранить один раз';
    f.btn('Сохранить напоминание').click();await flush();
    const first=f.requests.find(r=>r.method==='POST');
    f.w.Date.now=()=>first.body.due_at*1000+60000;
    f.setFail(false);f.btn('Сохранить напоминание').click();await flush();
    const posts=f.requests.filter(r=>r.method==='POST');
    assert.equal(posts.length,2);assert.equal(posts[0].body.request_id,posts[1].body.request_id);
  }finally{f.dom.window.close();}
});

test('past date does not call API and completed selection is never silently changed to whole list',async()=>{
  const f=fixture();try{
    await f.open();f.el('date').value='2000-01-01T00:00';
    f.btn('Сохранить напоминание').click();await flush();
    assert.equal(f.requests.filter(r=>r.method==='POST').length,0);
    assert.equal(f.w.document.activeElement,f.el('date'));
    f.el('target').value='10';f.items.length=0;
    f.btn('Обновить').click();await flush();
    assert.equal(f.el('target').value,'10');
    assert.match(f.el('target').selectedOptions[0].textContent,/выполнен или удалён/);
  }finally{f.dom.window.close();}
});

test('late request from a closed dialog cannot overwrite the new dialog',async()=>{
  const f=fixture();try{
    const fetch=f.w.fetch;let release;
    f.w.fetch=async(url,opt)=>{await new Promise(resolve=>{release=resolve;});return fetch(url,opt);};
    f.w.shPersonalReminders(42);f.btn('Закрыть').click();
    f.w.fetch=fetch;await f.open();f.el('text').value='Не терять';release();await flush();
    assert.equal(f.el('text').value,'Не терять');
  }finally{f.dom.window.close();}
});


test('editing preserves reminder identity and changes time, text and target through PATCH', async()=>{
  const f=fixture();try{
    f.setReminders([{id:7,due_at:Date.now()/1000+7200,text:'Исходный текст',item_id:10,status:'scheduled'}]);
    await f.open(); f.btn('Изменить').click();
    assert.equal(f.el('text').value,'Исходный текст'); assert.equal(f.el('target').value,'10');
    f.el('text').value='Новый текст'; f.el('target').value=''; f.el('date').value='2099-04-05T12:30';
    f.btn('Сохранить изменения').click(); await flush();
    const req=f.requests.find(r=>r.method==='PATCH');
    assert.equal(req.url,'/api/shared/42/reminders/7'); assert.equal(req.body.text,'Новый текст');
    assert.equal(req.body.item_id,null); assert.equal(req.body.expected.text,'Исходный текст');
    assert.equal(req.body.due_at,new Date('2099-04-05T12:30').getTime()/1000);
    assert.equal(f.requests.filter(r=>r.method==='POST').length,0);
    f.btn('Изменить').click(); f.btn('Новое напоминание').click();
    assert.equal(f.el('text').value,''); assert.ok(f.btn('Сохранить напоминание'));
  }finally{f.dom.window.close();}
});
