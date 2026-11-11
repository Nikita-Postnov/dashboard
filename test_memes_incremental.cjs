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
    +'<div id="memes-status"></div><div id="memes-feed-footer"><div id="memes-feed-sentinel"></div><div id="memes-feed-status"></div><button id="memes-feed-retry" hidden></button></div></body>',{url:'https://miniapp.test',runScripts:'outside-only'});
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
    assert.match(img.src,/animated-original-token/);
    assert.doesNotMatch(img.src,/still-thumbnail-token/);
  }finally{f.close();}
});
