'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const editStart=html.indexOf('function openCreateModal() {');
const editEnd=html.indexOf('function _focusField(',editStart);
const saveStart=html.indexOf('async function saveReminder() {',html.indexOf('function openEditModal(r)'));
const saveEnd=html.indexOf('async function toggleRemTemplate',saveStart);
assert.ok(editStart>=0 && editEnd>editStart && saveStart>editEnd && saveEnd>saveStart);
const editSource=html.slice(editStart,editEnd);
const saveSource=html.slice(saveStart,saveEnd);
const attachmentSource=html.slice(html.indexOf('async function _uploadAttachmentBatch('),html.indexOf('window.remRenderAttach = function()'))+html.slice(html.indexOf('window.remUploadAttach = async function('),html.indexOf('function closeModal(saved)'));
const closeSource=html.slice(html.indexOf('function closeModal() {')>=0?html.indexOf('function closeModal() {'):html.indexOf('function closeModal(saved) {'),html.indexOf('// cal2 widget'));
function fixture(record={id:17,text:"Аня &quot;завтра\" O'Connor <tag>",datetime_local:'2026-11-03T14:05',geo_lat:55.7,geo_lon:37.5,geo_radius_m:300,geo_place_name:'Дом'},reply={ok:true}) {
  const ids=['modal-title','rem-link-caption','rem-text','rem-datetime','rem-datetime2','rem-time2-box','rem-add-time-btn','rem-geo-enabled','rem-geo-coords','rem-geo-radius','rem-geo-name','rem-geo-fields','rem-attach-sec','rem-attach-list','rem-attach-hint','modal-save','rem-dow'];
  const controls=ids.map(id=>{
    const type=id==='rem-text'?'textarea':id==='rem-geo-enabled'?'input':id==='rem-geo-radius'||id==='rem-datetime'||id==='rem-datetime2'?'input':id==='modal-save'?'button':'div';
    return '<'+type+' id="'+id+'"'+(id==='rem-geo-enabled'?' type="checkbox"':'')+'></'+type+'>';
  }).join('');
  const dom=new JSDOM('<!doctype html><html><body><div id="modal-overlay"><div>'+controls+'</div></div><button id="edit" onclick="openEditModal(17)">Изменить</button></body></html>',{url:'https://miniapp.test',runScripts:'dangerously'});
  const w=dom.window,requests=[],toasts=[];
  w._remsCache=[record];w.NPRecords={clearReminderLink(){}};w.NPWorkspace={formOpened(){}};
  w._stHide=()=>{};w._kbReset=()=>{};w._focusField=()=>{};
  w._updateRemDow=()=>{};w._syncCalFromInput=()=>{};
  w._localNowDatetime=()=> '2026-11-03T12:00';w.remRenderAttach=()=>{};
  w.toast=x=>toasts.push(x);
  w._stShow=()=>{};
  w.eval(closeSource);
  w.loadReminders=()=>{};
  w.fetch=async(url,options={})=>{
    requests.push({url,options});
    const result=await (typeof reply==='function'?reply(requests.length):reply);
    return {ok:result.status?result.status<400:true,status:result.status||200,
      json:async()=>result};
  };
  w.eval('var editingRemId=null;');
  w.eval(editSource);
  w.eval(attachmentSource);
  w.eval(saveSource);
  return {w,record,requests,toasts,close:()=>w.close()};
}

test('редактор открывается по ID даже с кавычками, HTML и управляющими символами в тексте',()=>{
 const f=fixture({id:17,text:'O\u0027Connor &quot;завтра&quot; <tag>\\n\\t',datetime_local:'2026-11-03T14:05'});
 try{
   assert.doesNotMatch(html,/onclick='openEditModal\(/);
   assert.match(html,/onclick="openEditModal\(\$\{Number\(r.id\)\}\)"/);
   f.w.document.getElementById('edit').click();
   assert.equal(f.w.document.getElementById('rem-text').value,f.record.text);
   assert.equal(f.w.document.getElementById('modal-overlay').classList.contains('show'),true);
 }finally{f.close();}
});
test('редактирование восстанавливает геопривязку и очищает старое второе время',()=>{
 const f=fixture();
 try{
   const el=id=>f.w.document.getElementById(id);
   el('rem-datetime2').value='2026-11-04T10:00';
   el('rem-time2-box').style.display='block';
   f.w.openEditModal(17);
   assert.equal(el('rem-geo-enabled').checked,true);
   assert.equal(el('rem-geo-coords').value,'55.7, 37.5');
   assert.equal(el('rem-geo-radius').value,'300');
   assert.equal(el('rem-geo-name').value,'Дом');
   assert.equal(el('rem-geo-fields').style.display,'block');
   assert.equal(el('rem-time2-box').style.display,'none');
   assert.equal(el('rem-datetime2').value,'');
 }finally{f.close();}
});
test('создание нового напоминания очищает геопривязку предыдущего',()=>{
 const f=fixture();
 try{
   f.w.openEditModal(17);
   f.w.openCreateModal();
   const el=id=>f.w.document.getElementById(id);
   assert.equal(el('rem-geo-enabled').checked,false);
   assert.equal(el('rem-geo-coords').value,'');
   assert.equal(el('rem-geo-name').value,'');
   assert.equal(el('rem-geo-fields').style.display,'none');
 }finally{f.close();}
});
test('изменение напоминания отправляется через PATCH, сохраняя геопривязку',async()=>{
 const f=fixture();
 try{
   f.w.openEditModal(17);
   await f.w.saveReminder();
   assert.equal(f.requests.length,1);
   assert.equal(f.requests[0].url,'/api/reminders/17');
   assert.equal(f.requests[0].options.method,'PATCH');
   const body=JSON.parse(f.requests[0].options.body);
   assert.equal(body.text,f.record.text);
   assert.equal(body.datetime,'2026-11-03T14:05');
   assert.equal(body.geo_lat,55.7);
   assert.equal(body.geo_lon,37.5);
   assert.equal(body.geo_radius_m,300);
   assert.equal(body.geo_place_name,'Дом');
   assert.equal(f.w.document.getElementById('modal-save').disabled,false);
 }finally{f.close();}
});
test('ошибка сервера видна пользователю, редактор остаётся открытым',async()=>{
 const f=fixture(undefined,{ok:false,status:409,error:'Напоминание изменено на другом устройстве'});
 try{
   f.w.openEditModal(17);
   await f.w.saveReminder();
   assert.match(f.toasts.join(' '),/Напоминание изменено на другом устройстве/);
   assert.equal(f.w.document.getElementById('modal-overlay').classList.contains('show'),true);
   assert.equal(f.w.document.getElementById('modal-save').disabled,false);
 }finally{f.close();}
});
test('повторное сохранение до ответа не создаёт второй запрос',async()=>{
 let resolve;const pending=new Promise(r=>resolve=r);
 const f=fixture(undefined,()=>pending);
 try {
   f.w.openEditModal(17);
   const first=f.w.saveReminder();
   const second=f.w.saveReminder();
   resolve({ok:true});
   await Promise.all([first,second]);
   assert.equal(f.requests.length,1);
   assert.equal(f.w.document.getElementById('modal-save').disabled,false);
 }finally{f.close();}
});

test('во время сохранения нельзя закрыть, заменить запись или изменить второе время',async()=>{
 let resolve;const pending=new Promise(r=>resolve=r);
 const f=fixture(undefined,()=>pending);
 try {
   const el=id=>f.w.document.getElementById(id);
   f.w.openEditModal(17);
   const request=f.w.saveReminder();
   f.w.closeModal();
   f.w.openCreateModal();
   f.w.openEditModal({id:42,text:'Другая запись',datetime_local:'2026-11-03T22:00'});
   assert.ok(el('modal-overlay').classList.contains('show'));
   assert.equal(el('rem-text').value,f.record.text);
   assert.equal(el('rem-text').disabled,true);
   assert.equal(el('rem-datetime2').disabled,true);
   resolve({ok:false,status:409,error:'Проверь изменение'});
   await request;
   assert.ok(el('modal-overlay').classList.contains('show'));
   assert.equal(el('rem-text').disabled,false);
   assert.equal(el('rem-text').value,f.record.text);
   f.w.closeModal();
   assert.equal(el('modal-overlay').classList.contains('show'),false);
 } finally {f.close();}
});

test('reminder attachment upload locks record and reconciles exact retry',async()=>{
 let release;const pending=new Promise(r=>release=r);
 const f=fixture(undefined,()=>pending);
 try {
   const el=id=>f.w.document.getElementById(id);
   f.w._remsCache.push({id:42,text:'other',datetime_local:'2026-11-03T22:00',attachments:[]});
   f.w.openEditModal(17);
   const request=f.w.remUploadAttach({files:[new f.w.File(['a'],'file.txt')],value:'chosen'});
   assert.equal(el('modal-save').disabled,true);
   f.w.closeModal(); f.w.openEditModal(42); f.w.openCreateModal();
   await f.w.saveReminder();
   assert.equal(f.requests.length,1);
   assert.equal(f.requests[0].url,'/api/reminders/17/attach');
   release({ok:false,duplicate:true,attachment:{id:'aa',name:'file.txt'}});
   await request;
   assert.equal(f.record.attachments[0].id,'aa');
   assert.equal(f.w._remsCache[1].attachments.length,0);
   assert.equal(el('modal-save').disabled,false);
   assert.equal(el('rem-text').value,f.record.text);
   assert.match(el('rem-attach-hint').textContent,/Уже прикреплено: 1/);
 }finally{f.close();}
});
test('reminder attachment deletion is bound to the original record',async()=>{
 let release;const pending=new Promise(r=>release=r);
 const f=fixture({id:17,text:'record',datetime_local:'2026-11-03T14:05',attachments:[{id:'aa'}]},()=>pending);
 try{
   f.w._remsCache.push({id:42,text:'other',datetime_local:'2026-11-03T22:00',attachments:[{id:'aa'}]});
   f.w.confirm=()=>true;f.w.openEditModal(17);
   const removing=f.w.remDeleteAttach('aa');f.w.openEditModal(42);
   assert.equal(f.requests[0].url,'/api/reminders/17/attach/aa');
   release({ok:true});await removing;
   assert.equal(f.record.attachments.length,0);
   assert.equal(f.w._remsCache[1].attachments.length,1);
 }finally{f.close();}
});
