const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const html=fs.readFileSync('miniapp.html','utf8');
const start=html.indexOf('let _androidConnectClear = function () {};');
const end=html.indexOf('function _systemFoldStart(',start);
assert.ok(start>=0&&end>start);
const source=html.slice(start,end);

test('Android enrollment shows only full-access code for owner and user',()=>{
  const context={window:{}};vm.createContext(context);vm.runInContext(source,context);
  for(const owner of [true,false]){
    const panel=context._androidConnectHtml(owner);
    assert.ok(panel.includes('data-android-full>Код для полного приложения'));
    assert.ok(!panel.includes('data-android-issue'));
    assert.ok(!panel.includes('>Получить код<'));
    assert.ok(panel.includes(owner?'/api/android/npcore.apk':'/api/android/user.apk'));
    assert.ok(panel.includes('data-android-copy hidden'));
    assert.ok(panel.includes('data-android-refresh'));
  }
  context.window.NPCoreAndroid=true;
  assert.ok(!context._androidConnectHtml(true).includes('data-android-full'));
});

test('full pairing and copying work; closing clears code',async()=>{
  const full={},copy={hidden:true},refresh={},status={},devices={};
  const calls=[],clipboard=[];
  let toggle;
  const host={isConnected:true,open:true,querySelector(sel){
    return {'[data-android-full]':full,'[data-android-copy]':copy,'[data-android-refresh]':refresh,
      '[data-android-status]':status,'[data-android-devices]':devices}[sel]||null;
  },addEventListener(name,fn){assert.equal(name,'toggle');toggle=fn;}};
  const code='A'.repeat(32);
  const c={window:{confirm:()=>true},document:{getElementById:()=>host},_monitorOwner:()=>true,
    navigator:{clipboard:{writeText:async value=>clipboard.push(value)}},clearTimeout(){},setTimeout(){return 1;},
    fetch:async(path,options)=>{calls.push({path,options});return {ok:true,json:async()=>({code})};}};
  vm.createContext(c);vm.runInContext(source,c);c._androidConnectBind();
  assert.equal(copy.hidden,true);
  await full.onclick();
  assert.equal(calls.length,1);
  assert.equal(calls[0].path,'/api/android/full/code');
  assert.equal(calls[0].options.method,'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body),{confirm_full_access:true});
  assert.equal(copy.hidden,false);
  await copy.onclick();assert.deepEqual(clipboard,[code]);
  host.open=false;toggle();assert.equal(copy.hidden,true);
  await copy.onclick();assert.equal(clipboard.length,1);
  assert.ok(!source.includes("req('code'"));
});
