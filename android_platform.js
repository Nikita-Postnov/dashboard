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
  let activePopup = null;
  function button(event) {
    const b = {isVisible:false,isActive:true,isProgressVisible:false,text:''};
    b.show = () => { b.isVisible=true; return b; };
    b.hide = () => { b.isVisible=false; return b; };
    b.setText = t => { b.text=String(t); return b; };
    b.onClick = fn => { W.onEvent(event,fn); return b; };
    b.offClick = fn => { W.offEvent(event,fn); return b; };
    b.enable = () => { b.isActive=true; return b; };
    b.disable = () => { b.isActive=false; return b; };
    b.showProgress = (leaveActive=false) => { b.isProgressVisible=true; if(!leaveActive)b.disable(); return b; };
    b.hideProgress = () => { b.isProgressVisible=false; return b; };
    b.setParams = p => {
      if (!p || typeof p !== 'object') return b;
      if (typeof p.text === 'string') b.text=p.text;
      if (typeof p.is_active === 'boolean') b.isActive=p.is_active;
      if (typeof p.is_visible === 'boolean') b.isVisible=p.is_visible;
      return b;
    };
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
    BackButton:button('backButtonClicked'), MainButton:button('mainButtonClicked'),
    SecondaryButton:button('secondaryButtonClicked'), SettingsButton:button('settingsButtonClicked'),
    isVersionAtLeast(version) {
      if (!/^\d+(?:\.\d+){0,3}$/.test(String(version))) return false;
      const actual=W.version.split('.').map(Number), asked=String(version).split('.').map(Number);
      for(let i=0;i<Math.max(actual.length,asked.length);i++){
        const d=(actual[i]||0)-(asked[i]||0);
        if(d!==0)return d>0;
      }
      return true;
    }, ready:noop, expand:noop,
    onEvent(name,fn) { if(typeof fn==='function') handlers.set(name,[...(handlers.get(name)||[]),fn]); },
    offEvent(name,fn) { handlers.set(name,(handlers.get(name)||[]).filter(f=>f!==fn)); },
    openLink, openTelegramLink:openLink,
    showAlert(m,cb) { alert(String(m)); if(cb) cb(); },
    showConfirm(m,cb) { const result=confirm(String(m)); if(cb) cb(result); },
    showPopup(p,cb) {
      p=p||{};
      const bs=Array.isArray(p.buttons)&&p.buttons.length?p.buttons.slice(0,3):[{id:'ok',type:'ok'}];
      if(activePopup){return;}
      const dialog=document.createElement('dialog');
      const heading=document.createElement('h2'), message=document.createElement('p'), actions=document.createElement('div');
      dialog.style.cssText='box-sizing:border-box;width:min(90%,420px);max-height:85dvh;overflow:auto;border:1px solid var(--border,#555);border-radius:16px;padding:18px;background:var(--bg,#20242c);color:var(--text,#fff);';
      heading.textContent=String(p.title||'NPCore');
      message.textContent=String(p.message||'');message.style.whiteSpace='pre-wrap';
      actions.style.cssText='display:flex;flex-direction:column;gap:8px';
      const finish=id=>{
        if(!activePopup||activePopup.dialog!==dialog)return;
        activePopup=null;dialog.remove();
        if(typeof cb==='function')cb(id);
        emit('popupClosed',{button_id:id});
      };
      const labels={ok:'OK',close:'Закрыть',cancel:'Отмена',default:'Продолжить',destructive:'Удалить'};
      for(const b of bs){
        const el=document.createElement('button');el.type='button';
        el.textContent=String(b.text||labels[b.type]||'OK');
        el.style.cssText='min-height:44px;padding:8px;border-radius:10px;cursor:pointer;background:var(--btn,#7560b7);color:var(--btn-text,#fff);border:0';
        if(b.type==='destructive')el.style.color='#ffb4ab';
        el.addEventListener('click',()=>finish(String(b.id||'')));
        actions.appendChild(el);
      }
      const cancel=bs.find(b=>b.type==='cancel'||b.type==='close');
      const dismiss=()=>finish(cancel?String(cancel.id||''):undefined);
      dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
      dialog.append(heading,message,actions);document.body.appendChild(dialog);
      activePopup={dialog,dismiss};
      try{dialog.showModal();}catch(e){dismiss();}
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
    if(activePopup){activePopup.dismiss();return true;}
    if(W.BackButton.isVisible && W.BackButton.isActive){emit('backButtonClicked');return true;}
    return false;
  };
  addEventListener('resize',()=>{W.viewportHeight=W.viewportStableHeight=innerHeight;emit('viewportChanged',{isStateStable:true});});
  mq.addEventListener('change',()=>{W.colorScheme=mq.matches?'dark':'light';emit('themeChanged');});
})();
