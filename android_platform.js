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
  if(/\bNPCoreAndroidMedia\/1\b/.test(navigator.userAgent||'')){
    window.NPCoreAndroidMediaError=e=>{
      if(e?.name==='NPCoreCaptureCancelled'||e?.name==='NPCoreNativeFailure')return e.message;
      if(e?.name==='NPCorePermissionPending')return 'Подтверди разрешение Android, затем нажми микрофон ещё раз.';
      if(e?.name==='NPCorePermissionBusy')return 'Дождись завершения запроса разрешения.';
      if(e?.name==='NotAllowedError'||e?.name==='SecurityError')return 'Доступ к микрофону отклонён. Проверь разрешения NPCore и системный переключатель микрофона.';
      if(e?.name==='NotReadableError'||e?.name==='AbortError')return 'Микрофон занят или недоступен. Закрой другие приложения записи.';
      if(e?.name==='NotFoundError'||e?.name==='OverconstrainedError')return 'Микрофон не найден.';
      return 'Не удалось начать запись. Проверь Android System WebView.';
    };
    const nativeAudio=/\bNPCoreAndroidNativeRecord\/1\b/.test(navigator.userAgent||'');
    const captured=new WeakMap();
    let capturingAudio=false;
    const nativeCommand=value=>prompt('NPCore:chat-record:v1',value);
    const mediaFailure=(name,message)=>Object.assign(Error(message),{name});
    const nativeFailure=result=>{
      const labels={permission:'Доступ Android к микрофону отклонён.',microphone:'Android не смог открыть микрофон.',prepare:'Не удалось подготовить нативный аудиокодек.',start:'Android не смог начать запись.',stop:'Запись слишком короткая или не завершилась.',recorder:'Ошибка нативного MediaRecorder.',dialog:'Не удалось открыть окно записи Android.'};
      return mediaFailure('NPCoreNativeFailure',labels[(result||'').split(':')[1]]||'Не удалось выполнить нативную запись.');
    };
    async function acquireNativeAudio(){
      if(capturingAudio)throw mediaFailure('NPCorePermissionBusy','Запись уже открыта');
      capturingAudio=true;
      let id=null;
      try{
        const answer=nativeCommand('begin:audio');
        if(answer==='busy')throw mediaFailure('NPCorePermissionBusy','Запись уже открыта');
        if(!/^ok:[a-f0-9-]{36}$/.test(answer||''))throw nativeFailure(answer);
        id=answer.slice(3);
        let result;
        for(;;){
          if(document.hidden)throw mediaFailure('NPCoreCaptureCancelled','Запись отменена');
          result=nativeCommand('state:'+id);
          if(result!=='pending'&&result!=='recording')break;
          await new Promise(resolve=>setTimeout(resolve,150));
        }
        if(result==='cancelled'||result===null)throw mediaFailure('NPCoreCaptureCancelled','Запись отменена');
        if(!/^ready:\d+$/.test(result||''))throw nativeFailure(result);
        const size=Number(result.slice(6)),chunk=48*1024;
        if(!Number.isSafeInteger(size)||size<1||size>8*1024*1024)throw mediaFailure('NPCoreNativeFailure','Неверный размер записи.');
        const bytes=new Uint8Array(size);
        for(let offset=0;offset<size;offset+=chunk){
          if(document.hidden)throw mediaFailure('NPCoreCaptureCancelled','Запись отменена');
          const data=atob(nativeCommand('read:'+id+':'+offset)||'');
          if(data.length!==Math.min(chunk,size-offset))throw mediaFailure('NPCoreNativeFailure','Не удалось полностью прочитать запись.');
          for(let i=0;i<data.length;i++)bytes[offset+i]=data.charCodeAt(i);
          if(offset&&offset%(chunk*8)===0)await new Promise(resolve=>setTimeout(resolve,0));
        }
        const stream={getTracks:()=>[{stop(){captured.delete(stream);}}]};
        captured.set(stream,new Blob([bytes],{type:'audio/mp4'}));
        return stream;
      }finally{
        if(id)try{nativeCommand('cancel:'+id);}catch(_){}
        capturingAudio=false;
      }
    }
    window.NPCoreAndroidIsCapturedAudio=stream=>captured.has(stream);
    window.NPCoreAndroidCreateAudioRecorder=(stream,options)=>{
      if(!captured.has(stream))return options?new MediaRecorder(stream,options):new MediaRecorder(stream);
      let timer=null;
      const rec={state:'inactive',mimeType:'audio/mp4',ondataavailable:null,onstop:null,
        start(){
          if(rec.state!=='inactive'||!captured.has(stream))throw mediaFailure('NPCoreNativeFailure','Запись недоступна.');
          rec.state='recording';
          timer=setTimeout(()=>{
            if(rec.state!=='recording')return;
            const blob=captured.get(stream);
            captured.delete(stream);rec.state='inactive';timer=null;
            if(blob?.size&&!document.hidden)rec.ondataavailable?.({data:blob});
            rec.onstop?.();
          },0);
        },
        stop(){
          if(rec.state!=='recording')return;
          clearTimeout(timer);timer=null;captured.delete(stream);rec.state='inactive';
          setTimeout(()=>rec.onstop?.(),0);
        }
      };
      return rec;
    };
    window.NPCoreAndroidAcquireAudio=async()=>{
      const answer=prompt('NPCore:media-permissions:v1','audio');
      if(answer!=='ok'){
        const e=Error('Microphone preflight');
        e.name=answer==='permission'?'NPCorePermissionPending':answer==='busy'?'NPCorePermissionBusy':'NotAllowedError';
        throw e;
      }
      if(nativeAudio)return acquireNativeAudio();
      return navigator.mediaDevices.getUserMedia({audio:true});
    };
  }
  let activePopup = null, activeScanner = null;
  const nativeFiles=/\bNPCoreAndroidFiles\/1\b/.test(navigator.userAgent||'');
  let blobBusy=false;
  const BLOB_LIMIT=8*1024*1024, BLOB_CHUNK=48*1024;
  function nativeFile(payload){
    return prompt('NPCore:files:v1',JSON.stringify(payload));
  }
  async function saveBlob(url,name){
    if(blobBusy)throw Error('Другой файл уже сохраняется');
    if(!nativeFiles||url.protocol!=='blob:'||url.origin!==location.origin)throw Error('Недопустимый источник файла');
    blobBusy=true;
    let id=null,bytes=null;
    try{
      const response=await fetch(url.href);
      if(!response.ok)throw Error('Файл недоступен');
      const blob=await response.blob();
      if(blob.size>BLOB_LIMIT)throw Error('Размер сформированного файла превышает 8 МиБ');
      bytes=new Uint8Array(await blob.arrayBuffer());
      id=nativeFile({action:'begin',name:String(name||'file').slice(0,160),size:bytes.length});
      if(!id)throw Error('Не удалось начать сохранение');
      for(let offset=0;offset<bytes.length;offset+=BLOB_CHUNK){
        let binary='';
        const part=bytes.subarray(offset,offset+BLOB_CHUNK);
        for(let i=0;i<part.length;i++)binary+=String.fromCharCode(part[i]);
        if(nativeFile({action:'chunk',id,offset,data:btoa(binary)})!=='ok')throw Error('Не удалось передать файл');
      }
      if(nativeFile({action:'finish',id})!=='ok')throw Error('Не удалось открыть окно сохранения');
      id=null;
    }finally{
      if(id)try{nativeFile({action:'abort',id});}catch(_){}
      if(bytes)bytes.fill(0);
      blobBusy=false;
    }
  }
  function reportBlobError(e){
    const message=String(e?.message||'Не удалось сохранить файл');
    if(typeof window.toast==='function')window.toast(message);else alert(message);
  }
  function fullscreenChanged(value){
    W.isFullscreen=Boolean(value);
    emit('fullscreenChanged',{isFullscreen:W.isFullscreen});
  }
  function fullscreenRequest(value){
    try{
      if(prompt('NPCore:fullscreen:v1',value?'on':'off')!=='ok')throw Error();
      fullscreenChanged(value);
    }catch(_){emit('fullscreenFailed',{error:'UNAVAILABLE'});}
  }
  function showScanner(params, callback) {
    if(activeScanner || activePopup) return;
    if(!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia!=='function'){
      alert('Камера недоступна. Можно выбрать QR-код из галереи.'); return;
    }
    const dialog=document.createElement('dialog'), title=document.createElement('h2'),
      video=document.createElement('video'), status=document.createElement('p'),
      cancel=document.createElement('button'), canvas=document.createElement('canvas');
    dialog.style.cssText='box-sizing:border-box;width:min(94%,440px);max-height:85dvh;overflow:auto;border:1px solid var(--border,#555);border-radius:16px;padding:12px;background:var(--bg,#20242c);color:var(--text,#fff)';
    title.textContent=String(params?.text||'Наведи на QR-код');
    video.autoplay=true;video.muted=true;video.playsInline=true;
    video.style.cssText='display:block;width:100%;max-height:50dvh;object-fit:contain;background:#000;border-radius:10px';
    status.textContent='Подключение камеры…';
    status.setAttribute('role','status');
    cancel.type='button';cancel.textContent='Закрыть';cancel.style.cssText='width:100%;min-height:44px';
    let stream=null,timer=null,closed=false,last='',lastAt=0;
    const stopTracks=value=>{if(value)for(const track of value.getTracks())track.stop();};
    const close=()=>{
      if(closed)return;
      closed=true; if(timer!==null)clearTimeout(timer);
      stopTracks(stream);stream=null;video.srcObject=null;
      document.removeEventListener('visibilitychange',hidden);
      window.removeEventListener('pagehide',close);
      dialog.remove();if(activeScanner?.dialog===dialog)activeScanner=null;
      emit('scanQrPopupClosed',{});
    };
    const hidden=()=>{if(document.hidden)close();};
    const fail=()=>{
      stopTracks(stream);stream=null;video.srcObject=null;
      if(!closed)status.textContent='Камера или распознавание недоступны. Закрой окно и выбери QR из галереи.';
    };
    const scan=async()=>{
      if(closed)return;
      try {
        if(video.readyState>=2 && video.videoWidth && video.videoHeight){
          const scale=Math.min(1,960/Math.max(video.videoWidth,video.videoHeight));
          canvas.width=Math.max(1,Math.round(video.videoWidth*scale));
          canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
          const ctx=canvas.getContext('2d',{willReadFrequently:true});
          ctx.drawImage(video,0,0,canvas.width,canvas.height);
          const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
          const decoded=window.jsQR(pixels.data,canvas.width,canvas.height,{inversionAttempts:'attemptBoth'});
          if(closed)return;
          const value=String(decoded?.data||'').trim();
          if(value && (value!==last || Date.now()-lastAt>1500)){
            last=value;lastAt=Date.now();
            emit('qrTextReceived',{data:value});
            if(!closed && typeof callback==='function' && callback(value)===true){close();return;}
          }
        }
        if(!closed)timer=setTimeout(scan,240);
      }catch(e){if(!closed)fail();}
    };
    cancel.addEventListener('click',close);
    dialog.addEventListener('cancel',e=>{e.preventDefault();close();});
    dialog.append(title,video,status,cancel);document.body.appendChild(dialog);
    activeScanner={dialog,close};
    document.addEventListener('visibilitychange',hidden);
    window.addEventListener('pagehide',close);
    try{dialog.showModal();}catch(e){close();return;}
    (async()=>{
      try{
        const acquired=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false});
        if(closed){stopTracks(acquired);return;}
        stream=acquired;
        if(typeof window._loadJsQR!=='function')throw Error('QR decoder unavailable');
        await window._loadJsQR();
        if(closed)return;
        video.srcObject=stream;await video.play();
        if(closed)return;
        status.textContent='Помести QR-код в кадр';
        scan();
      }catch(e){if(!closed)fail();}
    })();
  }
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
      if(activePopup || activeScanner){return;}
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
        if(u.origin!==location.origin) throw Error();
        if(u.protocol==='blob:'&&nativeFiles){
          saveBlob(u,o.file_name).then(()=>{if(cb)cb(true);},e=>{reportBlobError(e);if(cb)cb(false);});
          return;
        }
        if(u.protocol!=='https:')throw Error();
        const a=document.createElement('a');a.href=u.href;a.download=o.file_name||'file';a.click();
        if(cb)cb(true);
      } catch(_) {if(cb)cb(false);}
    }
  };
  for(const name of ['setHeaderColor','setBackgroundColor','setBottomBarColor','enableClosingConfirmation',
    'disableClosingConfirmation','disableVerticalSwipes','enableVerticalSwipes','lockOrientation','unlockOrientation']) W[name]=noop;
  // Old APKs do not have a camera permission handler. Keep their gallery fallback.
  if(/\bNPCoreAndroidQR\/1\b/.test(navigator.userAgent||'')){
    W.showScanQrPopup=showScanner;
    W.closeScanQrPopup=()=>{if(activeScanner)activeScanner.close();};
  }
  if(nativeFiles){
    W.requestFullscreen=()=>fullscreenRequest(true);
    W.exitFullscreen=()=>fullscreenRequest(false);
    window.NPCoreAndroidFullscreenChanged=fullscreenChanged;
    // Existing MiniApp exports also use ordinary <a download> Blob links.
    document.addEventListener('click',event=>{
      const a=event.target?.closest?.('a[download]');
      if(!a)return;
      let url;
      try{url=new URL(a.href,location.href);}catch(_){return;}
      if(url.protocol!=='blob:')return;
      event.preventDefault();
      saveBlob(url,a.download).catch(reportBlobError);
    },true);
  }
  if(/\bNPCoreAndroidCompact\/1\b/.test(navigator.userAgent||'')){
    document.documentElement.classList.add('npcore-android-compact');
    let captureMode='', everVault=false;
    const captureV2=/\bNPCoreAndroidCapture\/2\b/.test(navigator.userAgent||'');
    if(captureV2){
      window.NPCoreAndroidCaptureReady=function(){
        if(typeof currentTab!=='string')return;
        captureMode='';window.NPCoreAndroidTab(currentTab);
      };
      window.NPCoreAndroidAfterTab=function(tab){
        if(!everVault||tab==='vault'||captureMode!=='regular'||!/^[a-z0-9]{1,32}$/.test(tab))return;
        try{prompt('NPCore:capture:v1','reset:'+tab);}catch(_){}
      };
    }
    window.NPCoreAndroidTab=function(tab){
      const mode=tab==='vault'?'vault':'regular';
      if(mode===captureMode)return true;
      // Do not display secrets if the native protection cannot be established.
      try{
        if(prompt('NPCore:capture:v1',mode)!=='ok')return mode!=='vault';
        captureMode=mode;
        if(mode==='vault')everVault=true;
        if(mode==='vault'&&W.BiometricManager)W.BiometricManager.isInited=false;
        return true;
      }catch(_){return mode!=='vault';}
    };
  }
  // Native vault biometrics. The only persisted secret is encrypted by Android Keystore.
  if(/\bNPCoreAndroidBio\/1\b/.test(navigator.userAgent||'')){
    const nativeBio=(action,token)=>{
      try { return prompt('NPCore:bio:v1',JSON.stringify(token===undefined?{action}:{action,token}))||''; }
      catch(_) { return ''; }
    };
    const bio={isInited:false,isBiometricAvailable:false,biometricType:'finger',
      isAccessRequested:false,isAccessGranted:false,isBiometricTokenSaved:false};
    function refreshBio(){
      bio.isInited=true;
      bio.isBiometricAvailable=bio.isBiometricTokenSaved=bio.isAccessGranted=false;
      try {
        const state=JSON.parse(nativeBio('status'));
        bio.isBiometricAvailable=state.available===true;
        bio.isBiometricTokenSaved=state.saved===true;
        bio.isAccessGranted=bio.isBiometricAvailable&&bio.isBiometricTokenSaved;
      } catch(_) {}
    }
    bio.init=cb=>{refreshBio();if(typeof cb==='function')cb();return bio;};
    // requestAccess checks readiness only. Explicit consent and key storage both
    // happen in the native authenticated store operation, never in JavaScript.
    bio.requestAccess=(options,cb)=>{refreshBio();if(typeof cb==='function')cb(bio.isBiometricAvailable);return bio;};
    bio.updateBiometricToken=(token,cb)=>{
      let ok=false;
      if(typeof token==='string'&&token.length<=256){
        ok=nativeBio(token?'store':'erase',token||undefined)==='ok';
      }
      refreshBio();if(typeof cb==='function')cb(ok);return bio;
    };
    bio.authenticate=(options,cb)=>{
      refreshBio();
      let token=bio.isAccessGranted?nativeBio('authenticate'):'';
      try {
        const rec=JSON.parse(token);
        if(rec.v!==1||typeof rec.k!=='string'||!/^[A-Za-z0-9+/]{43}=$/.test(rec.k))token='';
      } catch(_) { token=''; }
      refreshBio();if(typeof cb==='function')cb(Boolean(token),token);return bio;
    };
    bio.openSettings=noop;
    W.BiometricManager=bio;
  }
  window.Telegram={WebApp:W};
  window.NPCoreAndroid=true;
  window.NPCoreAndroidBack=function(){
    if(activeScanner){activeScanner.close();return true;}
    if(activePopup){activePopup.dismiss();return true;}
    if(W.BackButton.isVisible && W.BackButton.isActive){emit('backButtonClicked');return true;}
    return false;
  };
  addEventListener('resize',()=>{W.viewportHeight=W.viewportStableHeight=innerHeight;emit('viewportChanged',{isStateStable:true});});
  mq.addEventListener('change',()=>{W.colorScheme=mq.matches?'dark':'light';emit('themeChanged');});
})();
