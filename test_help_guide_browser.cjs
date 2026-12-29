const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8'),reference=fs.readFileSync('miniapp_reference.js','utf8');
const guide=JSON.parse(reference.match(/const GUIDE = (\[[\s\S]*?\n\]);/)[1]);
const practice=JSON.parse(reference.match(/const GUIDE_PRACTICE = (\{[\s\S]*?\n\});/)[1]);
assert.equal(Object.keys(practice).length,105);
const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
 for(const owner of [true,false]){
  const page=await browser.newPage({viewport:{width:320,height:780},isMobile:true,hasTouch:true});
  const requests=[],errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('https://npcore.test/**',async route=>{
   const url=new URL(route.request().url());
   if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:fixture});
   if(url.pathname.startsWith('/miniapp/help-shot/')){requests.push(url.pathname);const file='miniapp_help_screens/'+url.pathname.split('/').pop();return route.fulfill({contentType:'image/jpeg',body:fs.readFileSync(file)});}
   if(url.pathname==='/api/help'){requests.push(url.pathname);return route.fulfill({json:{pages:['━━━━ Общее ━━━━','/lists — Общие списки','/help — Помощь']}});}
   if(url.pathname.startsWith('/api/'))requests.push(url.pathname);
   return route.fulfill({status:404});
  });
  await page.route(/^(?!https:\/\/npcore\.test)/,route=>route.abort());await page.goto('https://npcore.test/');
  // Ignore only static markup's own initial requests, before the guide mounts.
  requests.length=0;
  await page.evaluate(({reference,owner})=>{
   document.documentElement.classList.remove('np-first-frame-pending');document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='help-list')el.style.display='none';});document.getElementById('help-list').style.display='';
   window._monitorOwner=()=>owner;window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};
   window.NPLazyModules={register:(key,exports)=>{window.loadGuide=exports.help;}};
   window.openAttachLightbox=(url,name)=>{window.__zoom={url,name};};window.showTab=tab=>window.__openedTab=tab;window._androidConnectHtml=()=>'';window._androidConnectBind=()=>{};
   window.eval(reference);window.loadGuide();
  },{reference,owner});
  assert.equal(await page.locator('[data-help-id]').count(),owner?43:38);
  assert.equal(requests.length,0);
  assert.equal(await page.locator('#np-help-guide img').count(),0);
  assert.equal(await page.locator('.np-help-group[open]').count(),0);
  assert.equal(await page.locator('[data-help-shortcut]').count(),6);
  // Exercise every authored non-shortcut practice in the real guide DOM,
  // both as owner and as guest (admin-only articles are excluded for guests).
  const exercised=await page.evaluate(({guide,practice,owner})=>{
    const checked=[];
    const assert=(ok,message)=>{if(!ok)throw Error(message);};
    for(const row of guide.filter(row=>owner||!row.owner)){
      const entry=document.querySelector('[data-help-id="'+row.id+'"]');
      assert(entry,'Missing guide article '+row.id);entry.click();
      for(const [index,topic] of row.topics.entries()){
        const key=row.id+':'+index,exercise=practice[key];
        if(!exercise)continue;
        const select=document.querySelector('#np-help-topic-select');
        select.value=String(index);select.dispatchEvent(new Event('change'));
        const demo=document.querySelector('.np-help-demo');
        assert(demo&&demo.textContent.includes(exercise[0]),'Practice missing '+key);
        const choices=[...demo.querySelectorAll('[data-help-demo-choice]')];
        assert(choices.length===2,'Invalid choices '+key);
        const wrong=choices.find(b=>b.textContent===exercise[2]);wrong.click();
        assert(demo.querySelector('[role="status"]').textContent.includes('Попробуй другой вариант'),'Wrong feedback '+key);
        const right=choices.find(b=>b.textContent===exercise[1]);right.click();
        assert(demo.querySelector('[role="status"]').textContent===exercise[3],'Correct feedback '+key);
        demo.querySelector('[data-help-demo-next]').click();
        assert(demo.querySelector('[role="status"]').textContent.includes('Готово'),'Completion missing '+key);
        checked.push(key);
      }
      document.querySelector('.np-help-top button').click();
    }
    return checked;
  },{guide,practice,owner});
  assert.equal(exercised.length,Object.keys(practice).filter(key=>owner||!guide.find(row=>row.id===key.split(':')[0]).owner).length);
  assert.equal(new Set(exercised).size,exercised.length);
  assert.equal(requests.filter(path=>path.startsWith('/api/')).length,0);

  await page.locator('[data-help-shortcut="reminders:0"]').click();
  assert.equal(await page.locator('[data-help-topic="0"]').count(),1);
  assert.match(await page.locator('.np-help-demo').innerText(),/реальные записи и уведомления не создаются/);
  await page.locator('[data-help-demo-choice="0"]').click();
  assert.match(await page.locator('.np-help-demo [role="status"]').innerText(),/Попробуй другой вариант/);
  for(const answer of ['1','0','0']){
    await page.locator('[data-help-demo-choice="'+answer+'"]').click();
    await page.locator('[data-help-demo-next]').click();
  }
  assert.match(await page.locator('.np-help-demo [role="status"]').innerText(),/Готово/);
  assert.equal(await page.locator('[data-help-topic]').count(),1);
  await page.locator('#np-help-topic-select').selectOption('2');
  assert.match(await page.locator('[data-help-topic="2"]').innerText(),/Геонапоминание/);
  await page.getByRole('button',{name:'Дальше ›',exact:true}).click();
  assert.equal(await page.locator('#np-help-topic-select').inputValue(),'3');
  await page.getByRole('button',{name:'Открыть раздел',exact:true}).click();
  assert.equal(await page.evaluate(()=>__openedTab),'reminders');
  await page.getByText('К списку разделов',{exact:false}).click();
  for(const [shortcut,answers] of [
    ['todos:0',['0','1','0']],['shared:0',['0','1','0']],['shared:4',['0','1','1']],
    ['checks:2',['1','1','1']],['quickadd:0',['0','0','1']]
  ]){
    await page.locator('[data-help-shortcut="'+shortcut+'"]').click();
    for(const answer of answers){
      await page.locator('[data-help-demo-choice="'+answer+'"]').click();
      await page.locator('[data-help-demo-next]').click();
    }
    assert.match(await page.locator('.np-help-demo [role="status"]').innerText(),/Готово/);
    await page.getByText('К списку разделов',{exact:false}).click();
  }
  assert.equal(requests.filter(x=>x.startsWith('/api/')).length,0);
  await page.locator('#help-search').fill('как закрепить задачу?');
  assert.equal(await page.locator('[data-help-id="todos"]').count(),1);
  await page.locator('[data-help-match="todos:2"]').click();
  assert.match(await page.locator('[data-help-topic="2"]').innerText(),/Закрепление/);
  await page.getByText('К списку разделов',{exact:false}).click();

  await page.locator('#help-search').fill('как создать суперсет?');
  assert.equal(await page.locator('[data-help-id="checks"]').count(),1);
  await page.locator('[data-help-id="checks"]').click();
  assert.match(await page.locator('[data-help-article="checks"]').textContent(),/круг/);
  await page.locator('#np-help-guide figure img').first().scrollIntoViewIfNeeded();
  await page.waitForFunction(()=>document.querySelector('#np-help-guide figure img').naturalWidth===390);
  await page.locator('#np-help-guide figure button').first().click();assert.match(await page.evaluate(()=>__zoom.url),/checks.jpg/);
  for(const width of [320,360,400,768]){await page.setViewportSize({width,height:780});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));}
  await page.getByText('К списку разделов',{exact:false}).click();await page.locator('#help-search').fill('Я в магазине');
  await page.locator('[data-help-id="shared"]').click();assert.match(await page.locator('[data-help-article="shared"]').textContent(),/1–2 секунды/);
  await page.getByText('К списку разделов',{exact:false}).click();await page.locator('#help-search').fill('пароли');
  assert.equal(await page.locator('[data-help-id="vault"]').count(),owner?1:0);
  await page.locator('#np-help-commands').click();await page.locator('#help-search').fill('/lists');await page.locator('[data-cmd="/lists"]').waitFor();assert.ok(requests.includes('/api/help'));
  assert.equal(errors.length,0,errors.join('\n'));await page.close();
 }
 console.log('HELP_GUIDE_BROWSER_PASS');
 }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
