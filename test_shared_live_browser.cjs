const assert = require('node:assert/strict');
const fs = require('node:fs');
const {chromium} = require('playwright');
const html = fs.readFileSync('miniapp.html','utf8');
const workspace = fs.readFileSync('miniapp_workspace.js','utf8');
const excerpt = (s,a,b) => {
  const start=s.indexOf(a),end=s.indexOf(b,start);
  assert.ok(start>=0&&end>start,a);
  return s.slice(start,end);
};
const fixture=html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
const render=excerpt(html,'function shQuantityValue(','async function _shPost(');
const load=excerpt(html,'async function _shLoadList(force)','async function _shInvitable(');
const live=excerpt(workspace,'  let sharedLiveJob =','  // Объединяем параллельные запросы');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
  const state={ok:true,id:9,rev:1,kind:'shop',title:'Продукты',role:'owner',members:[
    {uid:1,name:'Никита',status:'active',role:'owner',me:true},
    {uid:2,name:'Соня',status:'active',role:'editor'}],groups:[],
    items:[{id:7,text:'Хлеб',quantity:'1',unit:'шт',version:1,done:false,added_by:'Никита'}]};
  const errors=[], waits=[], clients=[];
  let unavailable=false, revoked=false, closing=false;
  async function client(identity){
    const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
    clients.push(page);page.on('pageerror',err=>errors.push(err.message));
    await page.route('https://npcore.test/**',async route=>{
      const url=new URL(route.request().url()),rev=Number(url.searchParams.get('rev'));
      const json=(data,status=200)=>route.fulfill({json:data,status}).catch(()=>{});
      if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:fixture});
      if (url.pathname==='/api/shared/9/changes') {
        const request={identity,rev,started:Date.now()};waits.push(request);
        if(unavailable)return json({ok:false},503);
        while(!closing && !unavailable && !revoked && state.rev===rev && Date.now()-request.started<20000)await pause(25);
        if(closing)return route.abort().catch(()=>{});
        return unavailable?json({ok:false},503):revoked?json({ok:false},403):json({ok:true,rev:state.rev});
      }
      if(url.pathname==='/api/shared/9') {
        if(revoked)return json({ok:false},403);
        if(url.searchParams.has('rev')&&rev===state.rev)return json({ok:true,unchanged:true,rev});
        return json(state);
      }
      return json({});
    });
    await page.route(/^(?!https:\/\/npcore\.test)/,route=>route.abort());
    await page.goto('https://npcore.test/');
    await page.evaluate(({render,load,live})=>{
      document.documentElement.classList.remove('np-first-frame-pending');
      document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='shared-list')el.style.display='none';});
      const box=document.getElementById('shared-list');box.style.display='';
      document.body.dataset.npView='shared';
      window._shOpen=9;window._shRev=-1;window._shPicker=false;
      window._shReminderBadge=()=>'';window._icon=()=>'';window.toast=()=>{};
      window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};
      window.NPWorkspace={
        snapshot:()=>{},deferRender:()=>false,formOpened:()=>{box._workspaceContext='shared-list:'+window._shOpen;},
        readJson:async url=>{const r=await fetch(url);if(!r.ok){const e=Error('Unavailable');e.status=r.status;throw e;}return r.json();}
      };
      window.eval(render);window.eval(load);
      window.eval('(function(){const W=NPWorkspace;let readAuthBlocked=false;const owned=()=>true;'+live+
        ';window.stopLiveForTest=stopSharedLive;})();');
      return _shLoadList(true);
    },{render,load,live});
    await page.waitForFunction(()=>window._shRev===1);
    return page;
  }
  try{
    const first=await client(1),second=await client(2);
    await first.locator('#sh-add-in').fill('Незаконченный текст');
    await first.locator('#sh-add-in').focus();
    await first.locator('#sh-add-in').evaluate(input=>{input.setSelectionRange(3,8);window.originalInput=input;});
    for(let i=0;i<100&&waits.length<2;i++)await pause(25);
    assert.ok(waits.some(x=>x.identity===1)&&waits.some(x=>x.identity===2));
    const search=second.getByRole('searchbox',{name:'Поиск по списку'});
    await search.fill('молоко');assert.equal(await second.locator('#sh-item-7').isVisible(),false);
    assert.match(await second.locator('.sh-filter-result').textContent(),/Ничего не найдено/);
    // Both clients have an outstanding wait before the independent writer.
    const start=Date.now();state.items.push({id:8,text:'Молоко',quantity:'2',unit:'л',version:1,done:false,added_by:'Соня'});state.rev++;
    await Promise.all([first,second].map(p=>p.waitForFunction(()=>document.querySelector('#sh-item-8')&&window._shRev===2,{},{timeout:5000})));
    const elapsed=Date.now()-start;
    assert.ok(elapsed<5000,'No 15-second polling delay');
    assert.equal(await first.locator('#sh-add-in').inputValue(),'Незаконченный текст');
    assert.deepEqual(await first.evaluate(()=>[document.activeElement===originalInput,originalInput.selectionStart,originalInput.selectionEnd]),[true,3,8]);
    assert.equal(await search.inputValue(),'молоко');
    assert.equal(await search.evaluate(el=>document.activeElement===el),true);
    assert.equal(await second.locator('#sh-item-8').isVisible(),true);
    assert.equal(await second.locator('#sh-item-7').isVisible(),false);
    await search.fill('');
    await second.locator('#sh-item-8 summary').click();
    assert.equal(await second.locator('#sh-item-8 .sh-row-menu').getAttribute('open'),'');
    // Marking an item is also delivered and existing controls remain usable.
    state.items[0].done=true;state.items[0].done_by='Соня';state.items[0].version++;state.rev++;
    await first.waitForFunction(()=>document.querySelector('#sh-item-7 [role=checkbox]').getAttribute('aria-checked')==='true');
    await second.waitForFunction(()=>window._shRev===3);
    assert.equal(await second.locator('#sh-item-8 .sh-row-menu').getAttribute('open'),'');
    // No requests/re-render after navigating away; returning does a regular
    // refresh before starting another watch.
    await first.evaluate(()=>{document.body.dataset.npView='notes';NPWorkspace.sharedLive();});
    state.items[1].quantity='3';state.rev++;
    await second.waitForFunction(()=>window._shRev===4);
    await pause(500);
    assert.equal(await first.evaluate(()=>window._shRev),3);
    await first.evaluate(()=>{document.body.dataset.npView='shared';return _shLoadList(true);});
    assert.equal(await first.evaluate(()=>window._shRev),4);
    // Unsupported route/network failure: back off, keep normal refresh.
    unavailable=true;
    await pause(600);
    const before=waits.length;
    state.items[1].quantity='4';state.rev++;
    await second.evaluate(()=>_shLoadList(false));
    assert.equal(await second.evaluate(()=>window._shRev),5);
    await pause(500);assert.equal(waits.length,before);
    assert.equal(errors.length,0,errors.join('\n'));
    console.log('SHARED_LIVE_BROWSER_PASS; two clients updated in '+elapsed+' ms');
  }finally{
    closing=true;
    await Promise.all(clients.map(p=>p.close().catch(()=>{})));
    await browser.close();
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
