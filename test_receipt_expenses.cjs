const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const source=fs.readFileSync(__dirname+'/miniapp_receipts.js','utf8');
const base=()=>({merchant:'Магазин',note:'Покупка',day:'2026-10-10',amount:'100',currency:'RUB',category:'food',items:[{name:'Молоко',quantity:'2',price:'50',amount:'100'}],warnings:[],text:'<img src=x onerror="window.attacked=true">',file_hash:'a'.repeat(64)});
function fixture({uid=111,storage={}}={}){
  const markup=html.slice(html.indexOf('<div id="receipt-overlay"'),html.indexOf('<div id="exp-overlay"'));
  const dom=new JSDOM('<!doctype html><body><div id="expenses-list"></div>'+markup+'</body>',{url:'https://miniapp.test/miniapp',runScripts:'dangerously',pretendToBeVisual:true});
  const w=dom.window,requests=[],toasts=[],revoked=[];
  Object.entries(storage).forEach(([k,v])=>w.localStorage.setItem(k,v));
  w.Telegram={WebApp:{initDataUnsafe:{user:{id:uid}}}};
  w._keepScroll=()=>{};w._cachedJson=async()=>({ok:true,today:'2026-10-11',month_label:'Октябрь',total_label:'100 ₽',count:1,days:[],categories:[]});
  w.escHtml=value=>{const el=w.document.createElement('span');el.textContent=value ?? '';return el.innerHTML;};
  w.toast=t=>toasts.push(t);w.confirm=()=>true;w.hideFabPopover=()=>{};
  w.URL.createObjectURL=()=> 'blob:receipt-test';w.URL.revokeObjectURL=url=>revoked.push(url);
  w.fetch=async(url,opt={})=>{requests.push([url,opt]);if(url.includes('/recognize'))return new Response(JSON.stringify({ok:true,receipt:base()}));return new Response(JSON.stringify({ok:true,id:1,receipt:{...base(),id:Number(url.split('/').at(-1)),version:1}}));};
  const storageScript=w.document.createElement('script');storageScript.textContent='const _CACHE_UID='+JSON.stringify(uid)+';'+html.slice(html.indexOf('function _accountStorage('),html.indexOf('function _cacheSet('));w.document.head.appendChild(storageScript);
  const exp=html.indexOf('// ─────── EXPENSES v1:');
  w.eval(html.slice(exp,html.indexOf('// ─────── METERS v1:',exp)));
  w.eval(html.slice(html.indexOf('function _focusField('),html.indexOf('function _kbReset(')));
  w.eval(source);
  const $=id=>w.document.getElementById(id);
  const write=(id,value)=>{const el=$(id);el.value=value;el.dispatchEvent(new w.Event('input',{bubbles:true}));};
  const snapshot=()=>Object.fromEntries(Array.from({length:w.localStorage.length},(_,i)=>{const key=w.localStorage.key(i);return [key,w.localStorage.getItem(key)];}));
  const recognize=async()=>{await w.NPReceipts.open();w.NPReceipts.pick({files:[new w.File(['image'],'receipt.png',{type:'image/png'})],value:''});await w.NPReceipts.recognize();};
  return{w,$,dom,requests,toasts,write,snapshot,recognize,revoked};
}

test('review does not save, first focus works, markup stays text, backdrop preserves fields',async()=>{
  const f=fixture();try{
    await f.recognize();assert.equal(f.requests.length,1);assert.equal(f.$('receipt-save').disabled,false);
    assert.equal(f.$('receipt-text').textContent,base().text);assert.equal(f.$('receipt-text').querySelector('img'),null);
    f.$('receipt-merchant').focus();assert.equal(f.w.document.activeElement,f.$('receipt-merchant'));
    f.w.NPReceipts.add();assert.equal(f.w.document.activeElement,f.$('receipt-items').lastChild.querySelector('input'));
    f.write('receipt-note','Мои продукты');f.$('receipt-overlay').click();assert.ok(f.$('receipt-overlay').classList.contains('show'));
    f.w.NPReceipts.close();await f.w.NPReceipts.open();assert.equal(f.$('receipt-note').value,'Мои продукты');
    assert.deepEqual(f.revoked,['blob:receipt-test']);
  }finally{f.dom.window.close();}
});

test('receipt totals and editable positions are checked before persistence',async()=>{
  const f=fixture();try{
    await f.recognize();f.write('receipt-amount','200');assert.equal(f.$('receipt-save').disabled,true);
    assert.equal(f.$('receipt-review-box').hidden,false);
    f.$('receipt-reviewed').checked=true;f.$('receipt-reviewed').dispatchEvent(new f.w.Event('input',{bubbles:true}));
    assert.equal(f.$('receipt-save').disabled,false);
    await f.w.NPReceipts.save();const [,options]=f.requests.at(-1);const body=JSON.parse(options.body);
    assert.equal(body.amount,'200');assert.equal(body.reviewed,true);assert.equal(body.items.length,1);
    assert.equal(f.w._expMonth,'2026-10');assert.equal(f.w._expCat,null);
    assert.equal(f.$('receipt-overlay').classList.contains('show'),false);assert.equal(f.w.localStorage.length,0);
  }finally{f.dom.window.close();}
});

test('a lost response keeps the exact idempotency token and body for retry',async()=>{
  const f=fixture();try{
    await f.recognize();const bodies=[];let failed=true;
    f.w.fetch=async(url,opt)=>{bodies.push(opt.body);if(failed){failed=false;throw Error('connection lost');}return new Response('{"ok":true,"id":1,"duplicate":true}');};
    await f.w.NPReceipts.save();assert.ok(f.$('receipt-overlay').classList.contains('show'));assert.equal(f.w.localStorage.length,1);
    await f.w.NPReceipts.save();assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);assert.equal(f.w.localStorage.length,0);
  }finally{f.dom.window.close();}
});

