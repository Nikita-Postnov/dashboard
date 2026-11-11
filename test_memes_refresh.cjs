'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const js=fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const source=js.slice(js.indexOf('/* Online meme gallery: infinite server-driven feed'));
const meme=id=>({id:String(id),kind:'image',title:'Мем '+id,url:'https://example.org/'+id+'.jpg',token:'token'});
const settle=()=>new Promise(r=>setTimeout(r,5));

function setup(handler,options={}){
 const dom=new JSDOM('<!doctype html><body><input id="memes-search"><select id="memes-kind"><option value="image">Картинки</option></select><button id="memes-refresh"></button><div id="memes-gallery"></div><div id="memes-status"></div><div id="memes-feed-footer"><div id="memes-feed-sentinel"></div><div id="memes-feed-status"></div><button id="memes-feed-retry" hidden></button></div></body>',{url:'https://miniapp.test',runScripts:'outside-only'});
 const w=dom.window,calls=[],observers=[];
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:options.uid??111}}}};
 for(const [k,v] of Object.entries(options.storage||{}))w.localStorage.setItem(k,v);
 if(options.observer!==false)w.IntersectionObserver=class{
   constructor(callback,config){this.callback=callback;this.config=config;this.disconnected=false;observers.push(this);}
   observe(target){this.target=target;}
   disconnect(){this.disconnected=true;}
   trigger(){if(!this.disconnected)this.callback([{isIntersecting:true,target:this.target}]);}
 };
 w.fetch=async(url,opts={})=>{
   const parsed=new URL(url,'https://miniapp.test');
   const body=parsed.pathname.endsWith('/feed')?JSON.parse(opts.body||'{}'):Object.fromEntries(parsed.searchParams);
   const call={path:parsed.pathname,body,method:opts.method||'GET',signal:opts.signal};calls.push(call);
   const value=await handler(call);
   if(value?.error)return {ok:false,json:async()=>({ok:false,error:value.error})};
   return {ok:true,json:async()=>({ok:true,items:value.items??value,page:value.page??1,exhausted:!!value.exhausted})};
 };
 w.eval(source);
 const storage=()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>w.localStorage.key(i)).map(k=>[k,w.localStorage.getItem(k)]));
 return {w,M:w.NPMemes,calls,observers,storage,close:()=>{w.NPMemes.leave();w.close();}};
}
test('вкладка использует автоподгрузку вместо кнопок перелистывания',()=>{
 assert.match(html,/id="memes-feed-sentinel"/);
 assert.match(html,/id="memes-feed-retry"[^>]+NPMemes\.retryLoad\(\)/);
 assert.doesNotMatch(html,/id="memes-next"/);
 assert.match(html,/onsubmit="event\.preventDefault\(\);NPMemes\.enter\(\)"/);
});
test('после каждого входа приходит новая стартовая подборка с сервера',async()=>{
 let n=0;const f=setup(({path,method})=>{
   assert.equal(method,'POST');assert.match(path,/\/api\/memes\/online\/feed$/);
   return {items:[meme(++n)]};
 });
 try{
   await f.w.loadMemes();assert.deepEqual(Array.from(f.M.items,x=>x.id),['1']);
   f.M.leave();await f.w.loadMemes();
   assert.deepEqual(Array.from(f.M.items,x=>x.id),['2']);assert.equal(f.calls.length,2);
 }finally{f.close();}
});
test('прокрутка добавляет карточки и сохраняет исходные DOM-узлы',async()=>{
 let n=0;const f=setup(()=>({items:[meme(++n)]}));
 try{
   await f.w.loadMemes();
   const gallery=f.w.document.getElementById('memes-gallery'),first=gallery.querySelector('.meme-card'),observer=f.observers.at(-1);
   assert.ok(observer);assert.equal(observer.config.rootMargin,'0px 0px 600px 0px');
   observer.trigger();await settle();
   assert.deepEqual(Array.from(f.M.items,x=>x.id),['1','2']);
   assert.equal(gallery.querySelectorAll('.meme-card').length,2);
   assert.equal(gallery.querySelector('.meme-card'),first);
 }finally{f.close();}
});
test('частые события прокрутки не запускают параллельные запросы',async()=>{
 let resolve;const pending=new Promise(r=>{resolve=r;});let n=0;
 const f=setup(()=>++n===1?{items:[meme('1')]}:pending);
 try{
   await f.w.loadMemes();f.observers.at(-1).trigger();await settle();
   assert.equal(f.M.feedLoading,true);
   await f.M.loadMore();await f.M.loadMore();
   assert.equal(f.calls.length,2);
   resolve({items:[meme('2')]});await settle();
   assert.deepEqual(Array.from(f.M.items,x=>x.id),['1','2']);
 }finally{f.close();}
});
test('повторы и исчерпание выдачи не приводят к дубликатам и повторным запросам',async()=>{
 let n=0;const f=setup(()=>++n===1?{items:[meme('a'.repeat(16))]}:{items:[meme('a'.repeat(16))],exhausted:true});
 try{
   await f.w.loadMemes();await f.M.loadMore();await f.M.loadMore();
   assert.equal(f.M.items.length,1);assert.equal(f.calls.length,2);
   assert.equal(f.M.refreshExhausted,true);
   assert.match(f.w.document.getElementById('memes-feed-status').textContent,/Новых мемов/);
 }finally{f.close();}
});
test('ошибка оставляет прошлую выдачу, повтор восстанавливает загрузку',async()=>{
 let n=0;const f=setup(()=>++n===2?{error:'Ошибка источника'}:{items:[meme(n)]});
 try{
   await f.w.loadMemes();const first=f.w.document.querySelector('.meme-card');
   await f.M.loadMore();
   assert.equal(f.M.feedError,true);
   assert.equal(f.w.document.getElementById('memes-feed-retry').hidden,false);
   assert.equal(f.w.document.querySelector('.meme-card'),first);
   await f.M.retryLoad();
   assert.deepEqual(Array.from(f.M.items,x=>x.id),['1','3']);
   assert.equal(f.w.document.getElementById('memes-feed-retry').hidden,true);
 }finally{f.close();}
});
test('уход со вкладки отменяет устаревшую загрузку и наблюдатель',async()=>{
 let resolve;const pending=new Promise(r=>{resolve=r;});let n=0;
 const f=setup(()=>++n===1?{items:[meme('1')]}:pending);
 try{
   await f.w.loadMemes();const observer=f.observers.at(-1);
   const task=f.M.loadMore();f.M.leave();
   assert.equal(observer.disconnected,true);
   resolve({items:[meme('2')]});await task;
   assert.equal(f.M.items.length,0);
   assert.equal(f.w.document.querySelectorAll('.meme-card').length,0);
 }finally{f.close();}
});
test('изменение поискового запроса перезапускает ленту',async()=>{
 const f=setup(({body})=>({items:[meme(body.q||'start')]}));
 try{
   await f.w.loadMemes();
   f.w.document.getElementById('memes-search').value='кошки';
   f.M.changed();await f.M.enter();
   assert.deepEqual(Array.from(f.M.items,x=>x.id),['кошки']);
   assert.equal(f.calls.at(-1).body.q,'кошки');
   assert.deepEqual(f.calls.at(-1).body.seen,[]);
   assert.equal(f.w.document.querySelectorAll('.meme-card').length,1);
 }finally{f.close();}
});
test('резервная обработка прокрутки работает без IntersectionObserver',async()=>{
 let n=0;const f=setup(()=>({items:[meme(++n)]}),{observer:false});
 try{
   await f.w.loadMemes();f.w.dispatchEvent(new f.w.Event('scroll'));await settle();
   assert.equal(f.calls.length,2);assert.equal(f.M.items.length,2);
 }finally{f.close();}
});
test('Обновить начинает новую ленту, не накапливая старые результаты',async()=>{
 let n=0;const f=setup(()=>({items:[meme(++n)]}));
 try{
   await f.w.loadMemes();await f.M.loadMore();assert.equal(f.M.items.length,2);
   await f.M.refresh();assert.deepEqual(Array.from(f.M.items,x=>x.id),['3']);
   assert.equal(f.w.document.querySelectorAll('.meme-card').length,1);
 }finally{f.close();}
});
test('история между запусками сохраняется отдельно для каждого аккаунта',async()=>{
 const first=setup(()=>({items:[meme('a'.repeat(16))]}),{uid:111});
 await first.w.loadMemes();const storage=first.storage();first.close();
 const second=setup(({body})=>{assert.deepEqual(body.seen,['a'.repeat(16)]);return {items:[meme('b'.repeat(16))]};},{uid:111,storage});
 try{await second.w.loadMemes();}finally{second.close();}
 const third=setup(({body})=>{assert.deepEqual(body.seen,[]);return {items:[meme('c'.repeat(16))]};},{uid:222,storage});
 try{await third.w.loadMemes();}finally{third.close();}
});
test('версия скрипта совпадает с отпечатком ресурсов MiniApp',()=>{
 const marker=html.match(/WORKSPACE-ASSETS:([a-f0-9]{64})/);
 assert.ok(marker);
 assert.ok(html.includes('/miniapp/records.js?v='+marker[1].slice(0,16)));
});


test('ошибка обновления на телефоне оставляет текущую ленту и позволяет повторить',async()=>{
 let n=0;
 const f=setup(()=>++n===2?{error:'Провайдер временно недоступен'}:{items:[meme(String(n))]});
 try{
   await f.w.loadMemes();
   const previous=f.w.document.querySelector('.meme-card');
   await f.M.refresh();
   assert.equal(f.w.document.querySelector('.meme-card'),previous);
   assert.equal(f.M.items[0].id,'1');
   assert.match(f.w.document.getElementById('memes-status').textContent,/Предыдущая подборка сохранена/);
   assert.equal(f.w.document.getElementById('memes-refresh').textContent,'🔄 Обновить');
   await f.M.refresh();
   assert.deepEqual(Array.from(f.M.items,x=>x.id),['3']);
   assert.equal(f.w.document.querySelectorAll('.meme-card').length,1);
 }finally{f.close();}
});

test('мобильное обновление показывает загрузку и не очищает экран до ответа',async()=>{
 let resolve;
 const pending=new Promise(r=>{resolve=r;});
 let n=0;
 const f=setup(()=>++n===1?{items:[meme('1')]}:pending);
 try{
   await f.w.loadMemes();
   const previous=f.w.document.querySelector('.meme-card');
   const refresh=f.M.refresh();
   assert.equal(f.w.document.querySelector('.meme-card'),previous);
   assert.equal(f.w.document.getElementById('memes-refresh').textContent,'↻ Обновляю…');
   assert.equal(f.w.document.getElementById('memes-refresh').getAttribute('aria-busy'),'true');
   resolve({items:[meme('2')]});
   await refresh;
   assert.deepEqual(Array.from(f.M.items,x=>x.id),['2']);
   assert.equal(f.w.document.getElementById('memes-refresh').textContent,'🔄 Обновить');
 }finally{f.close();}
});
