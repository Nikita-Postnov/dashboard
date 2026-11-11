'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const all=fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const source=all.slice(all.indexOf('/* Online meme gallery: infinite server-driven feed'));

function setup(fetchImpl=async()=>({ok:true,json:async()=>({ok:true,items:[]})})){
  const dom=new JSDOM('<!doctype html><body>'
    +'<input id="memes-search"><select id="memes-kind"><option value="image">Картинки</option></select>'
    +'<div id="memes-gallery"></div><span id="memes-count"></span>'
    +'<span id="memes-page"></span><button id="memes-prev"></button><button id="memes-next"></button>'
    +'<div id="memes-status"></div><div id="memes-feed-footer"><div id="memes-feed-sentinel"></div><div id="memes-feed-status"></div><button id="memes-feed-retry" hidden></button></div></body>',{url:'https://miniapp.test',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window;
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
  w.fetch=fetchImpl;
  w.eval(source);
  const M=w.NPMemes, gallery=w.document.getElementById('memes-gallery');
  const original=gallery.replaceChildren.bind(gallery);
  let redraws=0;
  gallery.replaceChildren=function(...args){redraws++;return original(...args);};
  return{dom,w,M,gallery,redraws:()=>redraws,close(){M.leave();dom.window.close();}};
}
function item(id,title){return{id:String(id),kind:'image',title,url:'https://example.com/x.jpg',token:'a'};}

test('rapid typing replaces populated meme gallery only once before debounce',()=>{
  const f=setup();
  try{
    f.M.items=[item(1,'Старый мем')];f.M.render();
    const before=f.redraws();
    for(const q of ['к','ко','кот','коты','коты смешные']){
      f.w.document.getElementById('memes-search').value=q;
      f.M.changed();
    }
    assert.equal(f.redraws()-before,1,'only the first keystroke clears old results');
    assert.equal(f.gallery.querySelectorAll('.meme-card').length,0);
    assert.equal(f.gallery.querySelectorAll('.empty').length,1);
    assert.equal(f.M.items.length,0);
  }finally{f.close();}
});

test('typing in an already empty meme gallery keeps its placeholder node',()=>{
  const f=setup();
  try{
    f.M.changed();
    const empty=f.gallery.querySelector('.empty');
    assert.ok(empty,'first change initializes the placeholder');
    const initial=f.redraws();
    for(const q of ['а','аб','абв','абвг']) {
      f.w.document.getElementById('memes-search').value=q;
      f.M.changed();
      assert.strictEqual(f.gallery.querySelector('.empty'),empty);
    }
    assert.equal(f.redraws(),initial);
  }finally{f.close();}
});

test('final debounced meme query still fetches and renders fresh results',async()=>{
  let calls=0;
  const f=setup(async()=>{calls++;return{ok:true,json:async()=>({ok:true,items:[item(2,'Новый мем')]})};});
  try{
    f.M.items=[item(1,'Старый мем')];f.M.render();
    f.w.document.getElementById('memes-search').value='новый';
    f.M.changed();
    await new Promise(resolve=>setTimeout(resolve,700));
    assert.equal(calls,1,'Состояние: '+JSON.stringify({status:f.w.document.getElementById('memes-status').textContent,loading:f.M.feedLoading,error:f.M.feedError,epoch:f.M.entryEpoch,items:f.M.items.length,online:f.w.navigator.onLine}));
    assert.equal(f.gallery.querySelectorAll('.meme-card').length,1);
    assert.match(f.gallery.textContent,/Новый мем/);
    assert.doesNotMatch(f.gallery.textContent,/Старый мем/);
    assert.equal(f.w.document.getElementById('memes-count').textContent,'1');
  }finally{f.close();}
});


test('GIF uses animated original rather than static preview thumbnail',()=>{
  const f=setup();
  try {
    f.M.items=[{id:'animated',kind:'gif',title:'GIF',
      token:'animated-original-token',preview_token:'still-thumbnail-token',
      url:'https://example.com/animated.gif'}];
    f.M.render();
    const img=f.gallery.querySelector('.meme-card img');
    assert.ok(img,'GIF image is rendered');
    assert.match(img.dataset.memeSrc,/animated-original-token/);
    assert.doesNotMatch(img.dataset.memeSrc,/still-thumbnail-token/);
    assert.equal(img.getAttribute('src'),null,'GIF remains unloaded before it becomes visible');
  }finally{f.close();}
});

test('GIF loads only in viewport and releases source when scrolled away',async()=>{
  const f=setup();
  const observed=[];
  f.w.IntersectionObserver=class {
    constructor(callback,options){this.callback=callback;this.options=options;observed.push(this);}
    observe(node){this.node=node;}
    disconnect(){}
    trigger(visible){this.callback([{target:this.node,isIntersecting:visible}]);}
  };
  try{
    await f.M.enter();
    f.M.items=[{id:'animated',kind:'gif',title:'GIF',token:'gif-token',
      preview_token:'jpg-token',url:'https://example.com/animated.gif'}];
    f.M.render();
    const img=f.gallery.querySelector('.meme-card img');
    const media=observed.filter(o=>o.node && o.options.rootMargin==='120px 0px 120px 0px').at(-1);
    assert.ok(media,'visibility observer registered');
    assert.equal(img.getAttribute('src'),null,'GIF does not download before view');
    media.trigger(true);
    assert.match(img.src,/gif-token/,'animated GIF loads when visible');
    media.trigger(false);
    assert.equal(img.getAttribute('src'),null,'GIF is released when offscreen');
    media.trigger(true);
    assert.match(img.src,/gif-token/,'GIF resumes on return');
  }finally{f.close();}
});

test('video preview loads only when visible, without starting the player',async()=>{
  const f=setup();
  const observed=[];
  f.w.IntersectionObserver=class{
    constructor(callback,options){this.callback=callback;this.options=options;observed.push(this);}
    observe(node){this.node=node;}
    disconnect(){}
    trigger(visible){this.callback([{target:this.node,isIntersecting:visible}]);}
  };
  try{
    await f.M.enter();
    f.M.items=[{id:'v',kind:'video',title:'Видео',token:'video-token',
      preview_token:'poster-token',url:'https://example.com/video.mp4'}];
    f.M.render();
    const img=f.gallery.querySelector('.meme-card img');
    assert.equal(img.getAttribute('src'),null);
    assert.equal(f.gallery.querySelector('video,iframe'),null);
    observed.filter(o=>o.node && o.options.rootMargin==='120px 0px 120px 0px').at(-1).trigger(true);
    assert.match(img.src,/poster-token/);
    assert.equal(f.gallery.querySelector('video,iframe'),null,
      'video remains click-to-play');
  }finally{f.close();}
});

test('hidden MiniApp does not activate GIF downloads',async()=>{
  const f=setup();
  const observed=[];
  f.w.IntersectionObserver=class{
    constructor(callback,options){this.callback=callback;this.options=options;observed.push(this);}
    observe(node){this.node=node;}
    disconnect(){}
    trigger(visible){this.callback([{target:this.node,isIntersecting:visible}]);}
  };
  try{
    await f.M.enter();
    f.M.items=[{id:'hidden',kind:'gif',title:'GIF',token:'hidden-gif-token',
      preview_token:'preview',url:'https://example.com/hidden.gif'}];
    f.M.render();
    const img=f.gallery.querySelector('.meme-card img');
    Object.defineProperty(f.w.document,'hidden',{configurable:true,get:()=>true});
    observed.filter(o=>o.node && o.options.rootMargin==='120px 0px 120px 0px').at(-1).trigger(true);
    assert.equal(img.getAttribute('src'),null,'hidden tab should not start download');
  }finally{f.close();}
});
