/* Optional MiniApp section; loaded only on demand. */
(function () {
// storage
var _storagePath = "", _storageBackend = 'server', _storageOffset = 0, _storageLoad = 0, _storageBusy = false, _storagePreviewId = 0, _storageNotice = '';
var _storagePaths = {server:'',yandex:''};
try { if(localStorage.getItem('npcore.storage.backend')==='yandex') _storageBackend='yandex'; } catch(e){}
function _storageApi(action,source){ return '/api/storage/'+((source||_storageBackend)==='yandex'?'yandex/':'')+action; }
function _storageSelector(){
  return '<div style="display:flex;gap:6px;margin-bottom:12px;"><button class="sys-btn" aria-pressed="'+(_storageBackend==='server')+'" onclick="_storageSetBackend(\'server\')">Сервер</button><button class="sys-btn" aria-pressed="'+(_storageBackend==='yandex')+'" onclick="_storageSetBackend(\'yandex\')">Яндекс Диск</button></div>';
}
window._storageSetBackend=function(source){
  if(['server','yandex'].indexOf(source)<0) return;
  _storagePaths[_storageBackend]=_storagePath;
  _storageBackend=source; _storagePath=_storagePaths[source]; _storageOffset=0;
  try {localStorage.setItem('npcore.storage.backend',source);}catch(e){}
  loadStorage();
};
async function _storageJson(url,options){
  var response=await fetch(url,options), value;
  try {value=await response.json();}catch(e){
    throw new Error(response.status===413?'Файл превышает лимит загрузки сервера':response.ok?'Не удалось прочитать ответ хранилища':'Хранилище недоступно. Попробую позже.');
  }
  if(!response.ok || value.ok===false) throw new Error(value.detail||value.error||'Хранилище недоступно');
  return value;
}

// НП: Прогресс отправки файлов и ожидание подтверждения хранилища.
var _storageProgress = null;

function _storagePaintProgress(){
  var host = document.getElementById('storage-upload-progress');
  if(!host)return;
  var state = _storageProgress;
  host.hidden = !state;
  if(!state)return;
  var percent = Math.max(0,Math.min(100,state.percent||0));
  var label = host.querySelector('[data-upload-label]');
  var detail = host.querySelector('[data-upload-detail]');
  var meter = host.querySelector('progress');
  label.textContent = state.name;
  meter.value = percent;
  detail.textContent = state.phase==='sending'
    ? percent+'% · '+_fmtBytes(state.loaded)+' / '+_fmtBytes(state.total)
    : state.phase==='processing'
      ? 'Передано на VPS · '+(state.source==='yandex'
        ? 'ожидаю сохранения на Яндекс.Диске'
        : 'ожидаю сохранения файла')
      : state.phase==='done' ? 'Загрузка завершена' : 'Загрузка прервана';
}

function _storageUploadRequest(url, form, file, source){
  return new Promise(function(resolve,reject){
    var xhr = new XMLHttpRequest();
    var settled = false;
    function fail(message){
      if(settled)return;
      settled=true;
      reject(new Error(message));
    }
    xhr.open('POST',url,true);
    var auth = typeof window._getInitData==='function'
      ? window._getInitData() : (window._tgInitData||'');
    if(auth)xhr.setRequestHeader('X-Telegram-Init-Data',auth);
    xhr.upload.onprogress=function(event){
      if(!event.lengthComputable)return;
      _storageProgress={
        name:file.name,source:source,phase:'sending',
        loaded:Math.min(file.size,event.loaded),
        total:file.size,
        percent:Math.min(100,Math.floor(event.loaded/event.total*100))
      };
      _storagePaintProgress();
    };
    xhr.upload.onload=function(){
      _storageProgress={
        name:file.name,source:source,phase:'processing',
        loaded:file.size,total:file.size,percent:100
      };
      _storagePaintProgress();
    };
    xhr.onerror=function(){fail('Ошибка сети при загрузке');};
    xhr.onabort=function(){fail('Загрузка прервана');};
    xhr.ontimeout=function(){fail('Превышено время ожидания');};
    xhr.onload=function(){
      if(settled)return;
      var result;
      try{result=JSON.parse(xhr.responseText);}
      catch(_){
        fail(xhr.status===413?'Файл превышает лимит загрузки сервера'
          :'Не удалось прочитать ответ хранилища');
        return;
      }
      if(xhr.status<200||xhr.status>=300||result.ok===false){
        fail(result.detail||result.error||'Ошибка загрузки (HTTP '+xhr.status+')');
        return;
      }
      settled=true;
      resolve(result);
    };
    xhr.send(form);
  });
}

function _storageAttr(s){ return escHtml(String(s).replace(/\\/g,"\\\\").replace(/'/g,"\\'")); }
function _fmtBytes(n){
  if(n<1024) return n+" B";
  if(n<1048576) return (n/1024).toFixed(1)+" KB";
  if(n<1073741824) return (n/1048576).toFixed(1)+" MB";
  return (n/1073741824).toFixed(2)+" GB";
}
function _storageRawUrl(rel,dl,source){
  var b=_storageApi('raw',source)+'?path='+encodeURIComponent(rel);
  if(dl) b+='&download=1';
  var a=(typeof window._getInitData==='function')?window._getInitData():(window._tgInitData||'');
  return a?(b+'&tgauth='+encodeURIComponent(a)):b;
}
//НП: Показываем дату файла по Москве без зависимости от часового пояса устройства.
function _storageFileDate(file, source) {
  var value = source === 'yandex'
    ? (file.created || file.modified || '')
    : (file.mtime || '');
  if (!value) return '';

  var formatted = '';
  if (source === 'server') {
    //НП: Сервер уже возвращает время изменения по Москве.
    var match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    if (!match) return '';
    formatted = match[3]+'.'+match[2]+'.'+match[1]+', '+match[4]+':'+match[5];
  } else {
    var date = new Date(value);
    if (!Number.isFinite(date.getTime())) return '';
    formatted = new Intl.DateTimeFormat('ru-RU', {
      timeZone: 'Europe/Moscow',
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).format(date).replace(/,\\s*/, ', ');
  }

  var label = source === 'yandex' && file.created
    ? 'Загружено: ' : 'Изменено: ';
  return label + formatted;
}
// Постнов Никита
// Обновляем содержимое хранилища без пересоздания неизменённых элементов.
// Постнов Никита
// Обновляем элементы хранилища без уничтожения неизменившихся строк.
// Постнов Никита
// Сохраняем DOM файлов и папок по устойчивому ключу.
function _storagePatchDOM(host, html, sameView) {
  const template = document.createElement('div');
  template.innerHTML = html;

  if (!sameView) {
    host.replaceChildren(...Array.from(template.childNodes));
    return;
  }

  function keyOf(node) {
    return node.getAttribute('data-storage-key') ||
           node.getAttribute('data-file') || '';
  }

  function patch(parent, freshParent) {
    const previous = Array.from(parent.children);
    const next = Array.from(freshParent.children);
    const keyed = new Map();

    for (const node of previous) {
      const key = keyOf(node);
      if (key) keyed.set(key, node);
    }

    const retained = new Set();
    let cursor = parent.firstChild;

    for (let i = 0; i < next.length; i++) {
      const fresh = next[i];
      const key = keyOf(fresh);
      const old = key
        ? keyed.get(key)
        : previous[i] && !keyOf(previous[i])
          ? previous[i] : null;

      let node = fresh;

      if (old && old.tagName === fresh.tagName &&
          (!key || keyOf(old) === key)) {
        if (old.outerHTML === fresh.outerHTML) {
          node = old;
        } else if (old.id === 'storage-drop') {
          patch(old, fresh);
          node = old;
        } else if (old.querySelector('#storage-file-input') &&
                   fresh.querySelector('#storage-file-input')) {
          const buttons = old.querySelectorAll('button');
          const updates = fresh.querySelectorAll('button');
          if (buttons.length === updates.length) {
            buttons.forEach((button, index) => {
              button.disabled = updates[index].disabled;
            });
            node = old;
          }
        } else if (old.id === 'storage-upload-progress') {
          // Постнов Никита
          // Индикатор обновляется через _storagePaintProgress.
          node = old;
        }
      }

      if (node !== cursor) parent.insertBefore(node, cursor);
      retained.add(node);
      cursor = node.nextSibling;
    }

    for (const node of Array.from(parent.childNodes)) {
      if (!retained.has(node)) node.remove();
    }
  }

  patch(host, template);
}

async function loadStorage(){
  var host=document.getElementById('storage-list');
  if(!host) return;
  var source=_storageBackend, path=_storagePath, page=_storageOffset, generation=++_storageLoad;
  // Постнов Никита
  // При обновлении открытой папки оставляем существующий интерфейс.
  var viewKey = JSON.stringify([source,path,page]);
  if(host.dataset.storageView !== viewKey ||
     !host.querySelector('#storage-drop')){
    host.innerHTML=_storageSelector()+'<div style="opacity:.6;padding:16px;">Загружаю…</div>';
  }
  try{
    var q=await _storageJson(_storageApi('quota',source));
    if(generation!==_storageLoad) return;
    if(source==='yandex' && !q.connected){
      host.innerHTML=_storageSelector()+'<div style="padding:16px;opacity:.7;">Яндекс Диск ещё не подключён на сервере.</div>'; return;
    }
    var d=await _storageJson(_storageApi('list',source)+'?path='+encodeURIComponent(path)+(source==='yandex'?'&offset='+page:''));
    if(generation!==_storageLoad) return;
    var h=_storageSelector();
    if(_storageNotice) h+='<div role="status" style="padding:10px 0;font-size:13px;">'+escHtml(_storageNotice)+'</div>';
    h+='<div style="font-size:12px;opacity:.6;margin-bottom:8px;">\u0421\u0432\u043e\u0431\u043e\u0434\u043d\u043e: '+_fmtBytes(q.free_for_upload||0)+'</div>';
    h+='<div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:8px;font-size:13px;">';
    h+='<a href="#" onclick="_storageGo(\'\');return false;" style="color:var(--link);">\ud83c\udfe0</a>';
    if(_storagePath){
      var parts=_storagePath.split('/'); var acc='';
      parts.forEach(function(p,i){
        acc+=(acc?'/':'')+p;
        h+='<span style="opacity:.4;">/</span>';
        if(i===parts.length-1){ h+='<span>'+escHtml(p)+'</span>'; }
        else { h+='<a href="#" onclick="_storageGo(\''+_storageAttr(acc)+'\');return false;" style="color:var(--link);">'+escHtml(p)+'</a>'; }
      });
    }
    h+='</div>';
    if(source==='yandex') h+='<div style="font-size:12px;opacity:.6;margin-bottom:8px;">Файлы в папке NPCore · до 2 ГБ за раз</div>';
    h+='<div style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap;">';
    h+='<button class="sys-btn" onclick="_storageMkdir()">\ud83d\udcc1 \u041f\u0430\u043f\u043a\u0430</button>';
    h+='<button class="sys-btn" '+(_storageBusy?'disabled ':'')+'onclick="document.getElementById(\'storage-file-input\').click()">\u2b06\ufe0f \u0417\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c</button>';
    h+='<input type="file" id="storage-file-input" multiple style="display:none;" onchange="_storageUpload(this.files)">';
    h+='</div>';
    h+='<div id="storage-drop" style="border:1.5px dashed var(--border);border-radius:10px;padding:8px;min-height:60px;">';
    if(!d.dirs.length && !d.files.length){
      h+='<div style="opacity:.5;text-align:center;padding:16px;">\u041f\u0443\u0441\u0442\u043e</div>';
    }
    d.dirs.forEach(function(dir){
      h+='<div class="sys-row" data-storage-key="d:'+encodeURIComponent(dir.rel)+'" style="align-items:center;">'
        +'<a href="#" onclick="_storageGo(\''+_storageAttr(dir.rel)+'\');return false;" style="flex:1;">\ud83d\udcc1 '+escHtml(dir.name)+'</a>'
        +'<button class="icon-btn del" onclick="_storageDel(\''+_storageAttr(dir.rel)+'\',true)">'+_icon('trash')+'</button>'
        +'</div>';
    });
    d.files.forEach(function(f){
      var icon=({image:'\ud83d\uddbc\ufe0f',pdf:'\ud83d\udcc4',text:'\ud83d\udcdd',video:'\ud83c\udfac',audio:'\ud83c\udfb5'})[f.preview]||'\ud83d\udcce';
      var fileDate = _storageFileDate(f, source);
      h+='<div class="sys-row" data-storage-key="f:'+encodeURIComponent(f.rel)+'" style="align-items:center;">'
        +'<a href="#" onclick="_storagePreview(\''+_storageAttr(f.rel)+'\',\''+_storageAttr(f.name)+'\',\''+f.preview+'\');return false;" style="flex:1;">'
        +'<span>'+icon+' '+escHtml(f.name)+'</span>'
        +'<span style="display:block;opacity:.6;font-size:11px;margin-top:4px;">'
        +_fmtBytes(f.size)
        +(fileDate?' · '+escHtml(fileDate):'')
        +'</span></a>'
        +'<button class="sys-btn" '+(_storageBusy?'disabled ':'')+'onclick="_storageMove(\''+_storageAttr(f.rel)+'\',\''+_storageAttr(f.name)+'\')" title="Переместить в другое хранилище">⇄ '+(source==='server'?'На Диск':'На сервер')+'</button>'
        +'<button class="icon-btn del" onclick="_storageDel(\''+_storageAttr(f.rel)+'\',false)">'+_icon('trash')+'</button>'
        +'</div>';
    });
    h+='</div>';
    if(source==='yandex' && (page>0 || d.next_offset!==null)){
      h+='<div style="display:flex;gap:8px;margin-top:12px;">';
      if(page>0) h+='<button class="sys-btn" onclick="_storagePage('+Math.max(0,page-100)+')">← Назад</button>';
      if(d.next_offset!==null && d.next_offset!==undefined) h+='<button class="sys-btn" onclick="_storagePage('+Number(d.next_offset)+')">Дальше →</button>';
      h+='</div>';
    }
    h += '<div id="storage-upload-progress" role="status" aria-live="polite" hidden style="padding:12px;margin:10px 0;border:1px solid var(--border);border-radius:10px;">'
      + '<div data-upload-label style="overflow-wrap:anywhere;font-weight:600;"></div>'
      + '<progress max="100" value="0" style="width:100%;height:14px;margin:10px 0 4px;"></progress>'
      + '<div data-upload-detail style="font-size:12px;opacity:.8;"></div></div>';
    // Постнов Никита
    // Обновляем только изменившиеся элементы текущей папки.
    // Постнов Никита
    // Убираем прежнее предупреждение после успешной загрузки.
    var oldWarning=host.querySelector('[data-storage-error]');
    if(oldWarning) oldWarning.remove();
    _storagePatchDOM(
      host, h,
      host.dataset.storageView === viewKey
    );
    host.dataset.storageView=viewKey;
    _storagePaintProgress();
    var drop=document.getElementById('storage-drop');
    if(drop){
      drop.ondragover=function(e){ e.preventDefault(); drop.style.background='rgba(120,120,255,.08)'; };
      drop.ondragleave=function(){ drop.style.background=''; };
      drop.ondrop=function(e){ e.preventDefault(); drop.style.background=''; if(e.dataTransfer&&e.dataTransfer.files) _storageUpload(e.dataTransfer.files); };
    }
  }catch(e){
    if(generation!==_storageLoad) return;

    // Постнов Никита
    // Сохраняем отображаемые файлы при временном сбое сети.
    var errorText='Ошибка: '+(e.message||String(e));

    if(host.dataset.storageView===viewKey &&
       host.querySelector('#storage-drop')){

      var warning=host.querySelector('[data-storage-error]');

      if(!warning){
        warning=document.createElement('div');
        warning.setAttribute('data-storage-error','');
        warning.setAttribute('role','alert');
        warning.className='sys-row';
        host.prepend(warning);
      }

      warning.textContent=errorText;
    }else{
      host.innerHTML=_storageSelector()+
        '<div class="sys-row">'+escHtml(errorText)+'</div>';
      delete host.dataset.storageView;
    }
  }
}
window._storageGo=function(rel){ _storagePath=rel; _storageOffset=0; loadStorage(); };
window._storagePage=function(offset){ _storageOffset=offset; loadStorage(); };
window._storageMkdir=async function(){
  var source=_storageBackend,path=_storagePath;
  var name=prompt('\u0418\u043c\u044f \u043f\u0430\u043f\u043a\u0438:');
  if(!name) return;
  try{
    var r=await _storageJson(_storageApi('mkdir',source),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path:path,name:name})});
    if(!r.ok){ toast('\u041e\u0448\u0438\u0431\u043a\u0430: '+(r.error||'')); return; }
    loadStorage();
  }catch(e){ toast(e.message||'Сбой сети'); }
};
window._storageUpload=async function(files){
  if(!files||!files.length||_storageBusy) return;
  files=Array.from(files);
  var source=_storageBackend,path=_storagePath; _storageBusy=true;
  try{
  loadStorage();
  for(var i=0;i<files.length;i++){
    if(source==='yandex' && files[i].size>2*1024*1024*1024){toast('Файл больше 2 ГБ: '+files[i].name);continue;}
    var fd=new FormData(); fd.append('file',files[i]);
    toast('\u2b06\ufe0f '+files[i].name);
    try{
      _storageProgress={
        name:files[i].name,source:source,phase:'sending',
        loaded:0,total:files[i].size,percent:0
      };
      _storagePaintProgress();
      var r=await _storageUploadRequest(
        _storageApi('upload',source)+'?path='+encodeURIComponent(path),
        fd,files[i],source
      );
      _storageProgress.phase='done';
      _storagePaintProgress();
      if(r.ok) toast('✓ '+(r.name||files[i].name));
      if(!r.ok){ toast('\u2716 '+files[i].name+': '+(r.error||'')); }
    }catch(e){
      if(_storageProgress)_storageProgress.phase='error';
      _storagePaintProgress();
      toast('✖ '+files[i].name+': '+e.message);
    }
  }
  }finally{
    _storageBusy=false;
    _storageProgress=null;
    loadStorage();
  }
};
window._storageMove=async function(rel,name){
  if(_storageBusy) return;
  var source=_storageBackend, destination=source==='server'?'yandex':'server';
  var label=destination==='yandex'?'Яндекс Диск':'Сервер';
  var folder=prompt('Папка назначения ('+label+').\\nПустое поле — корневая папка:',_storagePaths[destination]||'');
  if(folder===null) return;
  folder=folder.trim();
  if(!confirm('Переместить «'+name+'» → '+label+(folder?' / '+folder:' /')+'?\\nИсходник удалится только после проверки копии.')) return;
  _storageBusy=true;
  _storageNotice='Переношу «'+name+'» → '+label+'…';
  loadStorage();
  try{
    var result=await _storageJson('/api/storage/transfer',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({source:source,path:rel,destination:destination,dest_path:folder})
    });
    if(result.copied) _storagePaths[destination]=folder;
    _storageNotice=result.moved
      ? '✓ «'+name+'» перемещён в '+label+' / '+(result.dest_path||'')
      : '⚠ '+(result.warning||'Копия создана, но удаление исходника не подтверждено');
    toast(result.moved?'✓ Файл перемещён':'⚠ Копия создана; проверьте исходник');
  }catch(e){
    _storageNotice='Ошибка переноса: '+(e.message||String(e))+'. Проверьте папку назначения перед повтором.';
    toast('✖ Перенос не выполнен');
  }finally{
    _storageBusy=false;
    loadStorage();
  }
};
window._storageDel=async function(rel,isDir){
  var source=_storageBackend;
  if(!confirm('\u0423\u0434\u0430\u043b\u0438\u0442\u044c \u00ab'+rel+'\u00bb?')) return;
  try{
    var r=await _storageJson(_storageApi('delete',source)+'?path='+encodeURIComponent(rel),{method:'DELETE'});
    if(!r.ok){ toast('\u041e\u0448\u0438\u0431\u043a\u0430: '+(r.error||'')); return; }
    loadStorage();
  }catch(e){ toast(e.message||'Сбой сети'); }
};


window._storageClosePreview=function(){
  ++_storagePreviewId;
  var ov=document.getElementById('storage-preview-overlay');
  if(ov){ ov.classList.remove('show'); document.getElementById('storage-preview-body').innerHTML=''; }
};
window._storageDownload=function(rel,name,source){
  var url=_storageRawUrl(rel,1,source);
  try{
    var _tg=window.Telegram && window.Telegram.WebApp;
    if(_tg && typeof _tg.downloadFile==='function'){
      _tg.downloadFile({url:url, file_name:name});
      return;
    }
  }catch(e){}
  // fallback: <a download>
  var a=document.createElement('a');
  a.href=url; a.download=name||''; a.target='_blank'; a.rel='noopener';
  document.body.appendChild(a); a.click();
  setTimeout(function(){ document.body.removeChild(a); },100);
};
window._storagePreview=function(rel,name,kind){
  var source=_storageBackend,generation=++_storagePreviewId;
  var ov=document.getElementById('storage-preview-overlay');
  var body=document.getElementById('storage-preview-body');
  var nm=document.getElementById('storage-preview-name');
  var dl=document.getElementById('storage-preview-dl');
  if(!ov||!body) return;
  nm.textContent=name;
  dl.href='#'; dl.onclick=function(){ _storageDownload(rel,name,source); return false; };
  var url=_storageRawUrl(rel,0,source);
  body.innerHTML='<div style="padding:20px;opacity:.6;">\u2026</div>';
  ov.classList.add('show');
  if(kind==='image'){
    body.innerHTML='<div class="zoom-stage" style="position:relative;width:100%;height:78vh;"><img src="'+url+'" style="position:absolute;left:0;top:0;width:100%;height:100%;object-fit:contain;user-select:none;-webkit-user-select:none;"></div>';
    var _zs=body.querySelector('.zoom-stage');
    if(_zs && typeof window._imgZoom==='function') window._imgZoom(_zs,_zs.querySelector('img'));
  } else if(kind==='pdf'){
    body.innerHTML='<iframe src="'+url+'" style="width:100%;height:88vh;border:none;background:#fff;"></iframe>';
  } else if(kind==='video'){
    body.innerHTML='<video src="'+url+'" controls autoplay style="max-width:100%;max-height:88vh;"></video>';
  } else if(kind==='audio'){
    body.innerHTML='<audio src="'+url+'" controls autoplay style="width:100%;padding:20px;"></audio>';
  } else if(kind==='text'){
    fetch(url).then(function(r){
      if(!r.ok) throw new Error('download');
      var len=r.headers.get('content-length');
      if(len && parseInt(len)>512000){ throw new Error('big'); }
      return r.text();
    }).then(function(t){
      if(generation!==_storagePreviewId) return;
      if(t.length>512000) t=t.slice(0,512000)+'\n\u2026';
      body.innerHTML='<pre style="margin:0;padding:14px;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.5;width:100%;overflow:auto;max-height:88vh;">'+escHtml(t)+'</pre>';
    }).catch(function(){
      if(generation!==_storagePreviewId) return;
      body.innerHTML='<div style="padding:24px;text-align:center;opacity:.7;">\u0424\u0430\u0439\u043b \u0431\u043e\u043b\u044c\u0448\u043e\u0439 \u0438\u043b\u0438 \u043d\u0435 \u0442\u0435\u043a\u0441\u0442\u043e\u0432\u044b\u0439.<br><a href="'+_storageRawUrl(rel,1,source)+'" style="color:var(--link);">\u21d3 \u0421\u043a\u0430\u0447\u0430\u0442\u044c</a></div>';
    });
  } else {
    body.innerHTML='<div style="padding:24px;text-align:center;opacity:.75;">\u041f\u0440\u0435\u0434\u043f\u0440\u043e\u0441\u043c\u043e\u0442\u0440 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u0435\u043d<br><br><a href="'+_storageRawUrl(rel,1,source)+'" style="color:var(--link);font-size:15px;">\u21d3 \u0421\u043a\u0430\u0447\u0430\u0442\u044c</a></div>';
  }
};
window.NPLazyModules.register('storage', {storage:loadStorage});
})();
