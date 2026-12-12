const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync('miniapp_next.js','utf8');
const start=source.lastIndexOf(';(() => {');
assert.ok(start>=0);
const code=source.slice(start);
const challenge='a'.repeat(64);
const tick=()=>new Promise(r=>setTimeout(r,0));
function setup(initData,android=false){
  const dom=new JSDOM('<!doctype html><body></body>',{url:'https://test.invalid/miniapp',runScripts:'outside-only'});
  const w=dom.window,calls=[];
  let closed=0;
  if(android)w.NPCoreAndroidUid=42;
  w.Telegram={WebApp:{initData,close:()=>closed++}};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  w.fetch=async (url,options)=>{calls.push({url,options});return {ok:true,json:async()=>({ok:true})};};
  w.eval(code);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));
  return {dom,w,calls,closed:()=>closed};
}
test('direct link only prompts for explicit Telegram approval, never exchanges a secret',async()=>{
  const raw='start_param=npuser_'+challenge+'&hash=synthetic';
  const {dom,w,calls,closed}=setup(raw);
  try{
    const panel=w.document.getElementById('np-user-login');
    assert.ok(panel&&panel.open);
    assert.equal(panel.querySelector('strong').textContent,'AAAAAAAA');
    assert.equal(calls.length,0);
    panel.querySelector('button').click();
    for(let i=0;i<5;i++)await tick();
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,'/api/android/full/user-link/approve');
    assert.deepEqual(JSON.parse(calls[0].options.body),{confirm:true});
    assert.equal(calls[0].options.headers['X-Telegram-Init-Data'],raw);
    assert.equal(calls[0].options.credentials,'omit');
    assert.match(panel.textContent,/Вход подтверждён/);
    panel.querySelectorAll('button')[1].click();
    assert.equal(closed(),1);
  }finally{dom.window.close();}
});
test('normal launch and Android cookie workspace do not prompt',()=>{
  for(const [raw,android] of [['',false],['start_param=other',false],['start_param=npuser_'+challenge,true]]){
    const {dom,w,calls}=setup(raw,android);
    try{assert.equal(w.document.getElementById('np-user-login'),null);assert.equal(calls.length,0);}
    finally{dom.window.close();}
  }
});
