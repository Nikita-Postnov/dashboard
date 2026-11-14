'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');

const a=html.indexOf('function calOpenEventForm(');
const b=html.indexOf('function escAttr(s)',a);
assert.ok(a>0 && b>a);
const handlers=html.slice(a,b);

function fixture(){
  const dom=new JSDOM(html,{url:'https://npcore.test/miniapp',runScripts:'outside-only'});
  const w=dom.window;
  w.HTMLElement.prototype.scrollIntoView=function(){};
  w.eval([
    'var calYear=2026,calMonth=11;',
    'var calData={year:2026,month:11,days:{"20":[{type:"event",id:8,text:"Моя запись",time:"12:30"}]}};',
    'function toast(value){window.__toast=value;}',
    'async function reloadCalThenDay(day){window.__reloadedDay=day;}',
    handlers
  ].join('\n'));
  return {w,get:id=>w.document.getElementById(id),close:()=>w.close()};
}

test('Календарь объясняет приватность личных напоминаний',()=>{
  const f=fixture();
  try{
    assert.match(f.get('cal-private-note').textContent,/только их владельцу/);
    assert.ok(f.get('cal-add-event'));
    assert.ok(f.get('cal-event-form'));
  }finally{f.close();}
});

test('Создание по выбранному дню заполняет московскую дату',()=>{
  const f=fixture();
  try{
    f.w.calOpenEventForm(20);
    assert.equal(f.get('cal-event-datetime').value,'2026-11-20T12:00');
    assert.equal(f.get('cal-event-id').value,'');
    assert.notEqual(f.get('cal-event-form').style.display,'none');
  }finally{f.close();}
});

test('Редактирование открывает только выбранное личное событие',()=>{
  const f=fixture();
  try{
    f.w.calOpenEventForm(20,8);
    assert.equal(f.get('cal-event-id').value,'8');
    assert.equal(f.get('cal-event-text').value,'Моя запись');
    assert.equal(f.get('cal-event-datetime').value,'2026-11-20T12:30');
    f.w.calOpenEventForm(20,17);
    assert.equal(f.get('cal-event-id').value,'8');
  }finally{f.close();}
});

test('Создание события не передаёт user_id из интерфейса',async()=>{
  const f=fixture();
  try{
    const requests=[];
    f.w.fetch=async(url,options)=>{
      requests.push({url,options});
      return {ok:true,status:200,json:async()=>({ok:true,event:{id:22}})};
    };
    f.w.calOpenEventForm(20);
    f.get('cal-event-text').value='Встреча с клиентом';
    await f.w.calSaveEvent();
    assert.equal(requests.length,1);
    assert.equal(requests[0].url,'/api/calendar/events');
    assert.equal(requests[0].options.method,'POST');
    assert.deepEqual(JSON.parse(requests[0].options.body),{
      text:'Встреча с клиентом',datetime:'2026-11-20T12:00'
    });
    assert.equal(f.w.__reloadedDay,20);
    assert.equal(f.get('cal-event-form').style.display,'none');
  }finally{f.close();}
});

test('Изменение использует PATCH по id',async()=>{
  const f=fixture();
  try{
    let request;
    f.w.fetch=async(url,options)=>{
      request={url,options};
      return {ok:true,status:200,json:async()=>({ok:true})};
    };
    f.w.calOpenEventForm(20,8);
    f.get('cal-event-text').value='Обновлённая встреча';
    await f.w.calSaveEvent();
    assert.equal(request.url,'/api/calendar/events/8');
    assert.equal(request.options.method,'PATCH');
  }finally{f.close();}
});

test('Серверная ошибка авторизации не скрывается и не сохраняет событие',async()=>{
  const f=fixture();
  try{
    f.w.fetch=async()=>({ok:false,status:403,json:async()=>({})});
    f.w.calOpenEventForm(20);
    f.get('cal-event-text').value='Событие';
    await f.w.calSaveEvent();
    assert.match(f.get('cal-event-error').textContent,/заново для входа/);
    assert.notEqual(f.get('cal-event-form').style.display,'none');
    assert.equal(f.w.__reloadedDay,undefined);
  }finally{f.close();}
});

test('Удаление требует подтверждения и отправляет только id',async()=>{
  const f=fixture();
  try{
    let requested=null;
    f.w.confirm=()=>true;
    f.w.fetch=async(url,options)=>{
      requested={url,options};
      return {ok:true,status:200,json:async()=>({ok:true})};
    };
    await f.w.calDeleteEvent(8,20);
    assert.equal(requested.url,'/api/calendar/events/8');
    assert.equal(requested.options.method,'DELETE');
    assert.equal(f.w.__reloadedDay,20);
  }finally{f.close();}
});
