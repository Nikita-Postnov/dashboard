const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const code=fs.readFileSync('android_assistant_ui.js','utf8');
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function setup(owner=true){
  const dom=new JSDOM('<!doctype html><body><div class="tabs"></div></body>',{url:'https://test.invalid/android/app',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[],drafts=[];
  if(owner)w.NPCoreAndroidUid=42;
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.fetch=async (url,options)=>{
    const payload=JSON.parse(options.body);calls.push({url,payload});
    if(url.endsWith('/context'))return {ok:true,json:async()=>({counts:{tasks:{open:1,overdue:1,high_priority:0}},suggestions:[{label:'Просроченная задача',text:'<img src=x onerror=alert(1)>'}],context:'{"counts":{"tasks":1}}'})};
    if(url.endsWith('/ask'))return {ok:true,json:async()=>({text:'<img src=x onerror=alert(1)>',model:'synthetic'})};
    if(url.endsWith('/automation')){
      const rules={daily:{enabled:false,time:'08:00'},weekly:{enabled:false,time:'09:00',weekday:0},overdue:{enabled:false,time:'18:00'}};
      return {ok:true,json:async()=>({version:payload.op==='save'?1:0,rules:payload.rules||rules,events:[]})};
    }
    throw Error('Unexpected request');
  };
  w.NPCoreNativeQuick={begin:value=>{drafts.push(value);return true;},finish:()=>true};
  w.eval(code);
  const press=async text=>{const b=[...w.document.querySelectorAll('button')].find(x=>(x.textContent===text||x.firstChild?.textContent===text)&&!x.closest('[hidden]'));assert.ok(b,text);b.click();for(let i=0;i<5;i++)await tick();};
  const consent=()=>[...w.document.querySelectorAll('#np-assistant-dialog label')].find(x=>x.textContent.includes('Разрешаю передачу')).querySelector('input');
  return {dom,w,calls,drafts,press,consent};
}
test('assistant unavailable outside Android identity',()=>{
  const {dom,w}=setup(false);try{assert.equal(w.document.getElementById('np-android-assistant-entry'),null);assert.equal(w.NPCoreAutomationMatch,undefined);}finally{dom.window.close();}
});
test('local rules and summary never call AI without consent',async()=>{
  const {dom,w,calls,drafts,press,consent}=setup();
  try{
    await press('NPCore AI · Помощник и правила');
    assert.equal(calls.length,1);assert.ok(calls[0].url.endsWith('/context'));
    assert.equal(calls[0].payload.include_text,false);
    assert.deepEqual(calls[0].payload.sections,['tasks','reminders']);
    assert.equal(w.document.querySelector('img'),null);
    await press('💬 Спросить помощника');
    const [question,context]=w.document.querySelectorAll('#np-assistant-dialog textarea');
    question.value='Что сегодня?';await press('Отправить AI');assert.equal(calls.length,1);
    consent().checked=true;context.value='Changed';context.dispatchEvent(new w.Event('input'));
    await press('Отправить AI');assert.equal(calls.length,1);
    consent().checked=true;await press('Отправить AI');
    assert.deepEqual(calls[1].payload,{question:'Что сегодня?',context:'Changed',confirm_external:true});
    assert.equal(w.document.querySelector('img'),null);
    assert.equal(drafts.length,0);
    await press('Ответ в черновик задачи');
    assert.equal(drafts[0].mode,'todo');assert.equal(drafts[0].text,'<img src=x onerror=alert(1)>');
    assert.equal(w.document.getElementById('np-assistant-dialog').open,false);
  }finally{dom.window.close();}
});
test('selected message requires consent and does not fetch private records',async()=>{
  const {dom,w,calls,press,consent}=setup();
  try{
    assert.equal(w.NPCoreAssistantOpenMessage('private message'),true);
    assert.equal(calls.length,0);
    assert.equal(w.document.querySelectorAll('textarea')[1].value,'private message');
    await press('Отправить AI');assert.equal(calls.length,0);
    consent().checked=true;await press('Отправить AI');
    assert.equal(calls[0].payload.context,'private message');
    assert.equal(w.NPCoreAssistantBack(),true);
    assert.equal(w.document.querySelector('[data-page=home]').hidden,false);
    assert.equal(w.NPCoreAssistantBack(),true);
    assert.equal(w.document.getElementById('np-assistant-dialog').childElementCount,0);
  }finally{dom.window.close();}
});
test('incoming phrase rule is owner-scoped and does not save messages',async()=>{
  const {dom,w,calls,press}=setup();
  try{
    await press('NPCore AI · Помощник и правила');
    await press('📋 Мои правила');
    w.document.querySelector('#np-assistant-dialog input[type=text]').value='сделать до';
    w.document.querySelector('#np-assistant-dialog select').value='reminder';
    await press('Сохранить правило чата');
    assert.equal(w.NPCoreAutomationMatch({out:false,text:'СДЕЛАТЬ ДО пятницы'}),'reminder');
    assert.equal(w.NPCoreAutomationMatch({out:true,text:'сделать до'}),null);
    assert.equal(w.NPCoreAutomationMatch({out:false,text:'другой текст'}),null);
    assert.ok(!w.localStorage.getItem('personal_v2:42:assistant_rules_v1').includes('пятницы'));
    assert.equal(calls.length,1);
    w.NPCoreAndroidUid=43;
    assert.equal(w.NPCoreAutomationMatch({out:false,text:'сделать до'}),null);
  }finally{dom.window.close();}
});


test('server schedules are opt-in, time-scoped and saved with version',async()=>{
  const {dom,w,calls,press}=setup();
  try{
    await press('NPCore AI · Помощник и правила');
    await press('🕒 Расписание');
    const configCall=calls.find(c=>c.url.endsWith('/automation'));
    assert.deepEqual(configCall.payload,{op:'get'});
    const daily=[...w.document.querySelectorAll('label')].find(l=>l.textContent==='Ежедневная сводка').querySelector('input');
    assert.equal(daily.checked,false);daily.checked=true;
    const time=w.document.querySelector('#np-assistant-dialog input[type=time]');
    time.value='07:30';await press('Сохранить расписание');
    const save=calls.find(c=>c.payload.op==='save');
    assert.equal(save.payload.version,0);
    assert.deepEqual(save.payload.rules.daily,{enabled:true,time:'07:30'});
    assert.equal(save.payload.rules.weekly.enabled,false);
    assert.equal(save.payload.rules.overdue.enabled,false);
    assert.ok(!calls.some(c=>c.url.endsWith('/ask')));
  }finally{dom.window.close();}
});

test('assistant menu separates screens, preserves draft and loads schedules only on demand',async()=>{
 const {dom,w,calls,press}=setup();
 try{
   await press('NPCore AI · Помощник и правила');
   const visible=()=>[...w.document.querySelectorAll('.na-page')].filter(x=>!x.hidden).map(x=>x.dataset.page);
   assert.deepEqual(visible(),['home']);assert.equal(calls.filter(x=>x.url.endsWith('/automation')).length,0);
   await press('💬 Спросить помощника');assert.deepEqual(visible(),['ask']);
   const question=w.document.querySelector('[data-page=ask] textarea');question.value='Мой черновик';
   await press('← Назад');assert.deepEqual(visible(),['home']);
   await press('📋 Мои правила');assert.deepEqual(visible(),['rules']);
   await press('← Назад');await press('💬 Спросить помощника');assert.equal(question.value,'Мой черновик');
   assert.equal(w.NPCoreAssistantBack(),true);await press('🕒 Расписание');
   assert.deepEqual(visible(),['schedule']);assert.equal(calls.filter(x=>x.url.endsWith('/automation')).length,1);
   await press('← Назад');await press('🗂 Журнал');assert.deepEqual(visible(),['journal']);
   assert.equal(calls.filter(x=>x.url.endsWith('/automation')).length,1);
   assert.equal(calls.filter(x=>x.url.endsWith('/ask')).length,0);
 }finally{dom.window.close();}
});
test('chat rule can be disabled without losing other local preferences',async()=>{
 const {dom,w,press}=setup();
 try{
   await press('NPCore AI · Помощник и правила');await press('📋 Мои правила');
   const input=w.document.getElementById('na-keyword');input.value='проверка';
   await press('Сохранить правило чата');assert.equal(w.NPCoreAutomationMatch({out:false,text:'Проверка'}),'todo');
   await press('Отключить правило');assert.equal(input.value,'');
   assert.equal(w.NPCoreAutomationMatch({out:false,text:'Проверка'}),null);
   assert.equal(JSON.parse(w.localStorage.getItem('personal_v2:42:assistant_rules_v1')).overdue,true);
 }finally{dom.window.close();}
});

test('changing summary preferences does not save an unfinished chat rule',async()=>{
 const {dom,w,press}=setup();
 try{
   await press('NPCore AI · Помощник и правила');await press('📋 Мои правила');
   const input=w.document.getElementById('na-keyword');input.value='Несохранённая фраза';
   const checkbox=[...w.document.querySelectorAll('label')].find(l=>l.textContent==='Показывать важные задачи').querySelector('input');
   checkbox.checked=false;checkbox.dispatchEvent(new w.Event('change'));
   assert.equal(w.NPCoreAutomationMatch({out:false,text:'Несохранённая фраза'}),null);
   assert.equal(JSON.parse(w.localStorage.getItem('personal_v2:42:assistant_rules_v1')).priority,false);
 }finally{dom.window.close();}
});
test('journal refresh cannot discard unsaved schedule edits',async()=>{
 const {dom,w,calls,press}=setup();
 try{
   await press('NPCore AI · Помощник и правила');await press('🕒 Расписание');
   const time=w.document.querySelector('[data-page=schedule] input[type=time]');
   time.value='07:15';time.dispatchEvent(new w.Event('change'));
   await press('← Назад');await press('🗂 Журнал');await press('Обновить журнал');
   assert.equal(calls.filter(x=>x.url.endsWith('/automation')).length,1);
   await press('← Назад');await press('🕒 Расписание');assert.equal(time.value,'07:15');
   await press('Сохранить расписание');assert.equal(calls.find(x=>x.payload.op==='save').payload.rules.daily.time,'07:15');
 }finally{dom.window.close();}
});
