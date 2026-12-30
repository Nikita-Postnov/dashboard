'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'miniapp_productivity.js'), 'utf8');

class Element {
  constructor(tag = 'div', text = '') {
    this.tagName = tag.toUpperCase();
    this.className = '';
    this.id = '';
    this.value = '';
    this.textContent = text || '';
    this.style = {};
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.parentElement = null;
    this.listeners = {};
    this.disabled = false;
    this.hidden = false;
  }
  appendChild(node) {
    node.parentElement = this;
    this.children.push(node);
    if (this.tagName === 'SELECT' && node.tagName === 'OPTION' &&
        this.children.length === 1) this.value = node.value;
    return node;
  }
  append(...nodes) {for (const node of nodes) this.appendChild(node);}
  prepend(node) {node.parentElement=this; this.children.unshift(node);}
  setAttribute(key, value) {this.attributes[key]=String(value);}
  addEventListener(kind, fn) {(this.listeners[kind] ||= []).push(fn);}
  async click() {for (const fn of this.listeners.click || []) await fn({target:this});}
  change() {for (const fn of this.listeners.change || []) fn({target:this});}
  remove() {
    if (this.parentElement) {
      const p=this.parentElement;
      p.children=p.children.filter(node=>node!==this);
      this.parentElement=null;
    }
  }
  replaceChildren(...nodes) {
    for (const old of this.children) old.parentElement=null;
    this.children=[];
    this.append(...nodes);
  }
  matches(selector) {
    return selector.split(',').some(part=>{
      part=part.trim();
      if (part[0]==='#') return this.id===part.slice(1);
      if (part[0]==='.') return part.slice(1).split('.').every(name=>
        this.className.split(/\s+/).includes(name));
      if (part==='[data-np-assignment-toggle]')
        return Object.prototype.hasOwnProperty.call(this.dataset,'npAssignmentToggle');
      return this.tagName.toLowerCase()===part;
    });
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const nested=child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  closest(selector) {
    for (let e=this;e;e=e.parentElement) if (e.matches(selector)) return e;
    return null;
  }
  insertAdjacentElement(position, el) {
    assert.equal(position,'afterend');
    const p=this.parentElement, idx=p.children.indexOf(this);
    el.parentElement=p;
    p.children.splice(idx+1,0,el);
  }
}

function setup(options={}) {
  const box=new Element('section');
  box.id='shared-list';
  const head=new Element('div');head.className='sh-head';
  const people=new Element('div');people.className='sh-people';
  const entry=new Element('div');entry.className='sh-task-entry';
  const itemCard=new Element('div');itemCard.id='sh-item-19';
  entry.appendChild(itemCard);
  box.append(head,people,entry);

  const legacy=new Element('details');legacy.id='np-productivity';
  const body=new Element('body');body.dataset.npView=options.tab || 'shared';
  const listeners={};
  const document={
    body,
    head:new Element('head'),
    readyState:'loading',
    createElement:tag=>new Element(tag),
    getElementById:id=>(id==='shared-list'?box:
      id==='np-productivity' && !removedLegacy?legacy:null),
    addEventListener:(kind,fn)=>{listeners[kind]=fn;},
  };
  let removedLegacy=false;
  legacy.remove=()=>{removedLegacy=true;};
  let callbacks=[];
  class MutationObserver {
    constructor(fn){callbacks.push(fn);}
    observe(){}
  }
  const assigned={uid:options.assignee||null,due:options.due||null};
  const requests=[];
  let allowRequests=true;
  const fetch=async(url,init={})=>{
    const method=init.method||'GET';
    requests.push({url,method,body:init.body?JSON.parse(init.body):null});
    if (!allowRequests) return {ok:false,json:async()=>({ok:false,error:'Сеть недоступна'})};
    if (url==='/api/productivity/assignments?list_id=81' && method==='GET')
      return {ok:true,json:async()=>({
        ok:true,id:81,
        members:[{uid:100,name:'Мария',me:false},{uid:200,name:'Никита',me:true}],
        items:[{id:19,text:'Купить молоко',done:false,assigned_uid:assigned.uid,due_on:assigned.due}]
      })};
    if (url==='/api/productivity/assignments/claim' && method==='POST') {
      assert.deepEqual(JSON.parse(init.body),{list_id:81,item_id:19});
      if(assigned.uid && assigned.uid!==200)return {ok:false,json:async()=>({ok:false,error:'Уже назначен'})};
      assigned.uid=200;
      return {ok:true,json:async()=>({ok:true})};
    }
    if (url==='/api/productivity/assignments' && method==='PUT') {
      assert.equal(init.headers['Content-Type'],'application/json');
      assigned.uid=init.body?JSON.parse(init.body).assigned_uid:null;
      assigned.due=init.body?JSON.parse(init.body).due_on:null;
      return {ok:true,json:async()=>({ok:true})};
    }
    throw Error('unexpected fetch: '+method+' '+url);
  };
  let filterUpdates=0;
  const window={
    shApplyFilters:()=>{filterUpdates++;},
    Telegram:{WebApp:{initDataUnsafe:{user:{id:200}}}},
    _shCurrentDetail:{id:81,rev:7},
    setInterval:()=>0,
    addEventListener:()=>{},
  };
  const ctx={document,window,MutationObserver,fetch,console,Promise,
    Intl,Date,Uint8Array,Error};
  vm.runInNewContext(source,ctx,{filename:'miniapp_productivity.js'});
  listeners.DOMContentLoaded();
  async function flush() {
    for (let i=0;i<12;i++) await Promise.resolve();
  }
  return {box,document,window,requests,assigned,flush,filterUpdates:()=>filterUpdates,legacyRemoved:()=>removedLegacy,
    getBar:()=>entry.querySelector('.np-sh-assignment'),
    setOnline:value=>{allowRequests=value;},
    mutate:()=>callbacks.forEach(cb=>cb()),
    setTab:tab=>{body.dataset.npView=tab;window.NPProductivity.onTab(tab);}
  };
}

test('Today planning accordion is absent, assignments appear only in selected shared list',async()=>{
  assert.equal(source.includes("root.appendChild($('summary','🗓 Планирование и цели'))"),false);
  const ui=setup();
  assert.equal(ui.legacyRemoved(),true);
  await ui.flush();
  const bar=ui.getBar();
  assert.ok(bar,'assignment control should be on the shared list item');
  assert.match(bar.querySelector('.np-sh-assignment-summary').textContent,/не назначен/);
  assert.equal(ui.requests.length,1,'single shared list GET');
  assert.ok(ui.filterUpdates()>0,'assignment hydration refreshes current filters');

  ui.mutate();
  await ui.flush();
  assert.equal(ui.requests.length,1,'mutation from our own controls must not refetch');
  ui.window._shCurrentDetail={id:81,rev:8};
  ui.window.NPProductivity.onSharedRendered();
  await ui.flush();
  assert.equal(ui.requests.length,2,'revision must refresh even if mounted DOM did not change');
  ui.setTab('today');
  await ui.flush();
  assert.equal(ui.requests.length,2,'Today does not load assignments');
});

test('select responsible and optional deadline for exactly the selected list item',async()=>{
  const ui=setup();
  await ui.flush();
  const bar=ui.getBar();
  const open=bar.querySelector('[data-np-assignment-toggle]');
  await open.click();
  const editor=bar.querySelector('.np-sh-assignment-editor');
  assert.ok(editor);
  const who=editor.querySelector('select');
  assert.equal(who.children.length,3);
  who.value='100';who.change();
  const date=editor.querySelector('input');
  date.value='2026-12-10';date.change();
  const save=editor.querySelector('.np-sh-assignment-button.primary');
  await save.click();
  await ui.flush();
  const put=ui.requests.filter(r=>r.method==='PUT');
  assert.equal(put.length,1);
  assert.equal(put[0].body.list_id,81);
  assert.equal(put[0].body.item_id,19);
  assert.equal(put[0].body.assigned_uid,100);
  assert.equal(put[0].body.due_on,'2026-12-10');
  assert.match(bar.querySelector('.np-sh-assignment-summary').textContent,/Мария/);
  assert.match(bar.querySelector('.np-sh-assignment-summary').textContent,/10\.12\.2026/);
});

test('clearing assignee removes deadline and does not delete list entry',async()=>{
  const ui=setup({assignee:100,due:'2026-12-10'});
  await ui.flush();
  const bar=ui.getBar();
  await bar.querySelector('[data-np-assignment-toggle]').click();
  const editor=bar.querySelector('.np-sh-assignment-editor');
  const who=editor.querySelector('select');
  const date=editor.querySelector('input');
  assert.equal(who.value,'100');
  who.value='';who.change();
  assert.equal(date.disabled,true);
  assert.equal(date.value,'');
  await editor.querySelector('.np-sh-assignment-button.primary').click();
  await ui.flush();
  const put=ui.requests.find(r=>r.method==='PUT');
  assert.equal(put.body.assigned_uid,null);
  assert.equal(put.body.due_on,null);
  assert.equal(ui.box.querySelector('#sh-item-19')!==null,true);
  assert.match(bar.querySelector('.np-sh-assignment-summary').textContent,/не назначен/);
});

test('failed request shows retry banner without repeated network requests',async()=>{
  const ui=setup();
  await ui.flush();
  ui.setOnline(false);
  ui.window.NPProductivity.refreshSharedAssignments();
  await ui.flush();
  const banner=ui.box.querySelector('#np-sh-assignment-error');
  assert.ok(banner);
  const count=ui.requests.length;
  ui.mutate();
  await ui.flush();
  assert.equal(ui.requests.length,count);
  ui.setOnline(true);
  await banner.querySelector('button').click();
  await ui.flush();
  assert.equal(ui.box.querySelector('#np-sh-assignment-error'),null);
  assert.ok(ui.getBar());
});


test('claim takes the free item once and hides after server acknowledgement',async()=>{
  const ui=setup();
  await ui.flush();
  const claim=ui.getBar().querySelector('.np-sh-assignment-claim');
  assert.equal(claim.hidden,false);
  await claim.click();await ui.flush();
  assert.equal(ui.assigned.uid,200);
  assert.equal(claim.hidden,true);
  assert.match(ui.getBar().querySelector('.np-sh-assignment-summary').textContent,/Никита/);
  await claim.click();
  assert.equal(ui.requests.filter(r=>r.method==='POST').length,1);
});
test('already reserved or stale context never sends claim',async()=>{
  const ui=setup({assignee:100});
  await ui.flush();
  const claim=ui.getBar().querySelector('.np-sh-assignment-claim');
  assert.equal(claim.hidden,true);
  await claim.click();
  assert.equal(ui.requests.filter(r=>r.method==='POST').length,0);
  ui.setTab('today');
  await claim.click();
  assert.equal(ui.requests.filter(r=>r.method==='POST').length,0);
});
