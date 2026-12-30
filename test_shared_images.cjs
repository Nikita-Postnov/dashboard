const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const source=fs.readFileSync(__dirname+'/miniapp_shared_images.js','utf8');
const tick=async()=>{for(let n=0;n<30;n++)await new Promise(r=>setImmediate(r));};
function fixture(images=[{id:'a'.repeat(32),name:'<img src=x onerror=evil()> фото.png'}],incremental=false,documents=[]){const dom=new JSDOM('<div id="shared-list"></div>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window,requests=[],viewers=[];let lost=false,refreshes=0;w.Response=Response;w.toast=()=>{};w.confirm=()=>true;w.URL.createObjectURL=()=> 'blob:test';w.URL.revokeObjectURL=()=>{};w._shOpen=1;w._shLoadList=async()=>{refreshes++;};w.openAttachLightbox=(...args)=>{viewers.push(args);const viewer=w.document.createElement('div');viewer.id='attach-lightbox';w.document.body.append(viewer);};if(incremental){const a=html.indexOf('function _shPatchList(box, html, sameList) {'),b=html.indexOf('\nfunction _shRenderList(',a);w.eval(html.slice(a,b));}w._shRenderList=(box,detail)=>{const markup=detail.kind==='shop'?'<div class="sh-shop-entry"><div class="shop-item" data-sh-image-item="7"></div><div class="sh-quantity-controls"></div></div>':'<div class="sh-task-entry"><div class="shop-item" data-sh-image-item="7"></div></div>';if(incremental)w._shPatchList(box,'<div class="sh-head">List</div>'+markup,!!box.querySelector('.sh-head'));else box.innerHTML=markup;};w.fetch=async(url,opt={})=>{requests.push({url,opt});if(url.endsWith('/download-ticket'))return new Response(JSON.stringify({ok:true,path:'/miniapp/shared-file-download/'+'t'.repeat(43)}));if(opt.method==='POST'||opt.method==='PUT'){if(lost){lost=false;throw new w.TypeError('Reply lost');}return new Response('{"ok":true}');}if(url.endsWith('/images'))return new Response(JSON.stringify({ok:true,items:{7:images},files:{7:documents}}));return new Response('bytes',{headers:{'Content-Type':'image/png'}});};w.eval(source);return{w,requests,viewers,lose:()=>lost=true,refreshCount:()=>refreshes,box:w.document.getElementById('shared-list'),btn:t=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===t),close:()=>w.close()};}
test('shared previews use private fetch, escaped names and a separate full-image gallery',async()=>{const f=fixture();try{f.w._shRenderList(f.box,{id:1},null);await tick();assert.equal(f.box.querySelectorAll('img').length,1);assert.equal(f.box.querySelector('img').src,'blob:test');assert.equal(f.box.querySelectorAll('script').length,0);assert.ok(f.requests.some(r=>r.url.endsWith('?thumb=true')));f.box.querySelector('.sh-image-preview').click();await tick();assert.equal(f.viewers.length,1);assert.ok(f.requests.some(r=>r.url.endsWith('a'.repeat(32))));}finally{f.close();}});
test('a lost upload response keeps the file and retries the same nonce; no mark or create request occurs',async()=>{const f=fixture();try{f.w._shRenderList(f.box,{id:1},null);await tick();f.box.querySelector('.sh-photo-add').click();const file=f.w.document.querySelector('#shared-image-sheet input');Object.defineProperty(file,'files',{value:[new f.w.File(['picture'],'photo.png',{type:'image/png'})]});f.lose();f.btn('Загрузить').click();await tick();assert.ok(f.w.document.getElementById('shared-image-sheet'));assert.equal(file.disabled,true);const first=f.requests.find(r=>r.opt.method==='POST');f.btn('Повторить загрузку').click();await tick();const posts=f.requests.filter(r=>r.opt.method==='POST');assert.equal(posts.length,2);assert.equal(posts[1].opt.headers['X-NPCore-Image-Request'],first.opt.headers['X-NPCore-Image-Request']);assert.equal(f.w.document.getElementById('shared-image-sheet'),null);assert.ok(posts.every(r=>r.url==='/api/shared/1/items/7/images'));}finally{f.close();}});

const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
test('shared purchase and task creation expose a photo picker before saving',()=>{
 assert.match(html,/id="sh-add-photo" onclick="NPSharedImages\.chooseNewPhoto\(\)"/);
 assert.match(html,/window\.NPSharedImages\.beforeCreate\(listId,v\)/);
 assert.match(html,/window\.NPSharedImages\.afterCreate\(listId,d\)/);
 assert.match(html,/<label for="sh-add-in">/);
 assert.match(html,/d\.kind==='todo'\?'Что сделать':'Что купить'/);
 assert.match(html,/id="sh-add-in"[^>]*placeholder="Пункт"/);
 assert.match(html,/data-sh-image-item/);
});
for(const kind of ['shop','todo']){
 test('photo selected before creating '+kind+' is uploaded to the returned item ID',async()=>{
  const f=fixture();
  try{
   f.w._shRenderList(f.box,{id:1,kind},null);await tick();
   f.w.NPSharedImages.chooseNewPhoto();
   const chooser=f.w.document.querySelector('input[type="file"]');
   assert.ok(chooser,'Native photo picker must exist');
   Object.defineProperty(chooser,'files',{value:[new f.w.File(['picture'],'item.png',{type:'image/png'})]});
   chooser.dispatchEvent(new f.w.Event('change'));
   assert.equal(f.w.NPSharedImages.hasNewPhoto(1),true);
   assert.equal(f.w.NPSharedImages.beforeCreate(1,'milk, bread'),false);
   assert.equal(f.w.NPSharedImages.beforeCreate(1,'milk'),true);
   await f.w.NPSharedImages.afterCreate(1,{ok:true,ids:[71]});
   const uploads=f.requests.filter(r=>r.opt.method==='POST');
   assert.equal(uploads.length,1);
   assert.equal(uploads[0].url,'/api/shared/1/items/71/images');
   assert.match(uploads[0].opt.headers['X-NPCore-Image-Request'],/^[a-f0-9]{32}$/);
   assert.equal(f.w.NPSharedImages.hasNewPhoto(1),false);
  }finally{f.close();}
 });
}
test('failed photo upload retains target item and nonce for retry without creating another item',async()=>{
 const f=fixture();
 try{
  f.w._shRenderList(f.box,{id:1,kind:'shop'},null);await tick();
  f.w.NPSharedImages.chooseNewPhoto();
  const chooser=f.w.document.querySelector('input[type="file"]');
  Object.defineProperty(chooser,'files',{value:[new f.w.File(['picture'],'again.png',{type:'image/png'})]});
  chooser.dispatchEvent(new f.w.Event('change'));
  f.lose();
  await f.w.NPSharedImages.afterCreate(1,{ok:true,ids:[72]});
  const failed=f.requests.find(r=>r.opt.method==='POST');
  assert.ok(failed);
  f.w.NPSharedImages.chooseNewPhoto();await tick();
  const posts=f.requests.filter(r=>r.opt.method==='POST');
  assert.equal(posts.length,2);
  assert.equal(posts[1].url,'/api/shared/1/items/72/images');
  assert.equal(posts[1].opt.headers['X-NPCore-Image-Request'],failed.opt.headers['X-NPCore-Image-Request']);
 }finally{f.close();}
});

test('existing shared image upload refreshes the list after success',async()=>{
 const f=fixture();
 try{
  f.w._shRenderList(f.box,{id:1,kind:'shop'},null);await tick();
  f.box.querySelector('.sh-photo-add').click();
  const file=f.w.document.querySelector('#shared-image-sheet input');
  Object.defineProperty(file,'files',{value:[new f.w.File(['image'],'saved.png',{type:'image/png'})]});
  f.btn('Загрузить').click();await tick();
  assert.equal(f.w.document.getElementById('shared-image-sheet'),null);
  assert.equal(f.refreshCount(),1);
 }finally{f.close();}
});
test('retrying image upload for a newly created task refreshes its preview',async()=>{
 const f=fixture();
 try{
  f.w._shRenderList(f.box,{id:1,kind:'todo'},null);await tick();
  f.w.NPSharedImages.chooseNewPhoto();
  const chooser=f.w.document.querySelector('input[type="file"]');
  Object.defineProperty(chooser,'files',{value:[new f.w.File(['image'],'task.png',{type:'image/png'})]});
  chooser.dispatchEvent(new f.w.Event('change'));
  f.lose();await f.w.NPSharedImages.afterCreate(1,{ok:true,ids:[77]});
  assert.equal(f.refreshCount(),0);
  f.w.NPSharedImages.chooseNewPhoto();await tick();
  assert.equal(f.refreshCount(),1);
 }finally{f.close();}
});

for(const kind of ['shop','todo']){
 test('photo actions and previews stay inside each shared '+kind+' card',async()=>{
  const f=fixture();try{
   f.w._shRenderList(f.box,{id:1,kind},null);await tick();
   const card=f.box.querySelector(kind==='shop'?'.sh-shop-entry':'.sh-task-entry');
   const control=card.querySelector('.sh-photo-add'),preview=card.querySelector('.sh-image-preview');
   assert.ok(control&&preview,'photo controls belong to this card');
   assert.equal(control.textContent,'📷 1 фото');
   assert.equal(f.box.querySelector(':scope > .sh-images'),null,'no floating photo row between records');
   assert.equal(card.querySelector('.sh-images').parentElement,card);
  }finally{f.close();}
 });
 test('shared '+kind+' card has a compact photo action before its first upload',async()=>{
  const f=fixture([]);try{
   f.w._shRenderList(f.box,{id:1,kind},null);await tick();
   const card=f.box.querySelector(kind==='shop'?'.sh-shop-entry':'.sh-task-entry');
   const control=card.querySelector('.sh-photo-add');
   assert.equal(control.textContent,'📷 Фото');
   assert.equal(control.disabled,false);
   assert.equal(card.querySelector('.sh-image-preview'),null);
  }finally{f.close();}
 });
}
test('photo counter shows multiple attachments and blocks fifth upload',async()=>{
 const values=Array.from({length:4},(_,i)=>({id:String(i+1),name:'photo'+i+'.jpg'}));
 const f=fixture(values);try{
  f.w._shRenderList(f.box,{id:1,kind:'todo'},null);await tick();
  const control=f.box.querySelector('.sh-photo-add');
  assert.equal(control.textContent,'📷 4 фото');
  assert.equal(control.disabled,true);
  assert.equal(f.box.querySelectorAll('.sh-image-preview').length,4);
 }finally{f.close();}
});


test('replacing an existing shared image keeps its id, sends expected digest and refreshes',async()=>{
 const image={id:'a'.repeat(32),name:'старое.png',digest:'f'.repeat(64)};
 const f=fixture([image]);
 try{
  f.w._shRenderList(f.box,{id:1,kind:'shop'},null);
  await tick();
  const button=[...f.box.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='Заменить изображение старое.png');
  assert.ok(button);
  button.click();
  const sheet=f.w.document.getElementById('shared-image-replace-sheet');
  assert.ok(sheet);
  const input=sheet.querySelector('input[type=file]');
  Object.defineProperty(input,'files',{value:[new f.w.File(['new-binary'],'новое.png',{type:'image/png'})]});
  [...sheet.querySelectorAll('button')].find(b=>b.textContent==='Заменить').click();
  await tick();
  const put=f.requests.find(r=>r.opt.method==='PUT');
  assert.ok(put);
  assert.equal(put.url,'/api/shared/1/items/7/images/'+image.id);
  assert.equal(put.opt.headers['X-NPCore-Image-Expected-Digest'],image.digest);
  assert.equal(f.refreshCount(),1);
  assert.equal(f.w.document.getElementById('shared-image-replace-sheet'),null);
 }finally{f.close();}
});

test('unchanged hydrated shared row, image preview and controls remain mounted across refresh',async()=>{
 const images=[{id:'a'.repeat(32),name:'photo.png',digest:'1'.repeat(64)}],f=fixture(images,true);
 try{
  f.w._shRenderList(f.box,{id:1,kind:'shop'},null);await tick();
  const row=f.box.querySelector('.sh-shop-entry'),panel=row.querySelector('.sh-images'),preview=row.querySelector('.sh-image-preview'),image=row.querySelector('img'),add=row.querySelector('.sh-photo-add');
  assert.ok(image);
  const observer=new f.w.MutationObserver(()=>{});observer.observe(f.box,{childList:true,subtree:true});
  f.w._shRenderList(f.box,{id:1,kind:'shop'},null);await tick();
  assert.equal(f.box.querySelector('.sh-shop-entry'),row);assert.equal(row.querySelectorAll('.sh-images').length,1);
  assert.equal(row.querySelector('.sh-images'),panel);assert.equal(panel.querySelector('.sh-photo-add'),add);
  assert.equal(panel.querySelector('.sh-image-preview'),preview);assert.equal(panel.querySelector('img'),image);
  assert.equal(observer.takeRecords().flatMap(r=>Array.from(r.removedNodes)).length,0);observer.disconnect();
  assert.equal(f.requests.filter(r=>r.url.endsWith('?thumb=true')).length,1);
  images[0]={...images[0],digest:'2'.repeat(64)};
  f.w._shRenderList(f.box,{id:1,kind:'shop'},null);await tick();
  assert.equal(f.box.querySelector('.sh-shop-entry'),row);assert.equal(row.querySelector('.sh-images'),panel);
  assert.equal(panel.querySelector('.sh-photo-add'),add);assert.notEqual(panel.querySelector('img'),image);
  assert.equal(f.requests.filter(r=>r.url.endsWith('?thumb=true')).length,2);
 }finally{f.close();}
});


test('files and photographs coexist inside an unchanged shared card; native download uses an expiring scoped path',async()=>{
 const doc={id:'d'.repeat(32),name:'Билет <script>.pdf',size:1200,digest:'f'.repeat(64)};
 const f=fixture([{id:'a'.repeat(32),name:'photo.png'}],true,[doc]);try{
  const downloads=[];f.w.Telegram={WebApp:{platform:'android',initDataUnsafe:{user:{id:111}},downloadFile:opts=>downloads.push(opts)}};
  f.w._shRenderList(f.box,{id:1,kind:'todo'},null);await tick();
  const file=f.box.querySelector('.sh-file-download'),image=f.box.querySelector('.sh-image-preview');
  assert.ok(file&&image);assert.equal(file.textContent,'⬇ '+doc.name);assert.equal(f.box.querySelector('script'),null);
  assert.equal(f.box.querySelector('.sh-file-add').textContent,'📎 Файлы 1');
  f.w._shRenderList(f.box,{id:1,kind:'todo'},null);await tick();assert.equal(f.box.querySelector('.sh-file-download'),file);
  file.click();await tick();assert.equal(downloads.length,1);
  assert.equal(downloads[0].url,'https://test.local/miniapp/shared-file-download/'+'t'.repeat(43));assert.equal(downloads[0].file_name,doc.name);
  assert.ok(f.requests.some(r=>r.url==='/api/shared/1/items/7/files/'+doc.id+'/download-ticket'&&r.opt.method==='POST'));
  assert.ok(!f.requests.some(r=>r.url.includes('tgauth')));assert.equal(f.requests.filter(r=>r.url.includes('/files/')&&r.url.includes('thumb')).length,0);
 }finally{f.close();}
});
test('file upload after item creation and lost reply keep file identity; no photo route is used',async()=>{
 const f=fixture([]);try{
  f.w._shRenderList(f.box,{id:1,kind:'todo'},null);await tick();
  f.box.querySelector('.sh-file-add').click();const input=f.w.document.querySelector('#shared-file-sheet input');
  assert.match(input.accept,/\.pdf/);Object.defineProperty(input,'files',{value:[new f.w.File(['ticket'],'ticket.pdf',{type:'application/pdf'})]});
  f.lose();f.btn('Загрузить').click();await tick();
  assert.ok(f.w.document.getElementById('shared-file-sheet'));assert.equal(input.disabled,true);
  f.btn('Повторить загрузку').click();await tick();const posts=f.requests.filter(r=>r.opt.method==='POST');
  assert.equal(posts.length,2);assert.ok(posts.every(r=>r.url==='/api/shared/1/items/7/files'));
  assert.equal(posts[0].opt.headers['X-NPCore-File-Request'],posts[1].opt.headers['X-NPCore-File-Request']);assert.equal(f.w.document.getElementById('shared-file-sheet'),null);
 }finally{f.close();}
});
test('the existing new-item paperclip can attach a PDF to exactly the returned item',async()=>{
 const f=fixture([]);try{
  f.w._shRenderList(f.box,{id:1,kind:'shop'},null);await tick();f.w.NPSharedImages.chooseNewPhoto();
  const input=f.w.document.querySelector('input[type=file]');assert.match(input.accept,/\.pdf/);assert.match(input.accept,/image\/jpeg/);
  Object.defineProperty(input,'files',{value:[new f.w.File(['ticket'],'ticket.pdf',{type:'application/pdf'})]});input.dispatchEvent(new f.w.Event('change'));
  assert.equal(f.w.NPSharedImages.hasPrepared(),true);assert.equal(f.w.NPSharedImages.beforeCreate(1,'one,two'),false);
  f.lose();await f.w.NPSharedImages.afterCreate(1,{ids:[81]});f.w.NPSharedImages.chooseNewPhoto();await tick();
  const posts=f.requests.filter(r=>r.opt.method==='POST');assert.equal(posts.length,2);assert.ok(posts.every(r=>r.url==='/api/shared/1/items/81/files'));
  assert.equal(posts[0].opt.headers['X-NPCore-File-Request'],posts[1].opt.headers['X-NPCore-File-Request']);assert.equal(f.w.NPSharedImages.hasPrepared(),false);
 }finally{f.close();}
});
test('file deletion is explicit and independent of existing photos',async()=>{
 const doc={id:'d'.repeat(32),name:'notes.txt',size:10};const f=fixture([{id:'x',name:'photo.png'}],false,[doc]);try{
  f.w._shRenderList(f.box,{id:1,kind:'todo'},null);await tick();const remove=f.box.querySelector('[aria-label="Удалить файл notes.txt"]');
  f.w.confirm=()=>false;remove.click();await tick();assert.equal(f.requests.filter(r=>r.opt.method==='DELETE').length,0);
  f.w.confirm=()=>true;remove.click();await tick();assert.equal(f.requests.filter(r=>r.opt.method==='DELETE')[0].url,'/api/shared/1/items/7/files/'+doc.id);
  assert.equal(f.box.querySelectorAll('.sh-image-preview').length,1);
 }finally{f.close();}
});


test('native NPCore APK downloads large documents via its authenticated HTTPS listener, not the 8 MiB blob bridge',async()=>{
 const doc={id:'d'.repeat(32),name:'video.mp4',size:9*1024*1024};const f=fixture([],false,[doc]);try{
  const downloads=[];Object.defineProperty(f.w.navigator,'userAgent',{value:'Android NPCoreAndroidFiles/1'});
  f.w.Telegram={WebApp:{platform:'android',initDataUnsafe:{user:{id:111}},downloadFile:opts=>downloads.push(opts)}};
  f.w._shRenderList(f.box,{id:1,kind:'todo'},null);await tick();f.box.querySelector('.sh-file-download').click();await tick();
  assert.equal(downloads[0].url,'https://test.local/api/shared/1/items/7/files/'+doc.id);assert.equal(downloads[0].file_name,doc.name);
  assert.equal(f.requests.filter(r=>r.url.endsWith('/download-ticket')).length,0);
 }finally{f.close();}
});
