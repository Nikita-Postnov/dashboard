/* Actual receipt UI -> actual FastAPI HTTP -> SQLite -> fresh UI reopening. */
const fs=require('node:fs'),assert=require('node:assert/strict');
const fixtureCode=fs.readFileSync(__dirname+'/test_receipt_expenses.cjs','utf8').split("test('review does not save")[0];
const fixture=new Function('require','__dirname',fixtureCode+';return fixture;')(require,__dirname);
const nativeFetch=global.fetch,origin=process.argv[2],image=fs.readFileSync(process.argv[3]);
(async()=>{
 const f=fixture();try{
  const writes=[];
  f.w.fetch=async(url,options={})=>{
   let body=options.body;
   if(body instanceof f.w.FormData){
    const encoded=new FormData();
    for(const [key,value] of body){
     if(typeof value==='string')encoded.append(key,value);
     else {
      const bytes=await new Promise((resolve,reject)=>{const reader=new f.w.FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsArrayBuffer(value);});
      encoded.append(key,new Blob([bytes],{type:value.type}),value.name);
     }
    }
    body=encoded;
   }
   if(options.method && options.method!=='GET')writes.push([url,options.method]);
   return nativeFetch(origin+url,{...options,body,headers:{...options.headers,'X-Telegram-Init-Data':'uid:111'},signal:undefined});
  };
  f.w._cachedJson=async url=>{const response=await f.w.fetch(url);assert.equal(response.status,200);return response.json();};
  await f.w.NPReceipts.open();
  f.w.NPReceipts.pick({files:[new f.w.File([image],'document.png',{type:'image/png'})]});
  await f.w.NPReceipts.recognize();
  assert.equal(f.$('receipt-save').disabled,false);
  assert.equal(f.$('receipt-amount').value,'123.45');
  assert.match(f.$('receipt-text').textContent,/Молоко/);
  assert.equal((await (await f.w.fetch('/api/expenses')).json()).count,0);
  // Incomplete model extraction requires a visible explicit confirmation, rather than a dead Save.
  f.w.confirm=()=>false;await f.w.NPReceipts.save();assert.equal(writes.length,1);
  f.w.confirm=()=>true;f.$('receipt-save').click();
  for(let i=0;i<80&&f.$('receipt-overlay').classList.contains('show');i++)await new Promise(r=>setTimeout(r,25));
  assert.equal(f.$('receipt-overlay').classList.contains('show'),false,f.$('receipt-status').textContent);
  const saved=await (await f.w.fetch('/api/expenses?month=2026-10')).json();
  assert.equal(saved.count,1);assert.equal(saved.total,123.45);
  const id=saved.days[0].items[0].id;assert.equal(saved.days[0].items[0].receipt,true);
  // Throw away browser state to verify persistence rather than an in-memory fake server response.
  f.dom.window.close();const fresh=fixture();
  try{
   fresh.w.fetch=async(url,options={})=>nativeFetch(origin+url,{...options,headers:{...options.headers,'X-Telegram-Init-Data':'uid:111'},signal:undefined});
   await fresh.w.NPReceipts.open(id);
   assert.equal(fresh.$('receipt-amount').value,'123.45');
   assert.match(fresh.$('receipt-text').textContent,/Молоко/);
   assert.equal(fresh.$('receipt-items').children.length,1);
   fresh.w.NPReceipts.close();assert.equal(fresh.w.localStorage.length,0);
  }finally{fresh.dom.window.close();}
  console.log('PASS: real receipt recognize, confirm, save, SQLite total and fresh browser reopen');
 }finally{f.dom.window.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
