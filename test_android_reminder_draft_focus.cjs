'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');
const start=source.indexOf('  function activate(root) {');
const end=source.indexOf('  async function clearDraft(id)',start);
assert.ok(start!==-1 && end>start);

function fixture(edited){
  const dom=new JSDOM('<!doctype html><div id="modal-overlay"><textarea id="rem-text"></textarea></div>',{runScripts:'outside-only'});
  const w=dom.window,root=w.document.getElementById('modal-overlay'),field=w.document.getElementById('rem-text');
  const saved='Старый черновик', typed='Позвонить в пятницу и напомнить о встрече';
  field.value=typed;field.focus();
  root._workspaceTextEdited=edited;
  root._workspaceContext='old';
  root._workspaceField=null;
  w.eval(`
    const W={drafts:()=>({'modal-overlay:new':{fields:{'rem-text':${JSON.stringify(saved)}}}})};
    const $=id=>document.getElementById(id);
    const owned=()=>true;
    const visible=()=>true;
    const context=()=> 'modal-overlay:new';
    const fields=root=>({'rem-text':root.querySelector('textarea').value});
    const editContext=()=>false;
    const apply=(root,draft)=>{root.querySelector('textarea').value=draft.fields['rem-text'];};
    ${source.slice(start,end)}
    window.activateTest=activate;
  `);
  return {w,root,field,saved,typed,close:()=>dom.window.close()};
}

test('Android: набираемый текст не заменяется черновиком при повторной активации',()=>{
 const f=fixture(true);
 try {
   f.w.activateTest(f.root);
   assert.equal(f.field.value,f.typed);
   assert.equal(f.w.document.activeElement,f.field);
 } finally {f.close();}
});

test('при первом открытии формы сохранённый черновик по-прежнему восстанавливается',()=>{
 const f=fixture(false);
 try {
   f.w.activateTest(f.root);
   assert.equal(f.field.value,f.saved);
 } finally {f.close();}
});
