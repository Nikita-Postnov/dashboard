const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const platform=fs.readFileSync('android_platform.js','utf8');
const start=platform.indexOf('  // Native vault biometrics.');
const end=platform.indexOf('  window.Telegram={WebApp:W};',start);
assert.ok(start>=0&&end>start);
const token=JSON.stringify({v:1,k:Buffer.alloc(32,42).toString('base64')});
function mock({ua='NPCoreAndroidBio/1',available=true,approve=true}={}){
 const calls=[];let record='',response;
 const c={navigator:{userAgent:ua},W:{},noop(){},prompt(message,payload){
  assert.equal(message,'NPCore:bio:v1');const cmd=JSON.parse(payload);calls.push(cmd.action);
  if(cmd.action==='status')return JSON.stringify({available,saved:!!record});
  if(cmd.action==='store'&&available&&approve){record=cmd.token;return 'ok';}
  if(cmd.action==='erase'){record='';return 'ok';}
  if(cmd.action==='authenticate'&&available&&approve)return response??record;
  return '';
 }};
 vm.runInNewContext(platform.slice(start,end),c);
 return {bio:c.W.BiometricManager,calls,setApprove:v=>approve=v,setAvailable:v=>available=v,setResponse:v=>response=v};
}
function result(fn,...args){let value;fn(...args,(...v)=>value=v);return value;}
test('older APK has no native biometric capability',()=>assert.equal(mock({ua:'NPCoreAndroidCompact/1'}).bio,undefined));
test('readiness never returns a secret or pretends a key is enrolled',()=>{
 const {bio,calls}=mock();bio.init();assert.equal(bio.isBiometricAvailable,true);assert.equal(bio.isAccessGranted,false);
 assert.deepEqual(result(bio.requestAccess,{}),[true]);assert.deepEqual(result(bio.authenticate,{}),[false,'']);assert.ok(!calls.includes('authenticate'));
});
test('native store, authenticate, cancellation and erase',()=>{
 const {bio,setApprove}=mock();bio.init();assert.deepEqual(result(bio.updateBiometricToken,token),[true]);assert.equal(bio.isBiometricTokenSaved,true);
 assert.deepEqual(result(bio.authenticate,{}),[true,token]);setApprove(false);assert.deepEqual(result(bio.authenticate,{}),[false,'']);
 assert.equal(bio.isBiometricTokenSaved,true);assert.deepEqual(result(bio.updateBiometricToken,''),[true]);assert.equal(bio.isAccessGranted,false);
});
test('denied enrollment and unavailable hardware fail closed',()=>{
 const {bio,setAvailable}=mock({approve:false});bio.init();assert.deepEqual(result(bio.updateBiometricToken,token),[false]);assert.equal(bio.isBiometricTokenSaved,false);
 setAvailable(false);assert.deepEqual(result(bio.requestAccess,{}),[false]);assert.deepEqual(result(bio.authenticate,{}),[false,'']);
});
test('malformed native response does not unlock the vault',()=>{
 const {bio,setResponse}=mock();bio.init();result(bio.updateBiometricToken,token);setResponse('{"v":1,"k":"x"}');assert.deepEqual(result(bio.authenticate,{}),[false,'']);
});
