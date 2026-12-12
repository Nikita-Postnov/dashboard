const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const js=fs.readFileSync('android_platform.js','utf8');
const start=js.indexOf('  if(/\\bNPCoreAndroidCompact');
const end=js.indexOf('  // Native vault biometrics.',start);
assert.ok(start>=0&&end>start);
function mock(v2=true){
 const calls=[];let allowed=true;
 const c={navigator:{userAgent:'NPCoreAndroidCompact/1'+(v2?' NPCoreAndroidCapture/2':'')},document:{documentElement:{classList:{add(){}}}},W:{BiometricManager:{isInited:true}},currentTab:'today',prompt(msg,val){assert.equal(msg,'NPCore:capture:v1');calls.push(val);return allowed?'ok':'';}};
 c.window=c;vm.runInNewContext(js.slice(start,end),c);return {c,calls,deny(){allowed=false;}};
}
test('ordinary tabs never reset',()=>{const {c,calls}=mock();c.NPCoreAndroidTab('today');c.NPCoreAndroidAfterTab('today');c.NPCoreAndroidTab('notes');c.NPCoreAndroidAfterTab('notes');assert.deepEqual(calls,['regular']);});
test('vault entry protects and refreshes biometrics',()=>{const {c,calls}=mock();assert.equal(c.NPCoreAndroidTab('vault'),true);assert.equal(c.W.BiometricManager.isInited,false);c.NPCoreAndroidAfterTab('vault');assert.deepEqual(calls,['vault']);});
test('vault exit requests a fresh workspace after tab commit',()=>{const {c,calls}=mock();c.NPCoreAndroidTab('vault');c.NPCoreAndroidTab('notes');assert.deepEqual(calls,['vault','regular']);c.NPCoreAndroidAfterTab('notes');assert.deepEqual(calls,['vault','regular','reset:notes']);});
test('page ready resends capture mode',()=>{const {c,calls}=mock();c.NPCoreAndroidTab('today');c.NPCoreAndroidCaptureReady();assert.deepEqual(calls,['regular','regular']);});
test('denied protection never permits vault entry',()=>{const {c,deny}=mock();deny();assert.equal(c.NPCoreAndroidTab('vault'),false);});
test('old APK never requests reset',()=>{const {c,calls}=mock(false);c.NPCoreAndroidTab('vault');c.NPCoreAndroidTab('notes');assert.equal(c.NPCoreAndroidAfterTab,undefined);assert.deepEqual(calls,['vault','regular']);});


test('native microphone preflight blocks until permission granted and explains busy hardware',async()=>{
 const begin=js.indexOf('  if(/\\bNPCoreAndroidMedia');
 const end=js.indexOf('  let activePopup',begin);
 assert.ok(begin>=0&&end>begin);
 const calls=[];let answer='permission';
 const c={window:{},navigator:{userAgent:'NPCoreAndroidMedia/1',mediaDevices:{getUserMedia:async v=>{calls.push(v);return 'stream';}}},prompt:(message,value)=>{assert.equal(message,'NPCore:media-permissions:v1');assert.equal(value,'audio');return answer;}};
 vm.runInNewContext(js.slice(begin,end),c);
 await assert.rejects(c.window.NPCoreAndroidAcquireAudio(),e=>e.name==='NPCorePermissionPending');
 assert.equal(calls.length,0);
 answer='ok';assert.equal(await c.window.NPCoreAndroidAcquireAudio(),'stream');assert.equal(calls.length,1);
 assert.match(c.window.NPCoreAndroidMediaError({name:'NotReadableError'}),/занят/);
 assert.match(c.window.NPCoreAndroidMediaError({name:'NotAllowedError'}),/отклонён/);
 const plain={window:{},navigator:{userAgent:'NPCoreAndroidFiles/1'}};
 vm.runInNewContext(js.slice(begin,end),plain);assert.equal(plain.window.NPCoreAndroidAcquireAudio,undefined);
});


test('owner native audio bridge bypasses WebView capture and provides completed M4A to existing handlers',async()=>{
 const begin=js.indexOf('  if(/\\bNPCoreAndroidMedia');
 const end=js.indexOf('  let activePopup',begin);
 const id='12345678-1234-1234-1234-123456789abc',calls=[];
 const c={window:{},navigator:{userAgent:'NPCoreAndroidMedia/1 NPCoreAndroidNativeRecord/1',mediaDevices:{getUserMedia(){throw Error('WebView must not be used');}}},document:{hidden:false},Blob,Uint8Array,WeakMap,setTimeout,clearTimeout,atob,prompt(name,value){
   calls.push([name,value]);
   if(name==='NPCore:media-permissions:v1')return 'ok';
   if(value==='begin:audio')return 'ok:'+id;
   if(value==='state:'+id)return 'ready:9';
   if(value==='read:'+id+':0')return btoa('synthetic');
   if(value==='cancel:'+id)return 'ok';
   throw Error('Unexpected '+value);
 }};
 vm.runInNewContext(js.slice(begin,end),c);
 const stream=await c.window.NPCoreAndroidAcquireAudio();
 assert.equal(c.window.NPCoreAndroidIsCapturedAudio(stream),true);
 assert.ok(calls.some(x=>x[1]==='cancel:'+id));
 const recorder=c.window.NPCoreAndroidCreateAudioRecorder(stream,{mimeType:'audio/webm'});
 assert.equal(recorder.mimeType,'audio/mp4');
 const result=await new Promise(resolve=>{
   let blob;recorder.ondataavailable=e=>blob=e.data;
   recorder.onstop=()=>resolve(blob);recorder.start();
 });
 assert.equal(await result.text(),'synthetic');assert.equal(result.type,'audio/mp4');
 assert.equal(recorder.state,'inactive');
 assert.equal(c.window.NPCoreAndroidIsCapturedAudio(stream),false);
});
test('native audio cancellation and invalid transfers never produce a recording',async()=>{
 const begin=js.indexOf('  if(/\\bNPCoreAndroidMedia'),end=js.indexOf('  let activePopup',begin);
 const id='12345678-1234-1234-1234-123456789abc';
 for(const state of ['cancelled','ready:8388609','ready:10','error:prepare']){
   const calls=[];
   const c={window:{},navigator:{userAgent:'NPCoreAndroidMedia/1 NPCoreAndroidNativeRecord/1',mediaDevices:{getUserMedia(){throw Error('WebView must not be used');}}},document:{hidden:false},Blob,Uint8Array,WeakMap,setTimeout,clearTimeout,atob,prompt(name,value){
     calls.push(value);
     if(name==='NPCore:media-permissions:v1')return 'ok';
     if(value==='begin:audio')return 'ok:'+id;
     if(value==='state:'+id)return state;
     if(value==='read:'+id+':0')return btoa('synthetic');
     if(value==='cancel:'+id)return 'ok';
   }};
   vm.runInNewContext(js.slice(begin,end),c);
   await assert.rejects(c.window.NPCoreAndroidAcquireAudio(),e=>['NPCoreCaptureCancelled','NPCoreNativeFailure'].includes(e.name));
   assert.ok(calls.includes('cancel:'+id));
 }
});
test('all four shared voice input handlers select the native recorder adapter',()=>{
 const html=fs.readFileSync('miniapp.html','utf8');
 assert.equal((html.match(/window\.NPCoreAndroidCreateAudioRecorder \? window\.NPCoreAndroidCreateAudioRecorder\(stream/g)||[]).length,4);
 assert.ok(html.includes('!(window.NPCoreAndroidIsCapturedAudio && window.NPCoreAndroidIsCapturedAudio(stream))'));
});
