const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('miniapp.html','utf8');
const start = source.indexOf('async function _shLoadList(force) {');
const end = source.indexOf('async function _shInvitable(',start);
assert.ok(start >= 0 && end > start);

function setup() {
  const box = {querySelector(){return null;}};
  const requests = [], rendered = [], errors = [];
  const ctx = {
    _shOpen: 7, _shRev: 3, _shPicker: false,
    document:{getElementById(){return box;}},
    window:{NPWorkspace:{
      readJson(url){return new Promise(resolve=>requests.push({url,resolve}));},
      deferRender(){return ctx.defer;},
      snapshot(){}
    }},
    defer:false,
    _shRenderList(box,d){rendered.push(d);},
    _shInvitable:async()=>[],
    toast(s){errors.push(s);}
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(start,end),ctx);
  return {ctx,requests,rendered,errors};
}
const snapshot=(rev,items=[])=>({ok:true,id:7,rev,items,role:'owner'});

test('deferred automatic cleanup stays eligible for the next poll',async()=>{
  const {ctx,requests,rendered}=setup();
  ctx.defer=true;
  const first=ctx._shLoadList(false);
  assert.match(requests[0].url,/rev=3$/);
  requests[0].resolve(snapshot(4));
  await first;
  assert.equal(ctx._shRev,3);
  assert.equal(rendered.length,0);
  ctx.defer=false;
  const second=ctx._shLoadList(false);
  assert.match(requests[1].url,/rev=3$/);
  requests[1].resolve(snapshot(4));
  await second;
  assert.equal(ctx._shRev,4);
  assert.equal(rendered.length,1);
  assert.equal(rendered[0].items.length,0);
});

test('failed render cannot consume the deletion revision',async()=>{
  const {ctx,requests}=setup();
  ctx._shRenderList=()=>{throw Error('interrupted');};
  const pending=ctx._shLoadList(false);
  requests[0].resolve(snapshot(4));
  await pending;
  assert.equal(ctx._shRev,3);
});

test('slow older response cannot resurrect completed items',async()=>{
  const {ctx,requests,rendered}=setup();
  const old=ctx._shLoadList(false);
  const recent=ctx._shLoadList(true);
  requests[1].resolve(snapshot(5));
  await recent;
  requests[0].resolve(snapshot(4,[{id:1,done:true}]));
  await old;
  assert.equal(ctx._shRev,5);
  assert.equal(rendered.length,1);
  assert.equal(rendered[0].items.length,0);
});

test('changing lists during invite lookup prevents wrong list render',async()=>{
  const {ctx,requests,rendered}=setup();
  ctx._shPicker=true;
  let resolve, entered;
  const ready = new Promise(r=>entered=r);
  ctx._shInvitable=()=>new Promise(r=>{resolve=r;entered();});
  const first=ctx._shLoadList(false);
  requests[0].resolve(snapshot(4));
  await ready;
  ctx._shOpen=8;ctx._shRev=-1;
  resolve([]);
  await first;
  assert.equal(ctx._shRev,-1);
  assert.equal(rendered.length,0);
});
