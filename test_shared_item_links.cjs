'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');

const source=fs.readFileSync(__dirname+'/miniapp_records.js','utf8').split('/* Internet memes: one online results page')[0];
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');

function fixture() {
  const dom=new JSDOM('<!doctype html><body>'
    +'<div id="modal-overlay"><input id="rem-link-kind"><input id="rem-link-id"><input id="rem-link-key"><div id="rem-link-caption"></div><textarea id="rem-text"></textarea></div>'
    +'<div id="shared-list"></div></body>',{url:'https://miniapp.test/',runScripts:'outside-only'});
  const w=dom.window,tabs=[],lists=[],scrolls=[],requests=[];
  w.toast=()=>{};
  //НП: Тестовая форма воспроизводит штатную функцию фокуса MiniApp.
  w._focusField=node=>node?.focus();
  w.showTab=async name=>{tabs.push(name);};
  w.shOpen=async id=>{lists.push(id);const row=w.document.createElement('div');row.id='sh-item-27';w.document.getElementById('shared-list').append(row);};
  w._srScrollTo=(id)=>scrolls.push(id);
  w.openCreateModal=()=>{w.document.getElementById('rem-text').value='';};
  w.fetch=async(url,options={})=>{
    requests.push({url,method:options.method||'GET',body:options.body});
    let response={ok:true};
    if(url==='/api/records/shared_item/27')
      response.record={type:'shared_item',id:27,list_id:6,text:'Купить корм',list_title:'Покупки'};
    if(url==='/api/records/shared_item/27/prepare-link')
      response.key='shared_item:27:6:123.5';
    if(url==='/api/records/shared_item/27/links')
      response.items=[{type:'note',id:4,text:'Заметка про корм'}];
    if(url==='/api/records/candidates')
      response.items=[{type:'shared_item',id:27,text:'Купить корм',list_title:'Покупки'},
                      {type:'shared_item',id:28,text:'Купить хлеб',list_title:'Покупки'},
                      {type:'note',id:4,text:'Заметка про корм'}];
    return{ok:true,status:200,json:async()=>response};
  };
  w.eval(source);
  return{dom,w,tabs,lists,scrolls,requests};
}

test('related shared items navigate into their list and highlight exact item',async()=>{
  const f=fixture();
  try{
    await f.w.NPRecords.goto('shared_item',27);
    assert.deepEqual(f.tabs,['shared']);
    assert.deepEqual(f.lists,[6]);
    assert.deepEqual(f.scrolls,['sh-item-27']);
  }finally{f.dom.window.close();}
});

test('ordinary reminder can retain a shared-item source identity',async()=>{
  const f=fixture();
  try{
    await f.w.NPRecords.remind('shared_item',27,'Купить корм');
    assert.equal(f.w.document.getElementById('rem-text').value,'Купить корм');
    //НП: Объект из окна JSDOM имеет другой прототип, сравниваем его содержимое.
    assert.deepEqual(JSON.parse(JSON.stringify(f.w.NPRecords.reminderLink())),{type:'shared_item',id:27,key:'shared_item:27:6:123.5'});
    assert.match(f.w.document.getElementById('rem-link-caption').textContent,/Пункт общего списка/);
  }finally{f.dom.window.close();}
});

test('link chooser lists accessible shared items but excludes current item',async()=>{
  const f=fixture();
  try{
    await f.w.NPRecords.open('shared_item',27);
    const buttons=Array.from(f.w.document.querySelectorAll('#records-sheet button'));
    const chooser=buttons.find(b=>b.textContent==='Связать с записью');
    assert.ok(chooser);chooser.click();
    await new Promise(resolve=>setTimeout(resolve,0));
    const labels=Array.from(f.w.document.querySelectorAll('#records-sheet button'),b=>b.textContent);
    assert.ok(labels.some(label=>label.includes('Купить хлеб') && label.includes('Покупки')));
    assert.ok(labels.some(label=>label.includes('Заметка про корм')));
    assert.equal(labels.some(label=>label.includes('Купить корм')),false);
  }finally{f.dom.window.close();}
});

test('shared list markup exposes a stable link button and scroll target',()=>{
  assert.match(html,/id="sh-item-'\+it\.id\+'/);
  assert.match(html,/NPRecords\.open\(\\'shared_item\\',/);
  assert.match(html,/aria-label="Связанные записи"/);
});
