/* NPCore standalone platform compatibility. No credentials in JavaScript. */
(function () {
  'use strict';
  const uid = Number(window.NPCoreAndroidUid);
  if (!Number.isSafeInteger(uid) || uid <= 0) return;
  const handlers = new Map();
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const noop = function () {};
  const zero = () => ({top:0,bottom:0,left:0,right:0});
  function emit(name, value) {
    for (const fn of (handlers.get(name) || []).slice()) {
      try { fn(value); } catch (_) {}
    }
  }
  function button() {
    const b = {isVisible:false,isActive:true,isProgressVisible:false,text:''};
    b.show = () => { b.isVisible=true; return b; };
    b.hide = () => { b.isVisible=false; return b; };
    b.setText = t => { b.text=String(t); return b; };
    b.onClick = fn => { W.onEvent('backButtonClicked',fn); return b; };
    b.offClick = fn => { W.offEvent('backButtonClicked',fn); return b; };
    for (const k of ['enable','disable','showProgress','hideProgress','setParams']) b[k]=()=>b;
    return b;
  }
  function openLink(input) {
    try {
      const url = new URL(input, location.href);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
      window.open(url.href, '_blank', 'noopener');
    } catch (_) {}
  }
  const W = {
    initData:'', initDataUnsafe:{user:{id:uid}},
    platform:'android', version:'8.0', isExpanded:true, isFullscreen:false, isActive:true,
    colorScheme:mq.matches?'dark':'light', themeParams:{},
    viewportHeight:innerHeight, viewportStableHeight:innerHeight,
    safeAreaInset:zero(), contentSafeAreaInset:zero(),
    BackButton:button(), MainButton:button(), SecondaryButton:button(), SettingsButton:button(),
    isVersionAtLeast:()=>true, ready:noop, expand:noop,
    onEvent(name,fn) { if(typeof fn==='function') handlers.set(name,[...(handlers.get(name)||[]),fn]); },
    offEvent(name,fn) { handlers.set(name,(handlers.get(name)||[]).filter(f=>f!==fn)); },
    openLink, openTelegramLink:openLink,
    showAlert(m,cb) { alert(String(m)); if(cb) cb(); },
    showConfirm(m,cb) { const result=confirm(String(m)); if(cb) cb(result); },
    showPopup(p,cb) {
      p=p||{}; const bs=p.buttons||[{id:'ok',type:'ok'}];
      const message=(p.title?p.title+'\n\n':'')+(p.message||'');
      if(bs.length<=1){alert(message);if(cb)cb(bs[0]?.id||'ok');return;}
      const no=bs.find(b=>b.type==='cancel'||b.type==='close');
      const yes=bs.find(b=>b!==no);
      const result=confirm(message); if(cb)cb(result?yes?.id:no?.id);
    },
    HapticFeedback:{impactOccurred:()=>{try{navigator.vibrate(12)}catch(_){}},
      notificationOccurred:()=>{try{navigator.vibrate(20)}catch(_){}},
      selectionChanged:()=>{try{navigator.vibrate(8)}catch(_){}}},
    downloadFile(o,cb) {
      try {
        const u=new URL(o.url,location.href);
        if(u.origin!==location.origin || u.protocol!=='https:') throw Error();
        const a=document.createElement('a');a.href=u.href;a.download=o.file_name||'file';a.click();
        if(cb)cb(true);
      } catch(_) {if(cb)cb(false);}
    }
  };
  for(const name of ['setHeaderColor','setBackgroundColor','setBottomBarColor','enableClosingConfirmation',
    'disableClosingConfirmation','disableVerticalSwipes','enableVerticalSwipes','lockOrientation','unlockOrientation']) W[name]=noop;
  window.Telegram={WebApp:W};
  window.NPCoreAndroid=true;
  window.NPCoreAndroidBack=function(){
    if(W.BackButton.isVisible){emit('backButtonClicked');return true;}
    return false;
  };
  addEventListener('resize',()=>{W.viewportHeight=W.viewportStableHeight=innerHeight;emit('viewportChanged',{isStateStable:true});});
  mq.addEventListener('change',()=>{W.colorScheme=mq.matches?'dark':'light';emit('themeChanged');});
})();
