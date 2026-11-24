const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
// The spelling tab is a lazy module: test its actual shipped JavaScript.
const source=fs.readFileSync(__dirname+'/miniapp_spell.js','utf8');
test('spell module is registered for lazy loading',()=>{
 assert.ok(html.includes("spell: {url:'/miniapp/spell.js"), 'lazy spell module route must remain wired');
});
const flush=async()=>{for(let i=0;i<8;i++)await new Promise(r=>setImmediate(r));};
function fixture(result){const dom=new JSDOM('<body><div id="spell-list"></div></body>',{url:'https://miniapp.test',runScripts:'dangerously'}),w=dom.window;w.Telegram={WebApp:{HapticFeedback:{notificationOccurred(){}}}};w.toast=()=>{};w.fetch=async()=>({json:async()=>result});w.eval(source);return{w,dom};}
test('slang variant is not shown as an unqualified green verdict and offers the dictionary headword',async()=>{
 const f=fixture({ok:true,text:'пидрила',correct:true,status:'variant',preferred:'педрила',variants:[],meanings:[],comment:'Основное написание — педрила',obscene:true,source:'Словарная проверка',dictionary_url:'https://ru.wiktionary.org/wiki/педрила'});
 try{f.w.loadSpell();f.w.document.getElementById('sp-in').value='пидрила';await f.w.spellCheck();await flush();const result=f.w.document.getElementById('sp-res');assert.match(result.textContent,/жаргонный вариант/);assert.doesNotMatch(result.querySelector('.sp-head').textContent,/✅|написано верно/);assert.equal(result.querySelector('.sp-var').dataset.w,'педрила');assert.equal(result.querySelector('a').getAttribute('rel'),'noopener noreferrer');const history=JSON.parse(f.w.localStorage.getItem('spell_hist_v1'));assert.equal(history[0].status,'variant');assert.match(f.w.document.getElementById('sp-hist-box').textContent,/≈/);}finally{f.w.close();}
});
test('old history is retained without stale green verdicts and recent items remain independently deletable',()=>{
 const f=fixture({});try{f.w.localStorage.setItem('spell_hist_v1',JSON.stringify([{t:'пидрила',ok:true},{t:'другое',ok:false}]));f.w.loadSpell();const hist=f.w.document.getElementById('sp-hist-box');assert.doesNotMatch(hist.textContent,/✅|❌/);assert.match(hist.textContent,/пидрила/);const buttons=hist.querySelectorAll('.sp-hist-entry button');assert.equal(buttons.length,4);buttons[1].click();assert.deepEqual(JSON.parse(f.w.localStorage.getItem('spell_hist_v1')),[{t:'другое',ok:false}]);}finally{f.w.close();}
});
