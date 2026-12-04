#!/usr/bin/env node
// Read-only source regression. No network, credentials, live data or APK installation.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(process.argv[2] || '.');
const read = name => fs.readFileSync(path.join(root,name),'utf8');
const results = [];
function check(group,name,fn) {
  try { if (!fn()) throw Error('Assertion failed'); results.push({group,name,status:'PASS'}); }
  catch(e) { results.push({group,name,status:'FAIL',detail:String(e.message)}); }
}
const html=read('miniapp.html');
const adapter=read('android_platform.js');
const java=read('android-app/src/ru/npcore/app/MainActivity.java');
const manifest=read('android-app/AndroidManifest.xml');
const tabs=[...html.matchAll(/<button class="tab(?: active)?" data-tab="([^"]+)" onclick="([^"]+)"/g)].map(m=>m[1]);
const nav=html.slice(html.indexOf('function showTab(tab, focusId)'),html.indexOf('var _translatorState ='));
for(const tab of tabs) check('structure',tab,()=>tab==='game'?/function openGame\(/.test(html):new RegExp('id=["\\x27]'+tab+'-list["\\x27]').test(html)&&nav.includes("'"+tab+"'"));
for(const [i,m] of [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].entries()) {
  if(/\bsrc=["']|\btype=["'](?:application\/json|module)/.test(m[1])) continue;
  check('syntax','inline '+(i+1),()=>{new vm.Script(m[2]);return true;});
}
for(const file of ['miniapp_workspace.js','miniapp_records.js','miniapp_shared_images.js','miniapp_today_shared_widget.js','miniapp_calculator.js','miniapp_voice_silence.js','miniapp_performance.js','miniapp_record_edit.js','miniapp_resilience.js','miniapp_overview.js','miniapp_productivity.js','miniapp_next.js','miniapp_spell.js','miniapp_finance.js','miniapp_aiops_status.js']) check('syntax',file,()=>{new vm.Script(read(file));return true;});
let elements={}, calls=[];
const el=id=>elements[id]||(elements[id]={id,style:{},dataset:{},remove(){},firstElementChild:{},classList:{toggle(){}}});
const required=new Set([...tabs.filter(x=>x!=='game').map(t=>t+'-list'),'recall-list','notes-filter','fab','map-info']);
const document={getElementById:id=>required.has(id)?el(id):null,querySelectorAll:()=>[],body:el('body')};
const names=[...new Set([...nav.matchAll(/\b(load\w+|gptInit|_androidConnectClear|_clearCardFocus|_npSaveView|_mapLiveStop|_tmTick|_scrollToCard)\(/g)].map(x=>x[1]).filter(x=>x!=='loadMemes'))];
const window={dispatchEvent(){},loadMemes(){calls.push('loadMemes');},NPCalculator:{init(){calls.push('calculator');}}};
const showTab=new Function('window','document','Event','_navWatch','toast',...names,'var currentTab;'+nav+';return showTab;')(window,document,function(){},null,()=>{},...names.map(n=>()=>calls.push(n)));
for(const tab of tabs.filter(x=>x!=='game'))check('navigation-mock',tab,()=>{
  calls=[];showTab(tab);
  return el(tab+'-list').style.display===''&&tabs.filter(x=>x!==tab&&x!=='game').every(x=>el(x+'-list').style.display==='none')&&calls.some(x=>x.startsWith('load')||x==='gptInit'||x==='calculator');
});
check('navigation-mock','vault denied before rendering',()=>{
  showTab('today');calls=[];
  window.NPCoreAndroidTab=tab=>tab!=='vault';
  try{showTab('vault');return el('vault-list').style.display==='none'&&el('today-list').style.display===''&&!calls.includes('loadVault');}
  finally{delete window.NPCoreAndroidTab;}
});
const parser=html.slice(html.indexOf('window._remSmartParse = function'),html.indexOf('window._remSmartPreview = function'));
const parse=new Function('window','_cpad2','_remMoscowNow','_remQuickDate',parser+';return window._remSmartParse;')({},n=>String(n).padStart(2,'0'),()=>({date:'2026-12-04',time:'14:00'}),n=>new Date(Date.UTC(2026,11,4+n)).toISOString().slice(0,10));
for(const [input,expect] of [
  ['Позвонить клиенту',x=>x===null],
  ['Напомни завтра в 15:00 позвонить клиенту',x=>x?.datetime==='2026-12-05T15:00'&&x.text==='позвонить клиенту'],
  ['Напомни сегодня в 12:00 позвонить',x=>!!x?.error],
  ['Напомни завтра в 25:00 позвонить',x=>!!x?.error],
  ['Напомни послезавтра в 8 вечера позвонить',x=>x?.datetime==='2026-12-06T20:00'],
  ['Напомни через неделю в 09:30 проверить',x=>x?.datetime==='2026-12-11T09:30'],
  ['Напомни завтра в 15:00',x=>!!x?.error],
  ['Напомни в 09:00 проверить',x=>x?.datetime==='2026-12-05T09:00']
])check('reminder-parser',input,()=>expect(parse(input,null,'09:00')));
let opened=[],created=0;
function fakeElement(tag) {
  return {tag,children:[],style:{},handlers:{},textContent:'',
    setAttribute(){},
    appendChild(n){this.children.push(n);return n;},
    append(...nodes){this.children.push(...nodes);},
    addEventListener(name,fn){this.handlers[name]=fn;},
    click(){if(tag==='a')created++;this.handlers.click?.();},
    showModal(){this.open=true;},
    remove(){this.removed=true;this.open=false;}
  };
}
const popupBody=fakeElement('body');
const lastPopup=()=>popupBody.children.filter(x=>x.tag==='dialog').at(-1);
const choosePopup=index=>lastPopup().children[2].children[index].click();
const win={NPCoreAndroidUid:12345,matchMedia:()=>({matches:true,addEventListener(){}}),open:(...args)=>opened.push(args),addEventListener(){},removeEventListener(){}};
let fullState=false,allowFullscreen=true,fileCommands=[],fileBytes=new Uint8Array(0),blobSize=0,rejectChunk=false;
let captureCommands=[],allowCapture=true,compactClass=false;
const sandbox={window:win,innerHeight:800,addEventListener(){},location:{href:'https://example.test/android/app',origin:'https://example.test'},document:{body:popupBody,documentElement:{classList:{add(name){compactClass=name==='npcore-android-compact';}}},createElement:fakeElement,addEventListener(){},removeEventListener(){}},navigator:{vibrate(){},userAgent:'Test NPCoreAndroidQR/1 NPCoreAndroidFiles/1 NPCoreAndroidCompact/1'},alert(){},confirm:()=>false,URL,
  btoa:value=>Buffer.from(value,'binary').toString('base64'),
  fetch:async()=>({ok:true,blob:async()=>({size:blobSize,arrayBuffer:async()=>fileBytes.slice().buffer})}),
  prompt:(message,value)=>{
    if(message==='NPCore:capture:v1'){captureCommands.push(value);return allowCapture?'ok':null;}
    if(message==='NPCore:fullscreen:v1'){
      if(!allowFullscreen)return null;
      fullState=value==='on';return 'ok';
    }
    const p=JSON.parse(value);fileCommands.push(p);
    if(p.action==='begin')return 'test-transfer';
    if(p.action==='chunk'&&rejectChunk)return '';
    return 'ok';
  }
};
vm.runInNewContext(adapter,sandbox);
const W=win.Telegram.WebApp;
const t=(n,f)=>check('adapter-mock',n,f);
t('identity',()=>W.initData===''&&W.initDataUnsafe.user.id===12345);
t('back hidden',()=>!win.NPCoreAndroidBack());
t('back visible',()=>{W.BackButton.show();return win.NPCoreAndroidBack();});
t('unsubscribe',()=>{let n=0;const cb=()=>n++;W.onEvent('backButtonClicked',cb);W.offEvent('backButtonClicked',cb);win.NPCoreAndroidBack();return n===0;});
t('back independent of main',()=>{let b=0,m=0;W.BackButton.onClick(()=>b++);W.MainButton.onClick(()=>m++);win.NPCoreAndroidBack();return b===1&&m===0;});
t('disable',()=>{W.MainButton.disable();return !W.MainButton.isActive;});
t('progress',()=>{W.MainButton.showProgress();return W.MainButton.isProgressVisible;});
t('future version',()=>!W.isVersionAtLeast('99.0'));
t('fullscreen method',()=>typeof W.requestFullscreen==='function'&&typeof W.exitFullscreen==='function');
t('fullscreen transitions',()=>{
  let states=[];const fn=e=>states.push(e.isFullscreen);
  W.onEvent('fullscreenChanged',fn);W.requestFullscreen();
  const on=fullState&&W.isFullscreen;W.exitFullscreen();
  W.offEvent('fullscreenChanged',fn);return on&&!fullState&&!W.isFullscreen&&states.join(',')==='true,false';
});
t('fullscreen failure preserves state',()=>{
  allowFullscreen=false;let failed=0;const fn=()=>failed++;W.onEvent('fullscreenFailed',fn);W.requestFullscreen();W.offEvent('fullscreenFailed',fn);allowFullscreen=true;return failed===1&&!W.isFullscreen;
});
t('QR',()=>typeof W.showScanQrPopup==='function'&&typeof W.closeScanQrPopup==='function');
t('QR old APK gallery fallback',()=>{
  const old={...win};delete old.Telegram;delete old.NPCoreAndroidTab;
  vm.runInNewContext(adapter,{...sandbox,window:old,navigator:{userAgent:'Old APK'}});
  return typeof old.Telegram.WebApp.showScanQrPopup==='undefined'&&typeof old.Telegram.WebApp.requestFullscreen==='undefined'&&typeof old.NPCoreAndroidTab==='undefined';
});
t('biometrics',()=>!!W.BiometricManager);
t('compact Android class',()=>compactClass);
t('capture normal tabs',()=>win.NPCoreAndroidTab('today')&&win.NPCoreAndroidTab('checks')&&captureCommands.join(',')==='regular');
t('capture denied vault blocks navigation',()=>{allowCapture=false;const blocked=!win.NPCoreAndroidTab('vault');allowCapture=true;return blocked&&captureCommands.at(-1)==='vault';});
t('capture vault handshake and regular return',()=>win.NPCoreAndroidTab('vault')&&win.NPCoreAndroidTab('checks')&&captureCommands.slice(-2).join(',')==='vault,regular');
t('popup cancel',()=>{let r;W.showPopup({buttons:[{id:'a'},{id:'b'},{id:'c',type:'cancel'}]},v=>r=v);if(!lastPopup())return r==='c';lastPopup().handlers.cancel({preventDefault(){}});return r==='c';});
t('third popup option accessible',()=>{let r;W.showPopup({buttons:[{id:'a'},{id:'b'},{id:'c'}]},v=>r=v);if(!lastPopup()||!lastPopup().open)return false;choosePopup(2);return r==='c'&&lastPopup().removed;});
t('HTTPS link dispatch',()=>{W.openLink('https://example.org');return opened.length===1&&opened[0][0]==='https://example.org/';});
t('javascript rejected',()=>{W.openLink('javascript:alert(1)');return opened.length===1;});
t('same-origin download dispatch',()=>{let ok=false;W.downloadFile({url:'/file'},v=>ok=v);return ok&&created===1;});
t('cross-origin download rejected',()=>{let ok=true;W.downloadFile({url:'https://evil.test/a'},v=>ok=v);return !ok&&created===1;});
// Blob export tests are asynchronous; run them after the QR cases.
// Popup regressions must test actual choices, not just a hard-coded confirm response.
t('popup first option',()=>{let r;W.showPopup({buttons:[{id:'a'},{id:'b'},{id:'c'}]},v=>r=v);if(!lastPopup()?.open)return false;choosePopup(0);return r==='a';});
t('popup second option',()=>{let r;W.showPopup({buttons:[{id:'a'},{id:'b'},{id:'c'}]},v=>r=v);if(!lastPopup()?.open)return false;choosePopup(1);return r==='b';});
t('back dismisses popup once',()=>{let r,n=0;W.showPopup({buttons:[{id:'a'},{id:'cancel',type:'cancel'}]},v=>{r=v;n++;});if(!lastPopup()?.open)return false;return win.NPCoreAndroidBack()&&r==='cancel'&&n===1&&lastPopup().removed;});
check('native-source','microphone permission and handling',()=>manifest.includes('android.permission.RECORD_AUDIO')&&java.includes('onPermissionRequest'));
check('native-source','location permission and handling',()=>/android.permission.ACCESS_(FINE|COARSE)_LOCATION/.test(manifest)&&java.includes('onGeolocationPermissionsShowPrompt'));
check('native-source','push notification capability',()=>manifest.includes('android.permission.POST_NOTIFICATIONS')&&/FirebaseMessaging|NotificationManager/.test(java));
check('native-source','cleartext disallowed',()=>manifest.includes('android:usesCleartextTraffic="false"'));
check('native-source','debug disabled',()=>java.includes('setWebContentsDebuggingEnabled(false)'));
check('native-source','no third-party cookies',()=>java.includes('setAcceptThirdPartyCookies(web, false)'));
check('native-source','IME inset ownership',()=>java.includes('WindowInsets.CONSUMED')&&java.includes('setFocusableInTouchMode(true)'));
check('native-source','camera permission and origin restriction',()=>manifest.includes('android.permission.CAMERA')&&java.includes('PermissionRequest.RESOURCE_VIDEO_CAPTURE')&&java.includes('hardwareOrigin(permissionOwner,request.getOrigin().toString())')&&java.includes('resources.length != 1'));
async function finish() {
  // Permission results can arrive after the dialog is dismissed.
  let resolveMedia,stopped=0,requestOptions;
  sandbox.navigator.mediaDevices={getUserMedia(options){requestOptions=options;return new Promise(resolve=>{resolveMedia=resolve;});}};
  W.showScanQrPopup({text:'Test'},()=>true);
  const dialog=lastPopup();
  const handled=win.NPCoreAndroidBack();
  resolveMedia({getTracks:()=>[{stop(){stopped++;}}]});
  await new Promise(resolve=>setImmediate(resolve));
  check('adapter-mock','QR back cancels late camera grant',()=>handled&&dialog.removed&&stopped===1&&requestOptions.audio===false);
  // A synthetic frame tests the actual decode callback and track cleanup,
  // not camera hardware or the jsQR algorithm itself.
  let decoded='',frames=0;
  sandbox.navigator.mediaDevices.getUserMedia=()=>Promise.resolve({getTracks:()=>[{stop(){stopped++;}}]});
  const oldCreate=sandbox.document.createElement;
  sandbox.document.createElement=tag=>{
    const node=oldCreate(tag);
    if(tag==='video')Object.assign(node,{readyState:2,videoWidth:640,videoHeight:480,play:()=>Promise.resolve()});
    if(tag==='canvas')node.getContext=()=>({drawImage(){frames++;},getImageData(){return {data:new Uint8Array(4)};}});
    return node;
  };
  win._loadJsQR=()=>Promise.resolve();
  win.jsQR=()=>({data:'NPCore synthetic QR'});
  W.showScanQrPopup({},value=>{decoded=value;return true;});
  await new Promise(resolve=>setImmediate(resolve));
  check('adapter-mock','QR frame callback closes camera',()=>decoded==='NPCore synthetic QR'&&frames===1&&stopped===2&&lastPopup().removed);
  sandbox.document.createElement=oldCreate;
  const download=url=>new Promise(resolve=>W.downloadFile({url,file_name:'test.bin'},resolve));
  fileBytes=Uint8Array.from({length:49153},(_,i)=>i%256);blobSize=fileBytes.length;
  fileCommands=[];
  const saved=await download('blob:https://example.test/a');
  const chunks=fileCommands.filter(p=>p.action==='chunk');
  check('adapter-mock','blob download',()=>saved&&fileCommands[0].size===49153&&chunks.length===2&&chunks[0].offset===0&&chunks[1].offset===49152&&Buffer.concat(chunks.map(p=>Buffer.from(p.data,'base64'))).equals(Buffer.from(fileBytes))&&fileCommands.at(-1).action==='finish');
  fileCommands=[];blobSize=8*1024*1024+1;
  const tooLarge=await download('blob:https://example.test/a');
  check('adapter-mock','blob size limit',()=>!tooLarge&&fileCommands.length===0);
  fileCommands=[];blobSize=fileBytes.length;
  const outside=await download('blob:https://outside.test/a');
  check('adapter-mock','foreign blob blocked',()=>!outside&&fileCommands.length===0);
  rejectChunk=true;fileCommands=[];
  const interrupted=await download('blob:https://example.test/a');rejectChunk=false;
  check('adapter-mock','blob transfer abort',()=>!interrupted&&fileCommands.at(-1).action==='abort'&&!fileCommands.some(p=>p.action==='finish'));
  fileBytes=new Uint8Array(0);blobSize=0;fileCommands=[];
  const empty=await download('blob:https://example.test/a');
  check('adapter-mock','empty blob export',()=>empty&&fileCommands.length===2&&fileCommands.at(-1).action==='finish');
  check('native-source','blob export restrictions',()=>java.includes('BLOB_LIMIT=8*1024*1024')&&java.includes('trustedWorkspace(view,url)')&&java.includes('Intent.ACTION_CREATE_DOCUMENT')&&java.includes('java.util.Arrays.fill(bytes,(byte)0)'));
  check('native-source','fullscreen restoration',()=>java.includes('controller.hide(android.view.WindowInsets.Type.systemBars())')&&java.includes('controller.show(android.view.WindowInsets.Type.systemBars())')&&java.includes('NPCoreAndroidFullscreenChanged(false)'));
  check('native-source','compact text and side insets',()=>java.includes('settings.setTextZoom(90)')&&java.includes('root.setPadding(dp(6),dp(8),dp(6),dp(8))')&&java.includes('left+dp(6)')&&java.includes('right+dp(6)'));
  check('native-source','vault capture lock is sticky',()=>java.includes('vaultCaptureLocked=true;')&&java.includes('if(!vaultCaptureLocked)getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE)')&&!/vaultCaptureLocked\s*=\s*false/.test(java));
  check('structure','compact workout preserves text and controls',()=>html.includes('html.npcore-android-compact #checks-list .todo-item > .text { min-width:0; flex:1 1 0 !important; min-height:0; }')&&html.includes('flex:0 0 30px')&&html.includes('padding-left:16px !important'));
  console.log(JSON.stringify({scope:'source and mocked DOM/adapter; no real Android runtime',results},null,2));
for(const group of [...new Set(results.map(r=>r.group))]) {
 const rows=results.filter(r=>r.group===group);
 console.error(group+': '+rows.filter(r=>r.status==='PASS').length+'/'+rows.length);
}
process.exitCode=results.some(r=>r.status==='FAIL')?1:0;
}
finish().catch(e=>{console.error(e);process.exitCode=2;});
