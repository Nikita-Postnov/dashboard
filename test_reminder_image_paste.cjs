const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('miniapp.html','utf8');
test('reminder clipboard stages image without text and ignores unrelated forms', () => {
  const start = html.indexOf('var _remNewFiles = [];');
  const end = html.indexOf('function _remNewSaveWithFiles(',start);
  assert.ok(start >= 0 && end > start);
  let paste, shown = true, disabled = false, rendered = 0;
  const target = {};
  const ctx = {editingRemId:null, toast:()=>{}, document:{
    getElementById(id) {
      if(id==='modal-overlay') return {classList:{contains:()=>shown},contains:x=>x===target};
      if(id==='modal-save') return {disabled};
      return null;
    },
    addEventListener(name,fn){if(name==='paste')paste=fn;}
  }};
  ctx.window=ctx;
  vm.createContext(ctx);
  vm.runInContext(html.slice(start,end),ctx);
  ctx._remNewRender=()=>rendered++;
  const file={type:'image/png',size:1024,name:'screen.png'};
  let prevented=0;
  const event={target,clipboardData:{items:[{kind:'file',type:'image/png',getAsFile:()=>file}]},preventDefault:()=>prevented++};
  paste(event);
  assert.equal(ctx._remNewFiles.length,1);
  assert.equal(prevented,1);
  paste({...event,target:{}});
  disabled=true; paste(event); disabled=false;
  shown=false; paste(event); shown=true;
  ctx.editingRemId=123; paste(event);
  assert.equal(ctx._remNewFiles.length,1);
  assert.equal(rendered,1);
  ctx._remNewClear();
  assert.equal(ctx._remNewFiles.length,0);
  assert.match(html,/const hasNewFiles = !editingRemId && _remNewFiles\.length > 0;/);
  assert.match(html,/!text && !hasNewFiles && !hasExistingFiles/);
  assert.match(html,/_remNewSaveWithFiles\(text, dt, 'first'\)/);
});
