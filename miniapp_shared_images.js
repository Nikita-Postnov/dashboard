/* Private image attachments for shared-list items. */
(function(){
  const node=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e;};
  const button=(text,fn)=>{const e=node('button',text);e.type='button';e.onclick=fn;return e;};
  const urls=new Map(),urlDigests=new Map();let sequence=0;
  function cleanup(){for(const value of urls.values())URL.revokeObjectURL(value);urls.clear();urlDigests.clear();}
  window.addEventListener('pagehide',cleanup);
  async function json(url,options){const response=await fetch(url,options);let data;try{data=await response.json();}catch(_){throw Error('Сервер вернул HTTP '+response.status+'. Повторить попытку.');}if(!response.ok||!data.ok){const error=Error(data.detail||data.error||'Не удалось выполнить действие');error.status=response.status;throw error;}return data;}
  const path=(lid,iid,aid)=>'/api/shared/'+lid+'/items/'+iid+'/images'+(aid?'/'+aid:'');
  async function refreshShared(lid){if(window._shOpen===lid&&typeof window._shLoadList==='function')await window._shLoadList(true);}
  async function bytes(url){const r=await fetch(url);if(!r.ok)throw Error('Изображение недоступно (HTTP '+r.status+')');return URL.createObjectURL(await r.blob());}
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
      const body=new FormData();body.append('file',intent.file);busy=true;lock();error.textContent='Загружаю изображение…';
      try{await json(path(lid,iid),{method:'POST',headers:{'X-NPCore-Image-Request':intent.token},body});intent=null;wrap.remove();await refreshShared(lid);}
      catch(failure){if(failure.status>=400&&failure.status<500)intent=null;error.textContent=failure.message+' В случае потери ответа повторить загрузку.';}
      finally{busy=false;lock();}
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
      busy=true;save.disabled=close.disabled=file.disabled=true;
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
        busy=false;save.disabled=close.disabled=file.disabled=false;
      }
    });
    box.append(node('h2','Заменить изображение'),
      node('p','Исходный пункт останется на месте. JPG, PNG, WEBP или GIF до 10 МБ.'),
      file,error,save,close);
    wrap.append(box);
    document.body.append(wrap);
  }
  async function hydrate(box,detail,ticket){
    const panels=new Map();
    box.querySelectorAll('[data-sh-image-item]').forEach(row=>{
      const iid=Number(row.dataset.shImageItem),host=row.closest('.sh-shop-entry,.sh-task-entry');
      if(!host)return;
      let panel=host.querySelector(':scope > .sh-images');
      if(!panel){panel=node('div');panel.className='sh-images';host.append(panel);}
      let add=panel.querySelector(':scope > .sh-photo-add');
      if(!add){add=button('📷 Фото',()=>upload(detail.id,iid,panel._images?.length||0));add.className='sh-photo-add';panel.prepend(add);}
      panels.set(String(iid),{panel,add});
    });
    if(!panels.size)return;
    try{
      const data=await json('/api/shared/'+detail.id+'/images');
      if(ticket!==sequence||!box.isConnected)return;
      if(!data.items||typeof data.items!=='object')throw Error('Не удалось получить список изображений');
      box.querySelectorAll(':scope > [data-sh-images-error]').forEach(message=>message.remove());
      for(const[iid,{panel,add}]of panels){
        if(ticket!==sequence||!panel.isConnected)return;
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
              if(ticket!==sequence||!panel.isConnected){URL.revokeObjectURL(loaded);return;}
              if(url)URL.revokeObjectURL(url);
              url=loaded;urls.set(key,url);urlDigests.set(key,digest);
            }
            img.src=url;
          }catch(error){complete=false;preview.textContent='Фото недоступно';preview.disabled=true;}
        }
        if(ticket!==sequence||!panel.isConnected)return;
        panel._images=images;
        panel._imagesSignature=complete?signature:null;
        const caption=images.length?'📷 '+images.length+' фото':'📷 Фото';
        if(add.textContent!==caption)add.textContent=caption;
        if(add.disabled!==(images.length>=4))add.disabled=images.length>=4;
        // Keep the add control mounted and replace only changed thumbnail rows.
        for(const child of Array.from(panel.children))if(child!==add)child.remove();
        if(groups.length)panel.append(...groups);
      }
    }catch(error){
      if(ticket!==sequence||!Array.from(panels.values()).some(({panel})=>panel.isConnected))return;
      if(error.status===401||error.status===403){
        cleanup();
        for(const {panel,add}of panels.values()){
          for(const child of Array.from(panel.children))if(child!==add)child.remove();
          panel._images=[];panel._imagesSignature=null;add.disabled=true;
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
    const active=prepared&&prepared.lid===lid;
    indicator.textContent=active?(prepared.itemId?'Загрузка не завершена: ':'Выбрано фото: ')+prepared.file.name:'';
    button.textContent=active&&prepared.itemId?'↻':'📎';
    button.setAttribute('aria-label',active&&prepared.itemId?'Повторить загрузку фото':'Прикрепить фото к новому пункту');
    clear.hidden=!active;
  }
  function newPhotoToken(){
    const bytes=new Uint8Array(16);crypto.getRandomValues(bytes);
    return Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
  }
  function clearNewPhoto(){if(prepared?.busy)return;prepared=null;syncNewPhoto(window._shOpen);}
  function checkFile(file){
    if(!file||!file.size||file.size>10*1024*1024){toast('Изображение должно быть размером до 10 МБ');return false;}
    if(!['image/jpeg','image/png','image/webp','image/gif'].includes(file.type)){toast('Выбери JPG, PNG, WEBP или GIF');return false;}
    return true;
  }
  function chooseNewPhoto(){
    const lid=window._shOpen;
    if(!lid)return;
    if(prepared?.lid===lid&&prepared.itemId){void retryNewPhoto(true);return;}
    const chooser=node('input');chooser.type='file';chooser.accept='image/jpeg,image/png,image/webp,image/gif';
    chooser.setAttribute('aria-label','Выбрать фото для нового пункта');
    chooser.style.cssText='position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
    chooser.onchange=()=>{
      const file=chooser.files?.[0];chooser.remove();
      if(file&&checkFile(file)){prepared={lid,file,token:newPhotoToken(),itemId:null,busy:false};syncNewPhoto(lid);}
    };
    document.body.append(chooser);chooser.click();
  }
  function hasNewPhoto(lid){return!!(prepared&&prepared.lid===lid&&!prepared.itemId);}
  function beforeCreate(lid,text){
    if(!hasNewPhoto(lid))return true;
    if(text.includes(',')){toast('Чтобы прикрепить фото, создай один пункт без запятых');return false;}
    if(navigator.onLine===false){toast('Для загрузки фото нужно подключение к интернету');return false;}
    return true;
  }
  async function retryNewPhoto(refresh){
    const active=prepared;
    if(!active?.itemId||active.busy)return false;
    active.busy=true;syncNewPhoto(active.lid);
    const body=new FormData();body.append('file',active.file);
    try{
      await json(path(active.lid,active.itemId),{method:'POST',headers:{'X-NPCore-Image-Request':active.token},body});
      if(prepared===active)prepared=null;
      toast('📷 Фото прикреплено');
      if(refresh)await refreshShared(active.lid);
      return true;
    }catch(error){
      if(error.status>=400&&error.status<500)active.token=newPhotoToken();
      toast('Фото не загрузилось: '+error.message+'. Нажми ↻ для повторной попытки');
      return false;
    }finally{active.busy=false;syncNewPhoto(window._shOpen);}
  }
  async function afterCreate(lid,data){
    if(!hasNewPhoto(lid))return;
    if(!Array.isArray(data.ids)||data.ids.length!==1){
      toast('Пункт создан; фото прикрепи кнопкой 📷 под нужным пунктом');
      prepared=null;syncNewPhoto(lid);return;
    }
    prepared.itemId=data.ids[0];
    await retryNewPhoto(false);
  }
  function queuedNewPhoto(lid){
    if(!hasNewPhoto(lid))return;
    prepared=null;syncNewPhoto(lid);
    toast('Пункт ждёт отправки. Фото можно добавить к нему после подключения');
  }
  window.NPSharedImages={chooseNewPhoto,clearNewPhoto,beforeCreate,hasNewPhoto,afterCreate,queuedNewPhoto};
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
