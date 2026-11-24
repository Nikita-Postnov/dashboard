'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync(__dirname + '/miniapp.html','utf8');
const helperStart = html.indexOf('// New reminder attachments are staged locally');
const helperEnd = html.indexOf('function _remCur()',helperStart);
const saveStart = html.lastIndexOf('async function saveReminder()');
const saveEnd = html.indexOf('\n}\n',saveStart) + 2;
assert.ok(helperStart > 0 && helperEnd > helperStart && saveStart > 0 && saveEnd > saveStart);
const helper = html.slice(helperStart,helperEnd);
const save = html.slice(saveStart,saveEnd);

function setup({failFirst=false,link=null}={}) {
  const dom = new JSDOM(html,{url:'https://miniapp.test/miniapp',runScripts:'outside-only'});
  const w = dom.window, requests=[],messages=[];
  let failed = false, closed=0;
  w.eval('var editingRemId=null;');
  w.eval(helper + '\n' + save);
  w.toast = message => messages.push(message);
  w._remSmartApply = () => true;
  w.NPRecords = {reminderLink:()=>link};
  w._remCur = () => (w._remsCache || []).find(r=>r.id===w.editingRemId);
  w.loadReminders = () => {};
  w.closeModal = () => {closed++;};
  w.fetch = async (url,options={}) => {
    const body = options.body instanceof w.FormData
      ? {record:JSON.parse(options.body.get('record')),files:options.body.getAll('files')}
      : JSON.parse(options.body);
    requests.push({url,method:options.method,body});
    if(failFirst && !failed){failed=true;throw Error('offline');}
    return {ok:true,status:200,json:async()=>({ok:true,id:requests.length})};
  };
  w.document.getElementById('rem-datetime').value='2026-12-12T14:00';
  w.document.getElementById('rem-text').value='';
  w.document.getElementById('rem-time2-box').style.display='none';
  const file=(name,mime) => new w.File(['synthetic-content'],name,{type:mime,lastModified:123});
  const choose=(...files) => w._remNewChooseFiles({files,value:'selected'});
  return {w,dom,requests,messages,file,choose,closed:()=>closed,close:()=>w.close()};
}

test('photo alone creates reminder via multipart without a placeholder message',async()=>{
  const f=setup();
  try{
    assert.ok(f.w.document.getElementById('rem-new-attachments'));
    assert.ok(f.w.document.getElementById('rem-new-photo-input'));
    f.choose(f.file('image.png','image/png'));
    await f.w.saveReminder();
    assert.equal(f.requests.length,1);
    assert.equal(f.requests[0].url,'/api/records/with-attachments');
    assert.equal(f.requests[0].body.record.type,'reminder');
    assert.equal(f.requests[0].body.record.text,'');
    assert.equal(f.requests[0].body.files[0].name,'image.png');
    assert.equal(f.requests[0].body.record.datetime,'2026-12-12T14:00');
    assert.equal(f.closed(),1);
  }finally{f.close();}
});

test('PDF alone creates reminder and keeps original MIME and name',async()=>{
  const f=setup();
  try{
    f.choose(f.file('invoice.pdf','application/pdf'));
    await f.w.saveReminder();
    assert.equal(f.requests.length,1);
    assert.equal(f.requests[0].body.record.text,'');
    assert.equal(f.requests[0].body.files[0].type,'application/pdf');
    assert.equal(f.requests[0].body.files[0].name,'invoice.pdf');
  }finally{f.close();}
});

test('empty reminder without text or file is rejected before a network request',async()=>{
  const f=setup();
  try{
    await f.w.saveReminder();
    assert.equal(f.requests.length,0);
    assert.match(f.messages[0],/текст или хотя бы один файл/);
  }finally{f.close();}
});

test('failed upload retains files and idempotency key for an exact retry',async()=>{
  const f=setup({failFirst:true});
  try{
    f.choose(f.file('photo.jpg','image/jpeg'));
    await f.w.saveReminder();
    assert.equal(f.closed(),0);
    assert.equal(f.w._remNewFiles.length,1);
    await f.w.saveReminder();
    assert.equal(f.requests.length,2);
    assert.equal(f.requests[0].body.record.request_id,f.requests[1].body.record.request_id);
    assert.equal(f.closed(),1);
  }finally{f.close();}
});

test('second selected time creates independent reminder with its own request key',async()=>{
  const f=setup();
  try{
    f.choose(f.file('photo.png','image/png'));
    f.w.document.getElementById('rem-time2-box').style.display='block';
    f.w.document.getElementById('rem-datetime2').value='2026-12-12T18:00';
    await f.w.saveReminder();
    assert.equal(f.requests.length,2);
    assert.notEqual(f.requests[0].body.record.request_id,f.requests[1].body.record.request_id);
    assert.equal(f.requests[1].body.record.datetime,'2026-12-12T18:00');
    assert.equal(f.requests[1].body.files[0].name,'photo.png');
  }finally{f.close();}
});

test('an existing file-only reminder can be edited without forcing text',async()=>{
  const f=setup();
  try{
    f.w.editingRemId=17;
    f.w._remsCache=[{id:17,attachments:[{id:'abc',name:'photo.png'}]}];
    await f.w.saveReminder();
    assert.equal(f.requests[0].url,'/api/reminders/17');
    assert.equal(f.requests[0].method,'PATCH');
    assert.equal(f.requests[0].body.text,'');
  }finally{f.close();}
});

test('linked reminder remains linked when saved with an attachment',async()=>{
  const link={type:'note',id:3,key:'valid'};
  const f=setup({link});
  try{
    f.choose(f.file('photo.png','image/png'));
    await f.w.saveReminder();
    assert.deepEqual(f.requests[0].body.record.link_to,link);
  }finally{f.close();}
});

test('file limits are applied to combined selections without losing earlier files',()=>{
  const f=setup();
  try{
    f.choose(f.file('keep.pdf','application/pdf'));
    const initial=f.w._remNewFiles.length;
    f.choose(...Array.from({length:10},(_,i)=>f.file('extra-'+i+'.png','image/png')));
    assert.equal(f.w._remNewFiles.length,initial);
    assert.match(f.messages.at(-1),/Не более 10/);
  }finally{f.close();}
});
