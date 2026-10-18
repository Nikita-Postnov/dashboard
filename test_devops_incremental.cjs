'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');

const script=fs.readFileSync(__dirname+'/miniapp_devtools.js','utf8');
const fixture=(tag='first')=>({
  ok:true,now:1800000000,
  deploys:[],
  tests:[],
  repos:[{
    name:'dashboard',ok:true,branch:'master',dirty_count:0,ahead:0,behind:0,
    fetched:0,dirty:[],commits:[{hash:'abcdef1',subject:tag,ts:0}],
  }],
});

function setup(resolver){
  const dom=new JSDOM('<body><div id="dev-ops"></div></body>',{
    url:'https://miniapp.test/',runScripts:'outside-only',
  });
  const w=dom.window;
  w.escHtml=t=>String(t).replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  w.fetch=resolver;
  w.eval(script);
  return {dom,w,root:w.document.getElementById('dev-ops')};
}

test('unchanged status retains existing DOM, open repositories and focus',async()=>{
  let response=fixture();
  const {dom,w,root}=setup(async()=>({json:async()=>response}));
  try{
    await w.devLoadOps(true);
    const repo=root.querySelector('.dev-repo');
    assert.ok(repo,'repo is rendered');
    repo.open=true;
    const focused=root.querySelector('.dev-fetch');
    focused.focus();
    await w.devLoadOps(true);
    assert.strictEqual(root.querySelector('.dev-repo'),repo,
      'same status must not replace repository DOM');
    assert.strictEqual(w.document.activeElement,focused,
      'same status must not steal keyboard focus');
    assert.equal(repo.open,true);

    response=fixture('new commit');
    await w.devLoadOps(true);
    assert.notStrictEqual(root.querySelector('.dev-repo'),repo,
      'changed status is rendered');
    assert.equal(root.querySelector('.dev-repo').open,true,
      'expanded state survives changed status');
    assert.match(root.textContent,/new commit/);
  }finally{dom.window.close();}
});

test('slow earlier status request cannot overwrite newer response',async()=>{
  const pending=[];
  const {dom,w,root}=setup(()=>new Promise(resolve=>pending.push(resolve)));
  try{
    const first=w.devLoadOps(true);
    const second=w.devLoadOps(true);
    assert.equal(pending.length,2);
    pending[1]({json:async()=>fixture('new version')});
    await second;
    pending[0]({json:async()=>fixture('outdated version')});
    await first;
    assert.match(root.textContent,/new version/);
    assert.doesNotMatch(root.textContent,/outdated version/);
  }finally{dom.window.close();}
});
