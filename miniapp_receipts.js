/* Receipt review is loaded only when requested; all state belongs to the boot account. */
(function () {
  'use strict';
  const R = window.NPReceipts = {};
  const $ = id => document.getElementById(id);
  const key = 'expense_receipt_draft_v1';
  const owner = () => Number(window.Telegram?.WebApp?.initDataUnsafe?.user?.id);
  const bootUID = owner();
  const owned = () => Number.isSafeInteger(bootUID) && bootUID > 0 && owner() === bootUID;
  let state = null, file = null, preview = '', busy = false, generation = 0, savingBody = null, baseline = null;
  let cameraStream = null, cameraPending = false, cameraCapturing = false, cameraGeneration = 0, cameraTimer = 0;
  const draftKey = () => key + ':' + (state?.id || 'new');
  R.isBusy = () => busy || $('receipt-overlay').classList.contains('show');
  R.inFlight = () => busy || cameraPending || cameraCapturing || !!cameraStream;
  function token() { return crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), x => x.toString(16).padStart(2,'0')).join(''); }
  function status(text) { $('receipt-status').textContent = text || ''; }
  function controls() {
    const locked = busy || cameraPending || cameraCapturing || !!cameraStream;
    $('receipt-save').disabled = locked || !state || !!state.blocked;
    $('receipt-recognize').disabled = locked || !file;
    $('receipt-close').disabled = busy;
    $('receipt-delete').disabled = locked;
    $('receipt-form').querySelectorAll('input,select,textarea,button').forEach(el => { el.disabled = locked; });
    $('receipt-file').disabled = locked; $('receipt-camera').disabled = locked;
    $('receipt-start').disabled = locked; $('receipt-end').disabled = locked;
    $('receipt-reset').disabled = locked;
    $('receipt-source-buttons').querySelectorAll('button').forEach(el => { el.disabled = locked; });
    if($('receipt-camera-native'))$('receipt-camera-native').disabled = locked;
    const video = $('receipt-camera-video');
    if($('receipt-camera-snap'))$('receipt-camera-snap').disabled = busy || cameraPending || !cameraStream || cameraCapturing || !video?.videoWidth || video.readyState < 2;
    $('receipt-save').textContent = busy ? 'Подождать…' : 'Сохранить';
  }
  function money(value) {
    const s = String(value ?? '').replace(/[\s\u00a0]/g,'').replace(',','.');
    if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null;
    const n = Math.round(Number(s)*100);
    return Number.isSafeInteger(n) && n >= 0 && n < 1000000000 ? n : null;
  }
  function fields() {
    if (!state) return;
    ['merchant','note','day','amount','category'].forEach(name => { state[name] = $('receipt-'+name).value; });
    state.reviewed = $('receipt-reviewed').checked;
    state.items = Array.from($('receipt-items').children).map(row => {
      const result = {}; row.querySelectorAll('[data-field]').forEach(el => { result[el.dataset.field] = el.value; }); return result;
    });
  }
  function remember() {
    if (!owned()) return;
    fields();
    try {
      if (state) {
        const value=JSON.stringify(state);
        if(state.id && value===baseline)_personalLocal.removeItem(draftKey());
        else {
          _personalLocal.setItem(draftKey(),value);
          if(_personalLocal.getItem(draftKey())!==value)throw Error('storage unavailable');
        }
      }
    } catch (_) { status('Не удалось сохранить черновик. Оставить форму открытой'); }
  }
  function warning() {
    if (!state) { if($('receipt-save-hint'))$('receipt-save-hint').textContent=''; return; }
    fields();
    let sum=0, incomplete=!state.items.length;
    state.items.forEach(item => { const amount=money(item.amount); if(amount===null)incomplete=true; else sum+=amount; });
    const total=money(state.amount), mismatch=total!==null && Math.abs(sum-total)>1;
    const needsReview=incomplete || mismatch || !!state.warnings?.length;
    $('receipt-line-total').textContent='По позициям: '+_expMoney(sum/100)+(incomplete?' · не все суммы указаны':'');
    $('receipt-review-box').hidden=!needsReview;
    const warnings=[...(state.warnings || [])];
    if(mismatch) warnings.push('Позиции и итог не совпадают. Проверить скидки и итог');
    if(state.blocked)warnings.push(state.blocked);
    $('receipt-warnings').textContent=[...new Set(warnings)].join('\n');
    $('receipt-save').disabled=busy || cameraPending || cameraCapturing || !!cameraStream || !!state.blocked || total===null || total<=0;
    if(!busy)$('receipt-save').textContent=needsReview && !state.reviewed?'Проверить и сохранить':'Сохранить';
    const hint=$('receipt-save-hint');
    if(hint)hint.textContent=state.blocked || (total===null || total<=0?'Вписать итог покупки в поле «Оплачено, ₽»':needsReview && !state.reviewed?'Перед сохранением сверить итог и дату с чеком':'');
    return {needsReview,total};
  }
  function addRow(item) {
    const row=document.createElement('div'); row.className='receipt-item';
    const name=document.createElement('input');name.dataset.field='name';name.value=item.name || '';name.placeholder='Название';name.maxLength=200;name.setAttribute('aria-label','Название позиции');
    row.appendChild(name);
    const numbers=document.createElement('div');numbers.className='receipt-item-numbers';
    [['quantity','Кол-во'],['price','Цена, ₽'],['amount','Сумма, ₽']].forEach(([field,label])=>{
      const wrap=document.createElement('label');wrap.textContent=label;
      const input=document.createElement('input');input.dataset.field=field;input.inputMode='decimal';input.value=String(item[field] ?? '').replace('.',',');input.setAttribute('aria-label',label);wrap.appendChild(input);numbers.appendChild(wrap);
    });
    const remove=document.createElement('button');remove.type='button';remove.className='btn-secondary';remove.textContent='✕';remove.setAttribute('aria-label','Убрать позицию');
    remove.onclick=()=>{row.remove();changed();};numbers.appendChild(remove);row.appendChild(numbers);$('receipt-items').appendChild(row);
  }
  function render() {
    const has=!!state; $('receipt-form').hidden=!has; $('receipt-save').hidden=!has;
    $('receipt-delete').hidden=!state?.id;
    if(has){
      ['merchant','note','day','amount'].forEach(name=>{$('receipt-'+name).value=state[name] || '';});
      $('receipt-category').innerHTML=_expCatOpts(state.category || 'other');
      $('receipt-items').replaceChildren();(state.items || []).forEach(addRow);
      $('receipt-reviewed').checked=!!state.reviewed;
      $('receipt-text').textContent=state.text || '';
      $('receipt-title').textContent=state.id?'Чек':'Проверить чек';
      $('receipt-day').max=window._expData?.today || new Date().toLocaleDateString('sv-SE');
    }else{$('receipt-title').textContent='Добавить чек';}
    controls();warning();
  }
  function release() { if(preview)URL.revokeObjectURL(preview);preview='';$('receipt-preview').removeAttribute('src');$('receipt-preview').hidden=true; }
  function stopStream(stream) { stream?.getTracks().forEach(track=>{try{track.stop();}catch(_){}}); }
  function stopCamera() {
    cameraGeneration++;clearTimeout(cameraTimer);cameraTimer=0;
    const previous=cameraStream;cameraStream=null;cameraPending=false;cameraCapturing=false;
    const video=$('receipt-camera-video');if(video){try{video.pause();}catch(_){}video.srcObject=null;}
    if($('receipt-camera-view'))$('receipt-camera-view').hidden=true;stopStream(previous);controls();warning();
  }
  function cameraAccountChanged() {
    stopCamera();state=null;file=null;savingBody=null;baseline=null;release();
    $('receipt-overlay').classList.remove('show');render();status('Аккаунт изменился. Открыть приложение заново');
  }
  R.cameraCancel=function(){stopCamera();status('');};
  R.nativeCamera=function(){
    if(busy || cameraPending || cameraCapturing || cameraStream || !owned())return;
    const input=$('receipt-camera');input.value='';
    // This picker must be called synchronously from a fresh user gesture, never after await.
    try{if(typeof input.showPicker==='function')input.showPicker();else input.click();}
    catch(_){try{input.click();}catch(_){status('Сделать фото в камере телефона и нажать «Выбрать файл»');}}
  };
  R.camera=async function(){
    if(busy || cameraPending || cameraCapturing || cameraStream || !owned() || !$('receipt-overlay').classList.contains('show'))return;
    if(!$('receipt-camera-view')){R.nativeCamera();return;}
    $('receipt-camera-native').hidden=true;
    if(!navigator.mediaDevices?.getUserMedia){
      $('receipt-camera-native').hidden=false;status('Если камера не открылась — сделать фото и нажать «Выбрать файл»');R.nativeCamera();return;
    }
    const turn=++cameraGeneration;cameraPending=true;$('receipt-camera-view').hidden=false;controls();status('Открываю камеру…');
    cameraTimer=setTimeout(()=>{
      if(turn!==cameraGeneration || !cameraPending)return;
      stopCamera();$('receipt-camera-native').hidden=false;
      status('Камера не ответила. Разрешить доступ и повторить или открыть камеру телефона');
    },30000);
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:4096},height:{ideal:3072}}});
      if(turn!==cameraGeneration || !owned() || document.hidden || !$('receipt-overlay').classList.contains('show')){
        stopStream(stream);if(turn===cameraGeneration){if(!owned())cameraAccountChanged();else stopCamera();}return;
      }
      cameraStream=stream;
      const video=$('receipt-camera-video');video.muted=true;video.playsInline=true;video.srcObject=stream;await video.play();
      if(turn!==cameraGeneration)return;
      if(!owned()){cameraAccountChanged();return;}
      clearTimeout(cameraTimer);cameraTimer=0;cameraPending=false;
      stream.getVideoTracks().forEach(track=>track.addEventListener?.('ended',()=>{
        if(cameraStream!==stream)return;stopCamera();status('Камера отключилась. Нажать «Снять чек» снова');
      }));
      controls();status('Навести камеру на чек и нажать «Сделать снимок»');
    }catch(error){
      if(turn!==cameraGeneration)return;
      stopCamera();$('receipt-camera-native').hidden=false;
      const message=error.name==='NotAllowedError' || error.name==='SecurityError'?
        'Разрешить доступ к камере для Telegram или браузера и повторить. Можно открыть камеру телефона':
        error.name==='NotFoundError'?'Камера не найдена. Выбрать фото чека из файлов':
        error.name==='NotReadableError'?'Камера занята. Закрыть другое приложение с камерой и повторить':
        'Не удалось открыть камеру. Повторить или открыть камеру телефона';
      status(message);
    }
  };
  R.cameraSnap=function(){
    if(!owned()){cameraAccountChanged();return;}
    const video=$('receipt-camera-video');
    if(busy || cameraPending || cameraCapturing || !cameraStream || !video?.videoWidth || !video.videoHeight || video.readyState<2)return;
    cameraCapturing=true;controls();status('Готовлю снимок…');
    const turn=cameraGeneration;
    try{
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,Math.sqrt(12000000/(video.videoWidth*video.videoHeight)));
      canvas.width=Math.max(1,Math.floor(video.videoWidth*scale));canvas.height=Math.max(1,Math.floor(video.videoHeight*scale));
      const context=canvas.getContext('2d');if(!context)throw Error('canvas unavailable');
      context.drawImage(video,0,0,canvas.width,canvas.height);
      canvas.toBlob(blob=>{
        if(turn!==cameraGeneration)return;
        if(!owned()){cameraAccountChanged();return;}
        if(!blob || !blob.size || blob.size>20*1024*1024){
          cameraCapturing=false;controls();status('Не удалось получить снимок до 20 МБ. Повторить или выбрать файл');return;
        }
        try{
          const snapshot=new File([blob],'receipt-'+Date.now()+'.jpg',{type:'image/jpeg'});
          stopCamera();status('');R.pick({files:[snapshot]});
        }catch(_){cameraCapturing=false;controls();warning();status('Не удалось подготовить снимок. Повторить или выбрать файл');}
      },'image/jpeg',.95);
    }catch(_){
      if(turn===cameraGeneration){cameraCapturing=false;controls();status('Не удалось сделать снимок. Повторить или выбрать файл');}
    }
  };
  async function api(url,options={}) {
    if(!owned())throw Error('Открыть приложение заново для входа');
    const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),url.endsWith('/recognize')?300000:30000);
    try{
      const response=await fetch(url,Object.assign({},options,{signal:controller.signal}));
      let data;try{data=await response.json();}catch(_){throw Error('Сервер не ответил. Повторить попытку');}
      if(!owned()){state=null;file=null;release();$('receipt-overlay').classList.remove('show');throw Error('Аккаунт изменился. Открыть приложение заново');}
      if(!response.ok || !data.ok){const detail=data.detail;const error=Error(data.error || (typeof detail==='string'?detail:detail?.message) || 'Не удалось сохранить');error.existingID=detail?.existing_id;throw error;}
      return data;
    }catch(error){if(error.name==='AbortError')throw Error('Сервер не ответил вовремя. Повторить попытку');throw error;}
    finally{clearTimeout(timer);}
  }
  function changed() {
    if(busy || !state)return;
    savingBody=null;state.reviewed=false;$('receipt-reviewed').checked=false;
    // Unknown delivery of a create must keep its token: changed content is rejected rather than duplicated.
    remember();warning();
  }
  R.open=async function(id) {
    if(!owned()){toast('Открыть приложение заново для входа');return;}
    if(busy)return;
    stopCamera();if($('receipt-camera-native'))$('receipt-camera-native').hidden=true;
    if(typeof hideFabPopover==='function')hideFabPopover();
    const turn=++generation;
    remember();file=null;release();$('receipt-pages').hidden=true;$('receipt-existing').hidden=true;
    if(!id && state?.id)state=null;
    if(!id && !state){try{state=JSON.parse(_personalLocal.getItem(key+':new') || 'null');}catch(_){state=null;}}
    $('receipt-overlay').classList.add('show');status('');render();
    if(id){
      state=null;busy=true;render();controls();status('Загрузка чека…');
      let needsRender=true;
      try{
        const data=await api('/api/expenses/receipts/'+id);if(turn!==generation)return;
        state=Object.assign(data.receipt,{request_id:token()});savingBody=null;render();fields();baseline=JSON.stringify(state);
        needsRender=false;
        let saved;try{saved=JSON.parse(_personalLocal.getItem(draftKey()) || 'null');}catch(_){}
        if(saved?.id===id){state=saved;needsRender=true;status('Восстановлены мои незавершённые правки');}else status('');
      }
      catch(error){status(error.message);}
      finally{
        busy=false;
        //НП: При загрузке готовой формы обновляем только кнопки; черновик требует заполнения полей.
        if(needsRender)render();else{controls();warning();}
      }
    }
  };
  R.close=function(){if(busy)return;stopCamera();remember();$('receipt-overlay').classList.remove('show');release();loadExpenses();};
  R.reset=function(){
    if(busy)return;
    if(state && !confirm('Убрать незавершённый чек?'))return;
    stopCamera();const previousKey=draftKey();state=null;file=null;savingBody=null;release();$('receipt-file').value='';$('receipt-camera').value='';
    if(owned())_personalLocal.removeItem(previousKey);baseline=null;$('receipt-existing').hidden=true;status('');render();
  };
  R.pick=function(input){
    if(busy || cameraPending || cameraCapturing || cameraStream || !owned())return;
    const next=input.files?.[0];if(!next)return;
    if(next.size>20*1024*1024 || !next.size){status('Чек до 20 МБ');input.value='';return;}
    if(!next.type.startsWith('image/') && next.type!=='application/pdf' && !/\.pdf$/i.test(next.name)){status('Выбрать фотографию или PDF');input.value='';return;}
    if(state && !confirm('Заменить текущий чек новым?')){input.value='';return;}
    const previousKey=draftKey();state=null;savingBody=null;baseline=null;file=next;release();
    if(next.type.startsWith('image/')){preview=URL.createObjectURL(next);$('receipt-preview').src=preview;$('receipt-preview').hidden=false;}
    $('receipt-pages').hidden=next.type!=='application/pdf' && !/\.pdf$/i.test(next.name);
    $('receipt-start').value='1';$('receipt-end').value='1';
    if(owned())_personalLocal.removeItem(previousKey);$('receipt-existing').hidden=true;status('');render();
  };
  R.recognize=async function(){
    if(busy || cameraPending || cameraCapturing || cameraStream || !file || !owned())return;
    busy=true;controls();status('Распознаю чек…');
    const turn=generation;const body=new FormData();body.append('file',file);
    body.append('start',$('receipt-start').value || '1');body.append('end',$('receipt-end').value || '1');
    try{
      const data=await api('/api/expenses/receipts/recognize',{method:'POST',body});
      if(turn!==generation)return;
      state=Object.assign(data.receipt,{request_id:token()});render();remember();status('');
    }catch(error){status(error.message);}
    //НП: После распознавания обновляем только блокировку и подсказки; поля уже построены.
    finally{busy=false;controls();warning();}
  };
  R.add=function(){if(busy || !state)return;if($('receipt-items').children.length>=100){status('До 100 позиций');return;}addRow({name:'',quantity:'1',price:'',amount:''});changed();_focusField($('receipt-items').lastChild.querySelector('input'));};
  R.save=async function(){
    if(busy || cameraPending || cameraCapturing || cameraStream || !state || !owned() || $('receipt-save').disabled)return;
    const check=warning();
    if(check.needsReview && !state.reviewed){
      if(!confirm('Сохранить покупку на '+_expMoney(check.total/100)+' за '+state.day+'?\nИтог и дату нужно сверить с чеком. Нераспознанные позиции можно исправить в форме.'))return;
      state.reviewed=true;$('receipt-reviewed').checked=true;
    }
    fields();remember();
    if(!savingBody)savingBody=JSON.stringify(state);
    busy=true;controls();status('Сохраняю…');
    const turn=generation;const editing=!!state.id;
    try{
      const data=await api('/api/expenses/receipts'+(editing?'/'+state.id:''),{method:editing?'PUT':'POST',headers:{'Content-Type':'application/json'},body:savingBody});
      if(turn!==generation)return;
      const month=state.day.slice(0,7);
      _personalLocal.removeItem(draftKey());state=null;file=null;savingBody=null;baseline=null;release();
      $('receipt-overlay').classList.remove('show');_expMonth=month;_expCat=null;loadExpenses();
      toast(data.deleted?'Эта трата уже была сохранена и затем удалена':data.duplicate?'Чек уже сохранён':'Чек сохранён');
    }catch(error){
      status(error.message);
      if(error.existingID){$('receipt-existing').hidden=false;$('receipt-existing').onclick=()=>R.open(error.existingID);}
    }finally{busy=false;controls();warning();}
  };
  R.remove=async function(){
    if(busy || cameraPending || cameraCapturing || cameraStream || !state?.id || !owned() || !confirm('Удалить чек и эту трату?'))return;
    busy=true;controls();
    try{await api('/api/expenses/'+state.id,{method:'DELETE'});_personalLocal.removeItem(draftKey());state=null;savingBody=null;baseline=null;release();$('receipt-overlay').classList.remove('show');loadExpenses();toast('Чек удалён');}
    catch(error){status(error.message);}finally{busy=false;controls();}
  };
  const overlay=$('receipt-overlay');
  overlay.addEventListener('input',event=>{if(event.target.id==='receipt-reviewed'){fields();remember();warning();}else if(event.target.closest('#receipt-form'))changed();});
  overlay.addEventListener('change',event=>{if(event.target.id==='receipt-reviewed'){fields();remember();warning();}else if(event.target.closest('#receipt-form'))changed();});
  overlay.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();R.close();}});
  // Backdrop taps never dismiss a receipt or erase its review.
  $('receipt-camera-video')?.addEventListener('loadeddata',()=>{controls();warning();});
  window.addEventListener('pagehide',()=>{stopCamera();remember();release();});
  document.addEventListener('visibilitychange',()=>{if(document.hidden){const active=cameraStream || cameraPending || cameraCapturing;stopCamera();remember();if(active)status('Камера выключена. Нажать «Снять чек» снова');}});
})();
