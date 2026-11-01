'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const js=fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const moduleSource=js.slice(js.indexOf('/* Online meme gallery: infinite server-driven feed'));

test('ошибка подгрузки сохраняет уже показанные мемы и позволяет повторить запрос',async()=>{
 const dom=new JSDOM('<!doctype html><body><input id="memes-search"><select id="memes-kind"><option value="image">Картинки</option></select><button id="memes-refresh"></button><div id="memes-gallery"></div><div id="memes-status"></div><div id="memes-feed-footer"><div id="memes-feed-sentinel"></div><div id="memes-feed-status"></div><button id="memes-feed-retry" hidden></button></div></body>',{url:'https://miniapp.test',runScripts:'outside-only'});
 const w=dom.window;let count=0;
 w.Telegram={WebApp:{initDataUnsafe:{user:{id:111}}}};
 w.fetch=async(url,options)=>{
   count++;
   assert.match(url,/\/api\/memes\/online\/feed$/);
   assert.equal(options.method,'POST');
   if(count===2)throw Error('Поиск временно недоступен');
   return {ok:true,json:async()=>({ok:true,items:[{
     id:'meme'+count,kind:'image',title:'Мем '+count,
     url:'https://example.org/'+count+'.jpg',token:'test'
   }],page:count})};
 };
 w.eval(moduleSource);
 try{
   const M=w.NPMemes;
   await M.enter();
   assert.equal(M.items.length,1);
   const gallery=w.document.getElementById('memes-gallery');
   const oldCard=gallery.querySelector('.meme-card');
   await M.loadMore();
   assert.equal(M.items.length,1);
   assert.equal(gallery.querySelector('.meme-card'),oldCard);
   assert.equal(M.feedError,true);
   assert.equal(w.document.getElementById('memes-feed-retry').hidden,false);
   await M.retryLoad();
   assert.equal(M.items.length,2);
   assert.equal(M.items[1].id,'meme3');
   assert.equal(gallery.querySelector('.meme-card'),oldCard);
   assert.equal(gallery.querySelectorAll('.meme-card').length,2);
   assert.equal(w.document.getElementById('memes-feed-retry').hidden,true);
   assert.equal(count,3);
 }finally{w.NPMemes.leave();w.close();}
});
