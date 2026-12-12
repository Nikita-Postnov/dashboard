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
