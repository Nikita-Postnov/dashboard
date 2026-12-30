/* Private photo and file attachments for shared-list items. */
(function(){
  const node=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
  const button=(text,fn)=>{const e=node('button',text);e.type='button';e.onclick=fn;return e;};
  const urls=new Map(),urlDigests=new Map();let sequence=0,pendingUploads=0;
  const fileExtensions="pdf doc docx xls xlsx ppt pptx odt ods odp rtf txt csv tsv json zip rar 7z mp3 m4a ogg wav flac mp4 mov webm".split(" ");
  const fileAccept=fileExtensions.map(ext=>"."+ext).join(",");
  const photoAccept="image/jpeg,image/png,image/webp,image/gif";
  const filePath=(lid,iid,aid)=>"/api/shared/"+lid+"/items/"+iid+"/files"+(aid?"/"+aid:"");
  const kind=file=>fileExtensions.includes(String(file?.name||"").split(".").pop().toLowerCase())?"file":photoAccept.split(",").includes(file?.type)||/\.(?:jpe?g|png|webp|gif)$/i.test(file?.name||"")?"photo":null;
  const actor=()=>Number(window.Telegram?.WebApp?.initDataUnsafe?.user?.id||window.NPCoreAndroidUid)||0;
  function cleanup(){for(const value of urls.values())URL.revokeObjectURL(value);urls.clear();urlDigests.clear();}
  window.addEventListener('pagehide',cleanup);
  async function json(url,options){const response=await fetch(url,{cache:'no-store',...options});let data;try{data=await response.json();}catch(_){throw Error('Сервер вернул HTTP '+response.status+'. Повторить попытку.');}if(!response.ok||!data.ok){const error=Error(data.detail||data.error||'Не удалось выполнить действие');error.status=response.status;throw error;}return data;}
  const path=(lid,iid,aid)=>'/api/shared/'+lid+'/items/'+iid+'/images'+(aid?'/'+aid:'');
  async function refreshShared(lid){if(window._shOpen===lid&&typeof window._shLoadList==='function')await window._shLoadList(true);}
  async function bytes(url){const r=await fetch(url);if(!r.ok)throw Error('Вложение недоступно (HTTP '+r.status+')');return URL.createObjectURL(await r.blob());}
  async function open(lid,iid,images,index,control){
    // НП: Загружаем изображения параллельно, а не последовательно.
    // НП: Обновление общего списка не должно отменять открытие фотографии.
    if(control.disabled)return;
    control.disabled=true;
    const full=[];
    try{
      const loaded=await Promise.all(images.map(async image=>({
        url:await bytes(path(lid,iid,image.id)),
        name:image.name
      })));
      full.push(...loaded);

      if(typeof window.openAttachLightbox!=='function'){
        throw Error('Просмотр изображений недоступен');
      }

      window.openAttachLightbox(
        full[index].url,
        full[index].name,
        full,
        index
      );

      const viewer=document.getElementById('attach-lightbox');
      if(!viewer)throw Error('Не удалось открыть фотографию');

      // НП: Освобождаем blob-адреса после закрытия просмотрщика.
      const release=()=>{
        full.forEach(image=>URL.revokeObjectURL(image.url));
      };
      const observer=new MutationObserver(()=>{
        if(!viewer.isConnected){
          observer.disconnect();
          release();
        }
      });
      observer.observe(document.body,{childList:true,subtree:true});
    }catch(error){
      full.forEach(image=>URL.revokeObjectURL(image.url));
      toast(error.message);
    }finally{
      control.disabled=false;
    }
  }
  function upload(lid,iid,existing){
    if(document.getElementById('shared-image-sheet'))return;
    const wrap=node('div');wrap.id='shared-image-sheet';wrap.className='workspace-sheet';const box=node('div');box.className='workspace-sheet-box';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','Изображение пункта списка');
    const file=node('input');file.type='file';file.accept='image/jpeg,image/png,image/webp,image/gif';file.setAttribute('aria-label','Выбрать изображение');
    const error=node('p');error.setAttribute('role','status');let busy=false,intent=null;
    function lock(){file.disabled=busy||!!intent;save.disabled=close.disabled=busy;save.textContent=intent?'Повторить загрузку':'Загрузить';}
    const close=button('Закрыть',()=>{if(!busy)wrap.remove();});
    const save=button('Загрузить',async()=>{if(busy)return;const chosen=intent?.file||file.files?.[0];if(!chosen){error.textContent='Выбрать изображение';return;}if(!chosen.size||chosen.size>10*1024*1024){error.textContent='Изображение до 10 МБ';return;}if(existing>=4){error.textContent='К пункту можно прикрепить до четырёх изображений';return;}
      if(!intent){const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);intent={file:chosen,token:Array.from(bytes,v=>v.toString(16).padStart(2,'0')).join('')};}
      const body=new FormData();body.append('file',intent.file);busy=true;pendingUploads++;lock();error.textContent='Загружаю изображение…';
      try{await json(path(lid,iid),{method:'POST',headers:{'X-NPCore-Image-Request':intent.token},body});intent=null;wrap.remove();await refreshShared(lid);}
      catch(failure){if(failure.status>=400&&failure.status<500)intent=null;error.textContent=failure.message+' В случае потери ответа повторить загрузку.';}
      finally{pendingUploads--;busy=false;lock();}
    });
    box.append(node('h2','Изображение пункта'),node('p','JPG, PNG, WEBP или GIF · до 10 МБ. До четырёх изображений к пункту.'),file,error,save,close);wrap.append(box);document.body.append(wrap);
  }
  function replaceImage(lid,iid,image){
    if(document.getElementById('shared-image-replace-sheet'))return;
    if(!/^[a-f0-9]{64}$/.test(image.digest||'')){
      toast('Обнови список, чтобы заменить изображение');
      return;
    }
    const wrap=node('div');
    wrap.id='shared-image-replace-sheet';
    wrap.className='workspace-sheet';
    const box=node('div');
    box.className='workspace-sheet-box';
    box.setAttribute('role','dialog');
    box.setAttribute('aria-modal','true');
    box.setAttribute('aria-label','Заменить изображение');
    const file=node('input');
    file.type='file';
    file.accept='image/jpeg,image/png,image/webp,image/gif';
    file.setAttribute('aria-label','Выбрать новое изображение');
    const error=node('p');
    error.setAttribute('role','status');
    let busy=false;
    const close=button('Отмена',()=>{if(!busy)wrap.remove();});
    const save=button('Заменить',async()=>{
      if(busy)return;
      const chosen=file.files?.[0];
      if(!chosen||!chosen.size||chosen.size>10*1024*1024){
        error.textContent='Выбери изображение до 10 МБ';return;
      }
      const body=new FormData();
      body.append('file',chosen);
      busy=true;pendingUploads++;save.disabled=close.disabled=file.disabled=true;
      error.textContent='Сохраняю новое изображение…';
      try{
        await json(path(lid,iid,image.id),{
          method:'PUT',
          headers:{'X-NPCore-Image-Expected-Digest':image.digest},
          body
        });
        const key=lid+':'+image.id;
        if(urls.has(key)){URL.revokeObjectURL(urls.get(key));urls.delete(key);urlDigests.delete(key);}
        wrap.remove();
        await refreshShared(lid);
      }catch(failure){
        error.textContent=failure.message+
          (failure.status===409?' Обнови список перед повторной попыткой.':'');
      }finally{
        pendingUploads--;busy=false;save.disabled=close.disabled=file.disabled=false;
      }
    });
    box.append(node('h2','Заменить изображение'),
      node('p','Исходный пункт останется на месте. JPG, PNG, WEBP или GIF до 10 МБ.'),
      file,error,save,close);
    wrap.append(box);
    document.body.append(wrap);
  }
  async function downloadDocument(lid,iid,file,control){
    if(control.disabled)return;
    control.disabled=true;const owner=actor();
    let url=null;
    try{
      const tg=window.Telegram?.WebApp,native=/\bNPCoreAndroidFiles\/1\b/.test(navigator.userAgent||'');
      // NPCore APK downloads HTTPS with its own verified session cookie,
      // avoiding the 8 MiB limit of its Blob transfer bridge.
      if(native&&typeof tg?.downloadFile==='function'){
        tg.downloadFile({url:new URL(filePath(lid,iid,file.id),location.origin).href,file_name:file.name},ok=>{if(ok===false)toast('Не удалось сохранить файл');});return;
      }
      if(['android','ios'].includes(tg?.platform)){
        const ticket=await json(filePath(lid,iid,file.id)+'/download-ticket',{method:'POST'});
        if(actor()!==owner)return;
        if(!/^\/miniapp\/shared-file-download\/[A-Za-z0-9_-]{43}$/.test(ticket.path||''))throw Error('Не удалось подготовить безопасную ссылку');
        const href=new URL(ticket.path,location.origin).href;
        if(typeof tg.downloadFile==='function'){try{tg.downloadFile({url:href,file_name:file.name},ok=>{if(ok===false)toast('Скачивание отменено');});return;}catch(_){}}
        if(typeof tg.openLink==='function'){tg.openLink(href);return;}
        throw Error('Скачивание недоступно в этом клиенте');
      }
      url=await bytes(filePath(lid,iid,file.id));
      if(actor()!==owner){URL.revokeObjectURL(url);url=null;return;}
      const a=node('a');a.href=url;a.download=file.name;a.rel='noopener';document.body.append(a);a.click();a.remove();
      const saved=url;setTimeout(()=>URL.revokeObjectURL(saved),1000);url=null;
    }catch(error){toast(error.message||'Не удалось скачать файл');}
    finally{if(url)URL.revokeObjectURL(url);control.disabled=false;}
  }
  function uploadDocument(lid,iid,existing){
    if(document.getElementById('shared-file-sheet'))return;
    const wrap=node('div');wrap.id='shared-file-sheet';wrap.className='workspace-sheet';
    const box=node('div');box.className='workspace-sheet-box';box.setAttribute('role','dialog');box.setAttribute('aria-modal','true');box.setAttribute('aria-label','Файл пункта списка');
    const input=node('input');input.type='file';input.accept=fileAccept;input.setAttribute('aria-label','Выбрать файл');
    const error=node('p');error.setAttribute('role','status');let busy=false,intent=null;const owner=actor();
    function lock(){input.disabled=busy||!!intent;save.disabled=close.disabled=busy;save.textContent=intent?'Повторить загрузку':'Загрузить';}
    const close=button('Закрыть',()=>{if(!busy&&(!intent||confirm('Загрузка не подтверждена. Закрыть выбор файла?')))wrap.remove();});
    const save=button('Загрузить',async()=>{
      if(busy||actor()!==owner)return;
      const chosen=intent?.file||input.files?.[0];
      if(!chosen||kind(chosen)!=='file'||!chosen.size||chosen.size>10*1024*1024){error.textContent='Выбрать поддерживаемый файл до 10 МБ';return;}
      if(existing>=4){error.textContent='К пункту можно прикрепить до четырёх файлов, не считая фото';return;}
      if(!intent)intent={file:chosen,token:newPhotoToken()};
      const body=new FormData();body.append('file',intent.file);busy=true;pendingUploads++;lock();error.textContent='Загружаю файл…';
      try{await json(filePath(lid,iid),{method:'POST',headers:{'X-NPCore-File-Request':intent.token},body});intent=null;wrap.remove();await refreshShared(lid);}
      catch(failure){if(failure.status>=400&&failure.status<500)intent=null;error.textContent=failure.message+' В случае потери ответа повторить загрузку.';}
      finally{pendingUploads--;busy=false;lock();}
    });
    box.append(node('h2','Файл пункта'),node('p','PDF, офисные документы, текст, архивы, аудио и видео · до 10 МБ. До четырёх файлов к пункту, не считая фото.'),input,error,save,close);
    wrap.append(box);document.body.append(wrap);
  }
  function renderDocuments(panel,add,lid,iid,files){
    const signature=JSON.stringify(files);
    if(panel._filesSignature===signature)return;
    panel._files=files;panel._filesSignature=signature;
    add.textContent=files.length?'📎 Файлы '+files.length:'📎 Файлы';add.disabled=files.length>=4;
    for(const child of Array.from(panel.children))if(child!==add)child.remove();
    for(const file of files){
      const row=node('div');row.className='sh-file-cell';
      const download=button('⬇ '+file.name,()=>downloadDocument(lid,iid,file,download));download.className='sh-file-download';download.setAttribute('aria-label','Скачать файл '+file.name);
      const size=node('span',file.size>=1048576?(file.size/1048576).toFixed(1)+' МБ':Math.max(1,Math.ceil(file.size/1024))+' КБ');size.className='sh-file-size';
      const remove=button('×',async()=>{if(!confirm('Удалить файл «'+file.name+'»?'))return;remove.disabled=true;try{await json(filePath(lid,iid,file.id),{method:'DELETE'});await refreshShared(lid);}catch(error){toast(error.message);remove.disabled=false;}});
      remove.className='icon-btn del';remove.setAttribute('aria-label','Удалить файл '+file.name);row.append(download,size,remove);panel.append(row);
    }
  }
  async function hydrate(box,detail,ticket){
    const panels=new Map(),owner=actor();
    box.querySelectorAll('[data-sh-image-item]').forEach(row=>{
      const iid=Number(row.dataset.shImageItem),host=row.closest('.sh-shop-entry,.sh-task-entry');
      if(!host)return;
      let panel=host.querySelector(':scope > .sh-images');
      if(!panel){panel=node('div');panel.className='sh-images';host.append(panel);}
      let add=panel.querySelector(':scope > .sh-photo-add');
      if(!add){add=button('📷 Фото',()=>upload(detail.id,iid,panel._images?.length||0));add.className='sh-photo-add';panel.prepend(add);}
      let docs=panel.querySelector(':scope > .sh-files');
      if(!docs){docs=node('div');docs.className='sh-files';panel.append(docs);}
      let fileAdd=docs.querySelector(':scope > .sh-file-add');
      if(!fileAdd){fileAdd=button('📎 Файлы',()=>uploadDocument(detail.id,iid,docs._files?.length||0));fileAdd.className='sh-file-add';docs.prepend(fileAdd);}
      panels.set(String(iid),{panel,add,docs,fileAdd});
    });
    if(!panels.size)return;
    try{
      const data=await json('/api/shared/'+detail.id+'/images');
      if(ticket!==sequence||!box.isConnected||actor()!==owner)return;
      if(!data.items||typeof data.items!=='object')throw Error('Не удалось получить список изображений');
      box.querySelectorAll(':scope > [data-sh-images-error]').forEach(message=>message.remove());
      for(const[iid,{panel,add,docs,fileAdd}]of panels){
        if(ticket!==sequence||!panel.isConnected||actor()!==owner)return;
        renderDocuments(docs,fileAdd,detail.id,iid,Array.isArray(data.files?.[iid])?data.files[iid]:[]);
        const images=data.items[iid]||[];
        const signature=JSON.stringify(images);
        if(panel._imagesSignature===signature)continue;
        // Keep the mounted photo controls and thumbnails until changed data
        // has been prepared; an unchanged list never remounts its images.
        const groups=[];
        let complete=true;
        for(let index=0;index<images.length;index++){
          const image=images[index],group=node('div');group.className='sh-image-cell';
          const preview=button('',()=>open(detail.id,iid,images,index,preview));preview.className='sh-image-preview';preview.setAttribute('aria-label','Открыть изображение '+image.name);
          const img=node('img');img.alt=image.name;img.loading='lazy';preview.append(img);group.append(preview);
          const replace=button('↻',()=>replaceImage(detail.id,iid,image));
          replace.className='icon-btn';
          replace.setAttribute('aria-label','Заменить изображение '+image.name);
          group.append(replace);
          const remove=button('×',async()=>{if(!confirm('Удалить изображение «'+image.name+'»?'))return;remove.disabled=true;try{await json(path(detail.id,iid,image.id),{method:'DELETE'});await refreshShared(detail.id);}catch(error){toast(error.message);remove.disabled=false;}});
          remove.className='icon-btn del';remove.setAttribute('aria-label','Удалить изображение '+image.name);group.append(remove);
          groups.push(group);
          const key=detail.id+':'+image.id,digest=String(image.digest||'');
          try{
            let url=urls.get(key);
            if(!url||urlDigests.get(key)!==digest){
              const loaded=await bytes(path(detail.id,iid,image.id)+'?thumb=true');
              if(ticket!==sequence||!panel.isConnected||actor()!==owner){URL.revokeObjectURL(loaded);return;}
              if(url)URL.revokeObjectURL(url);
              url=loaded;urls.set(key,url);urlDigests.set(key,digest);
            }
            img.src=url;
          }catch(error){complete=false;preview.textContent='Фото недоступно';preview.disabled=true;}
        }
        if(ticket!==sequence||!panel.isConnected||actor()!==owner)return;
        panel._images=images;
        panel._imagesSignature=complete?signature:null;
        const caption=images.length?'📷 '+images.length+' фото':'📷 Фото';
        if(add.textContent!==caption)add.textContent=caption;
        if(add.disabled!==(images.length>=4))add.disabled=images.length>=4;
        // Keep the add control mounted and replace only changed thumbnail rows.
        for(const child of Array.from(panel.children))if(child!==add&&child!==docs)child.remove();
        if(groups.length)panel.append(...groups);
      }
    }catch(error){
      if(ticket!==sequence||actor()!==owner||!Array.from(panels.values()).some(({panel})=>panel.isConnected))return;
      if(error.status===401||error.status===403){
        cleanup();
        for(const {panel,add,docs,fileAdd}of panels.values()){
          for(const child of Array.from(panel.children))if(child!==add&&child!==docs)child.remove();
          panel._images=[];panel._imagesSignature=null;add.disabled=true;
          renderDocuments(docs,fileAdd,detail.id,null,[]);docs._filesSignature=null;fileAdd.disabled=true;
        }
      }
      let message=box.querySelector(':scope > [data-sh-images-error]');
      if(!message){message=node('p');message.setAttribute('role','status');message.setAttribute('data-sh-images-error','');box.append(message);}
      if(message.textContent!==error.message)message.textContent=error.message;
    }
  }
  let prepared=null;
  function syncNewPhoto(lid){
    const indicator=document.getElementById('sh-new-photo-status');
    const button=document.getElementById('sh-add-photo');
    const clear=document.getElementById('sh-add-photo-clear');
    if(!indicator||!button||!clear)return;
    const active=prepared&&prepared.owner===actor()&&prepared.lid===lid;
    indicator.textContent=active?(prepared.itemId?'Загрузка не завершена: ':'Выбрано вложение: ')+prepared.file.name:'';
    button.textContent=active&&prepared.itemId?'↻':'📎';
    button.setAttribute('aria-label',active&&prepared.itemId?'Повторить загрузку вложения':'Прикрепить фото или файл к новому пункту');
    clear.hidden=!active;
  }
  function newPhotoToken(){
    const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);
    return Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
  }
  function clearNewPhoto(){if(prepared?.busy)return;prepared=null;syncNewPhoto(window._shOpen);}
  function checkFile(file){
    if(!file||!file.size||file.size>10*1024*1024){toast('Вложение должно быть размером до 10 МБ');return false;}
    if(!kind(file)){toast('Выбери фото или поддерживаемый файл');return false;}
    return true;
  }
  function chooseNewPhoto(){
    const lid=window._shOpen,owner=actor();
    if(!lid)return;
    if(prepared?.busy||pendingUploads>0){toast('Дождись завершения загрузки');return;}
    if(prepared?.owner===actor()&&prepared?.lid===lid&&prepared.itemId){void retryNewPhoto(true);return;}
    if(prepared?.owner===actor()&&prepared?.lid!==lid&&!confirm('В другом списке выбрано вложение. Заменить его новым?'))return;
    const chooser=node('input');chooser.type='file';chooser.accept=photoAccept+','+fileAccept;
    chooser.setAttribute('aria-label','Выбрать фото или файл для нового пункта');
    chooser.style.cssText='position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
    chooser.onchange=()=>{
      const file=chooser.files?.[0];chooser.remove();
      if(file&&actor()===owner&&checkFile(file)){prepared={lid,file,kind:kind(file),owner,token:newPhotoToken(),itemId:null,busy:false};syncNewPhoto(lid);}
    };
    document.body.append(chooser);chooser.click();
  }
  function hasNewPhoto(lid){return!!(prepared&&prepared.owner===actor()&&prepared.lid===lid&&!prepared.itemId);}
  function beforeCreate(lid,text){
    if(!hasNewPhoto(lid))return true;
    if(text.includes(',')){toast('Чтобы прикрепить вложение, создай один пункт без запятых');return false;}
    if(navigator.onLine===false){toast('Для загрузки вложения нужно подключение к интернету');return false;}
    return true;
  }
  async function retryNewPhoto(refresh){
    const active=prepared;
    if(!active?.itemId||active.busy||active.owner!==actor())return false;
    active.busy=true;syncNewPhoto(active.lid);
    const body=new FormData();body.append('file',active.file);
    try{
      const documentFile=active.kind==='file';
      await json(documentFile?filePath(active.lid,active.itemId):path(active.lid,active.itemId),{method:'POST',headers:{[documentFile?'X-NPCore-File-Request':'X-NPCore-Image-Request']:active.token},body});
      if(prepared===active)prepared=null;
      toast('📎 Вложение прикреплено');
      if(refresh)await refreshShared(active.lid);
      return true;
    }catch(error){
      if(error.status>=400&&error.status<500)active.token=newPhotoToken();
      toast('Вложение не загрузилось: '+error.message+'. Нажми ↻ для повторной попытки');
      return false;
    }finally{active.busy=false;syncNewPhoto(window._shOpen);}
  }
  async function afterCreate(lid,data){
    if(!hasNewPhoto(lid))return;
    if(!Array.isArray(data.ids)||data.ids.length!==1){
      toast('Пункт создан; прикрепи вложение кнопкой «Фото» или «Файлы» под нужным пунктом');
      prepared=null;syncNewPhoto(lid);return;
    }
    prepared.itemId=data.ids[0];
    await retryNewPhoto(false);
  }
  function queuedNewPhoto(lid){
    if(!hasNewPhoto(lid))return;
    prepared=null;syncNewPhoto(lid);
    toast('Пункт ждёт отправки. Вложение можно добавить к нему после подключения');
  }
  window.NPSharedImages={chooseNewPhoto,clearNewPhoto,beforeCreate,hasNewPhoto,afterCreate,queuedNewPhoto,
    isBusy:()=>pendingUploads>0||!!prepared?.busy,hasPrepared:()=>!!(prepared&&prepared.owner===actor())||!!document.querySelector('#shared-image-sheet input[type=file]')?.files?.length||!!document.querySelector('#shared-file-sheet input[type=file]')?.files?.length};
  const original=window._shRenderList;
  if(typeof original!=='function')throw Error('Не удалось подключить фото к общим спискам');
  window._shRenderList=function(box,detail,people){
    const result=original(box,detail,people);
    const ticket=++sequence;
    syncNewPhoto(detail.id);
    hydrate(box,detail,ticket);
    return result;
  };
})();
