const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const code=fs.readFileSync('android_native_quick.js','utf8');
function setup({owner=true,native=true}={}){
  const dom=new JSDOM('<body><div id="qc-overlay" class="modal-overlay"><textarea id="qc-text"></textarea></div><div id="modal-overlay" class="modal-overlay"><textarea id="rem-text"></textarea></div></body>',{url:'https://test.invalid/android/app',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,calls=[];
  if(owner)w.NPCoreAndroidUid=42;
  Object.defineProperty(w.navigator,'userAgent',{value:native?'NPCoreAndroidQuick/1':''});
  w.showTab=tab=>{calls.push(['tab',tab]);w.document.body.dataset.npView=tab;};
  w._qcDrafts={todo:{files:[],text:'existing'}};
  w.qcOpen=mode=>{calls.push(['form',mode]);w._qcMode=mode;w.document.getElementById('qc-text').value=w._qcDrafts[mode]?.text||'';w.document.getElementById('qc-overlay').classList.add('show');};
  w._qcQueueFiles=files=>{calls.push(['files',...files]);return true;};
  w._qcCaptureDraft=()=>calls.push(['capture']);
  w.openCreateModal=()=>{calls.push(['form','reminder']);w.document.getElementById('modal-overlay').classList.add('show');};
  w._remNewChooseFiles=input=>calls.push(['rem-files',...input.files]);
  w.expEdit=id=>calls.push(['expense',id]);
  w.fetch=()=>{throw Error('must not save automatically');};
  w.eval(code);
  return {dom,w,calls,q:w.NPCoreNativeQuick};
}
test('native quick bridge is restricted to owner-capable Android',()=>{
  for(const options of [{owner:false},{native:false}]){
    const {dom,q}=setup(options);try{assert.equal(q,undefined);}finally{dom.window.close();}
  }
});
test('all shortcuts reuse existing forms and never auto-save',()=>{
  for(const [mode,tab] of [['today','today'],['todo','todos'],['note','notes'],['reminder','reminders'],['expense','expenses']]){
    const {dom,q,calls}=setup();
    try{
      assert.equal(q.begin({mode,text:'',files:[]}),true);
      assert.equal(q.finish(),true);
      assert.deepEqual(calls[0],['tab',tab]);
      if(mode==='expense')assert.deepEqual(calls[1],['expense',null]);
      else if(mode!=='today')assert.deepEqual(calls[1],['form',mode]);
      assert.equal(q.finish(),false);
    }finally{dom.window.close();}
  }
});
test('share text and files append to an existing task draft',()=>{
  const {dom,w,q,calls}=setup();
  try{
    assert.equal(q.begin({mode:'todo',text:'<img onerror=alert(1)>',files:[{name:'a.txt',mime:'text/plain',size:3}]}),true);
    assert.equal(q.chunk(0,0,'YWJj'),true);
    assert.equal(q.finish(),true);
    assert.equal(w.document.getElementById('qc-text').value,'existing\n<img onerror=alert(1)>');
    assert.equal(w.document.querySelector('img'),null);
    const file=calls.find(x=>x[0]==='files')[1];
    assert.equal(file.name,'a.txt');assert.equal(file.size,3);
  }finally{dom.window.close();}
});
test('invalid file metadata, oversize and incomplete transfer fail closed',()=>{
  const {dom,q,calls}=setup();
  try{
    assert.equal(q.begin({mode:'note',text:'',files:[{name:'../x',mime:'text/plain',size:3}]}),false);
    assert.equal(q.begin({mode:'note',text:'',files:[{name:'x',mime:'text/plain',size:8*1024*1024+1}]}),false);
    assert.equal(q.begin({mode:'note',text:'',files:[{name:'x',mime:'text/plain',size:3}]}),true);
    assert.equal(q.chunk(0,1,'YQ=='),false);
    assert.equal(q.chunk(0,0,'YQ=='),true);
    assert.equal(q.finish(),false);
    assert.deepEqual(calls,[]);
  }finally{dom.window.close();}
});
test('visible form cannot be overwritten and hidden app clears staged payload',()=>{
  const {dom,w,q,calls}=setup();
  try{
    w.document.getElementById('qc-overlay').classList.add('show');
    assert.equal(q.begin({mode:'note',text:'share',files:[]}),false);
    w.document.getElementById('qc-overlay').classList.remove('show');
    assert.equal(q.begin({mode:'note',text:'share',files:[]}),true);
    Object.defineProperty(w.document,'hidden',{value:true});
    w.document.dispatchEvent(new w.Event('visibilitychange'));
    assert.equal(q.finish(),false);
    assert.deepEqual(calls,[]);
  }finally{dom.window.close();}
});

test('native chat shortcut opens current account only, with no writes',()=>{
  const {dom,w,q,calls}=setup();
  try{
    const b=w.document.createElement('button');b.id='np-android-telegram-entry';b.dataset.npAndroidOwner='42';
    b.onclick=()=>calls.push(['chats']);w.document.body.append(b);
    assert.equal(q.begin({mode:'chats',text:'',files:[]}),true);
    assert.equal(q.finish(),true);
    assert.deepEqual(calls,[['chats']]);
    assert.equal(q.begin({mode:'chats',text:'',files:[]}),true);
    w.NPCoreAndroidUid=99;
    assert.equal(q.finish(),false);
    assert.deepEqual(calls,[['chats']]);
  }finally{dom.window.close();}
});

test('widget list destinations open existing tabs without creating or changing records',()=>{
  for(const [mode,tab] of [['tasks_list','todos'],['reminders_list','reminders'],['notes_list','notes']]){
    const {dom,w,q,calls}=setup();
    try{
      assert.equal(q.begin({mode,text:'unexpected',files:[]}),false);
      assert.equal(q.begin({mode,text:'',files:[]}),true);
      assert.equal(q.finish(),true);
      assert.deepEqual(calls,[['tab',tab]]);
      assert.equal(q.begin({mode,text:'',files:[]}),true);
      w.NPCoreAndroidUid=99;
      assert.equal(q.finish(),false);
      assert.deepEqual(calls,[['tab',tab]]);
    }finally{dom.window.close();}
  }
});