test('two clicks while saving send only once and never allow data to change',async()=>{
  const f=fixture();try{
    await f.recognize();let resolve,count=0;f.w.fetch=()=>{count++;return new Promise(r=>{resolve=r;});};
    const first=f.w.NPReceipts.save();assert.equal(f.$('receipt-amount').disabled,true);assert.equal(f.$('receipt-close').disabled,true);
    await f.w.NPReceipts.save();assert.equal(count,1);resolve(new Response('{"ok":true,"id":1}'));await first;
  }finally{f.dom.window.close();}
});

test('new and edited receipt drafts coexist and survive reopening',async()=>{
  const f=fixture();try{
    await f.recognize();f.write('receipt-note','Новый чек');f.w.NPReceipts.close();
    await f.w.NPReceipts.open(7);f.write('receipt-note','Правка старого');f.w.NPReceipts.close();
    await f.w.NPReceipts.open();assert.equal(f.$('receipt-note').value,'Новый чек');f.w.NPReceipts.close();
    await f.w.NPReceipts.open(7);assert.equal(f.$('receipt-note').value,'Правка старого');
    assert.equal(f.w.localStorage.length,2);
  }finally{f.dom.window.close();}
});

test('opening an unchanged saved receipt does not create a phantom draft',async()=>{
  const f=fixture();try{await f.w.NPReceipts.open(7);f.w.NPReceipts.close();assert.equal(f.w.localStorage.length,0);}finally{f.dom.window.close();}
});

test('automatic updates and background refresh wait for receipt review and OCR',async()=>{
  const f=fixture();try{
    f.w.NPWorkspace={isWriting:()=>false,isRefreshing:()=>false,deferRender:()=>false,refreshFailed:()=>{}};
    const start=html.indexOf('function _appUpdateInFlight()');f.w.eval(html.slice(start,html.indexOf('function _appReloadNow(',start)));
    assert.equal(f.w.NPReceipts.isBusy(),false);
    await f.w.NPReceipts.open();assert.equal(f.w.NPReceipts.isBusy(),true);assert.equal(f.w._appUpdateInFlight(),false);
    f.w.NPReceipts.pick({files:[new f.w.File(['image'],'x.png',{type:'image/png'})]});
    let resolve;f.w.fetch=()=>new Promise(r=>{resolve=r;});const work=f.w.NPReceipts.recognize();
    assert.equal(f.w._appUpdateInFlight(),true);resolve(new Response(JSON.stringify({ok:true,receipt:base()})));await work;
    assert.equal(f.w._appUpdateInFlight(),false);f.w.NPReceipts.close();assert.equal(f.w.NPReceipts.isBusy(),false);await f.w.loadExpenses();
    assert.match(f.$('expenses-list').textContent,/Продолжить чек/);
  }finally{f.dom.window.close();}
});

test('drafts cannot leak to another account or be accessed without identity',async()=>{
  const owner=fixture();let storage;
  try{await owner.recognize();owner.write('receipt-note','Личный чек владельца');owner.w.NPReceipts.close();storage=owner.snapshot();}finally{owner.dom.window.close();}
  for(const uid of [333,null]){
    const other=fixture({uid,storage});try{
      await other.w.NPReceipts.open();assert.equal(other.$('receipt-form').hidden,true);assert.equal(other.requests.length,0);
      assert.deepEqual(other.snapshot(),storage);
    }finally{other.dom.window.close();}
  }
  const same=fixture({uid:111,storage});try{await same.w.NPReceipts.open();assert.equal(same.$('receipt-note').value,'Личный чек владельца');}finally{same.dom.window.close();}
});

test('an account change during recognition never displays or stores the late result',async()=>{
  const f=fixture();try{
    await f.w.NPReceipts.open();f.w.NPReceipts.pick({files:[new f.w.File(['image'],'x.png',{type:'image/png'})]});
    let resolve;f.w.fetch=()=>new Promise(r=>{resolve=r;});const work=f.w.NPReceipts.recognize();
    f.w.Telegram.WebApp.initDataUnsafe.user.id=333;resolve(new Response(JSON.stringify({ok:true,receipt:base()})));await work;
    assert.equal(f.$('receipt-form').hidden,true);assert.equal(f.$('receipt-overlay').classList.contains('show'),false);assert.equal(f.w.localStorage.length,0);
  }finally{f.dom.window.close();}
});

test('refunds/foreign currency stay blocked even after entering a positive total',async()=>{
  const f=fixture();try{
    f.w.fetch=async()=>new Response(JSON.stringify({ok:true,receipt:{...base(),blocked:'Чек возврата'}}));
    await f.recognize();f.write('receipt-amount','100');assert.equal(f.$('receipt-save').disabled,true);
    assert.match(f.$('receipt-warnings').textContent,/возврата/);
  }finally{f.dom.window.close();}
});

test('existing receipt rows open the receipt editor while manual expenses keep the old editor',async()=>{
  const f=fixture();try{
    f.w._expData={days:[{items:[{id:7,receipt:true}]}]};const opened=[];f.w.expReceiptOpen=id=>opened.push(id);
    f.w.expEdit(7);assert.deepEqual(opened,[7]);
    f.w._expRender(f.$('expenses-list'),{month_label:'Октябрь',count:1,total_label:'100 ₽',days:[{label:'Сегодня',total_label:'100 ₽',items:[{id:7,receipt:true,emoji:'🍎',note:'Чек',amount_label:'100 ₽'}]}]});
    assert.match(f.$('expenses-list').textContent,/🧾 Чек/);assert.equal(f.$('expenses-list').querySelectorAll('.exp-row').length,1);
  }finally{f.dom.window.close();}
});
