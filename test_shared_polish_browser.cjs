const assert=require('node:assert/strict'),fs=require('node:fs');
const {chromium}=require('playwright');
const source=fs.readFileSync('miniapp.html','utf8'),workspace=fs.readFileSync('miniapp_workspace.js','utf8');
const extract=(a,b)=>{const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start);return source.slice(start,end);};
(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
 try{
  const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const fixture=source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
  await page.route('https://npcore.test/**',r=>r.fulfill({contentType:'text/html',body:r.request().url()==='https://npcore.test/'?fixture:'{}'}));await page.route(/^(?!https:\/\/npcore\.test)/,r=>r.abort());await page.goto('https://npcore.test/');
  await page.evaluate(({render,done})=>{
   document.documentElement.classList.remove('np-first-frame-pending');
   document.querySelectorAll('body > div').forEach(el=>{if(el.id!=='shared-list')el.style.display='none';});
   const box=document.getElementById('shared-list');box.style.display='';
   window._shOpen=9;window._shReminderBadge=()=>'';window._icon=()=>'';window.toast=()=>{};window.escHtml=s=>{const el=document.createElement('span');el.textContent=s;return el.innerHTML;};window.shPicker=()=>{};
   window.detail={id:9,rev:1,kind:'shop',title:'Продукты',role:'owner',members:[{uid:1,name:'Владелец',role:'owner',me:true,status:'active'},{uid:2,name:'Участник с длинным именем',role:'editor',status:'invited'}],groups:[],items:[{id:7,text:'Огнетушитель',quantity:'2.5',unit:'кг',version:3,done:false,added_by:'Владелец с длинным именем'},{id:8,text:'Сыр',quantity:'1',unit:'кг',version:4,done:true,done_by:'Владелец'}]};
   window._shPost=async(url,method,body)=>{window.sent={url,method,body};Object.assign(detail.items[0],{done:body.done,version:4,done_by:'Владелец'});return{ok:true,queued:true};};
   window._shLoadList=async()=>window._shRenderList(box,detail,null);window.eval(render);window.eval(done);window._shRenderList(box,detail,null);
  },{render:extract('function shQuantityValue(','async function _shPost('),done:extract('// SHARED-LINK-ACTIONS:START','// SHARED-LINK-ACTIONS:END')});
  const checkTitleStyle=async id=>assert.ok(await page.locator('#sh-item-'+id).evaluate(row=>{
   const name=getComputedStyle(row.querySelector('.sh-item-name')),body=getComputedStyle(row.querySelector('.shop-text')),by=getComputedStyle(row.querySelector('.sh-by'));
   return Number(name.fontWeight)>=700&&parseFloat(name.fontSize)>parseFloat(body.fontSize)&&parseFloat(name.fontSize)>parseFloat(by.fontSize)&&Number(by.fontWeight)<700;
  }),'Shared item title must stand out without enlarging metadata');
  await checkTitleStyle(7);await checkTitleStyle(8);
  const titleBackground=id=>page.locator('#sh-item-'+id+' .sh-item-name').evaluate(el=>getComputedStyle(el).backgroundColor);
  assert.equal(await titleBackground(7),'rgba(155, 105, 225, 0.3)');
  assert.equal(await titleBackground(8),'rgba(0, 0, 0, 0)');
  assert.equal(await page.locator('#sh-item-7 .sh-by').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
  assert.match(await page.locator('.sh-progress').textContent(),/Выполнено 1 из 2 · Осталось 1/);
  assert.match(await page.locator('.sh-people-heading').textContent(),/Участники: 1 · ожидают ответа: 1/);
  // The actual shared-list renderer must give titles the first line in both
  // Telegram/VK web and native Android, even with large/serif system text.
  for(const compact of [false,true])for(const kind of ['shop','todo'])for(const grouped of [false,true])for(const font of [15,20,24]){
   await page.evaluate(({compact,kind,grouped,font})=>{
    document.documentElement.classList.toggle('npcore-android-compact',compact);
    detail.kind=kind;detail.groups=grouped?[{id:1,title:'Покупки'}]:[];detail.items.forEach(item=>item.group_id=grouped?1:null);_shRenderList(document.getElementById('shared-list'),detail,null);
    document.querySelectorAll('.sh-item-name').forEach(e=>{e.style.fontSize=font+'px';e.style.fontFamily='Georgia,serif';});
    for(const e of document.querySelectorAll('label[for=sh-add-in],#sh-add-in')){e.style.setProperty('font-size',font+'px','important');e.style.fontFamily='Georgia,serif';}
   },{compact,kind,grouped,font});
   for(const width of [320,360,400,520,768]){
    await page.setViewportSize({width,height:800});
    const geometry=await page.locator('#sh-item-7').evaluate(row=>{
     const title=row.querySelector('.shop-text'),name=title.querySelector('.sh-item-name'),range=document.createRange();
     range.selectNodeContents(name);
     const rect=el=>el.getBoundingClientRect().toJSON();
     return {row:rect(row),title:rect(title),lines:range.getClientRects().length,
      menu:rect(row.querySelector('summary')),buttons:[...row.querySelectorAll('button')].map(rect),overflow:document.documentElement.scrollWidth>innerWidth+1};
    });
    const entry=await page.locator('#sh-add-in').evaluate(input=>{
     const label=input.labels[0],root=input.closest('#shared-list').getBoundingClientRect(),r=input.getBoundingClientRect(),style=getComputedStyle(input);
     const ctx=document.createElement('canvas').getContext('2d');ctx.font=style.fontSize+' '+style.fontFamily;
     const range=document.createRange();range.selectNodeContents(label);
     return {text:label.textContent,placeholder:input.placeholder,inside:[...range.getClientRects()].every(x=>x.left>=root.left-.5&&x.right<=root.right+.5),space:input.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight),needed:ctx.measureText(input.placeholder).width,
       buttons:[...input.parentElement.querySelectorAll('button')].map(b=>b.getBoundingClientRect().toJSON()),input:r.toJSON()};
    });
    assert.equal(entry.text,(kind==='shop'?'Что купить':'Что сделать')+' · несколько через запятую');
    assert.ok(entry.inside&&entry.space>=entry.needed,JSON.stringify({compact,kind,grouped,font,width,entry}));
    assert.ok(entry.buttons.every(b=>b.left>=entry.input.right-.5&&b.width>=43),JSON.stringify(entry));
    const label=JSON.stringify({compact,kind,grouped,font,width,geometry});
    assert.ok(!geometry.overflow,label);
    assert.ok(geometry.lines===1,label);
    if(width<=520){
     assert.ok(geometry.title.width>geometry.row.width*.55,label);
     assert.ok(geometry.menu.left>=geometry.title.right-.5&&geometry.menu.right<=geometry.row.right+.5,label);
     assert.ok(geometry.menu.width>=43&&geometry.menu.height>=43,label);
     assert.ok(geometry.buttons.every(b=>b.width===0&&b.height===0),label);
    }
   }
  }
  // Expanded action buttons must fit their labels, not just be visible.
  for(const compact of [false,true])for(const kind of ['shop','todo'])for(const font of [14,24,30]) {
   await page.evaluate(({compact,kind,font})=>{
    document.documentElement.classList.toggle('npcore-android-compact',compact);
    detail.kind=kind;detail.groups=[];detail.items.forEach(item=>item.group_id=null);
    window._icon=()=>'<svg width="18" height="18" viewBox="0 0 18 18"><path d="M3 3h12v12H3z"/></svg>';
    _shRenderList(document.getElementById('shared-list'),detail,null);
    document.querySelectorAll('.sh-row-menu button').forEach(button=>{button.style.setProperty('font-size',font+'px','important');button.style.setProperty('font-family','Georgia,serif','important');});
   },{compact,kind,font});
   const menu=page.locator('#sh-item-7 .sh-row-menu');
   await menu.locator('summary').click();
   for(const width of [320,360,400,768]) {
    await page.setViewportSize({width,height:800});
    const result=await menu.evaluate(menu=>{
     const buttons=[...menu.querySelectorAll('.sh-menu-actions > button')];
     return buttons.map(button=>{
      const rect=button.getBoundingClientRect(), parent=menu.getBoundingClientRect();
      const worker=document.createTreeWalker(button,NodeFilter.SHOW_TEXT);let node,wordRects=[];
      while((node=worker.nextNode()))for(const match of node.textContent.matchAll(/[А-Яа-яЁё]+/g)){
       const range=document.createRange();range.setStart(node,match.index);range.setEnd(node,match.index+match[0].length);
       wordRects.push([...range.getClientRects()]);
      }
      const style=getComputedStyle(button);
      return {label:button.textContent.trim(),width:rect.width,height:rect.height,basis:style.flexBasis,wrapped:wordRects.some(parts=>parts.length!==1),outside:wordRects.flat().some(r=>r.left<rect.left-.5||r.right>rect.right+.5||r.top<rect.top-.5||r.bottom>rect.bottom+.5),rowOutside:rect.left<parent.left-.5||rect.right>parent.right+.5};
     });
    });
    assert.equal(result.length,3);
    assert.ok(result.every(b=>!b.wrapped&&!b.outside&&!b.rowOutside&&b.height>=43),JSON.stringify({compact,kind,font,width,result}));
   }
   await menu.locator('summary').click();
  }
  await page.evaluate(()=>{document.documentElement.classList.remove('npcore-android-compact');detail.kind='shop';detail.groups=[];detail.items.forEach(item=>item.group_id=null);_shRenderList(document.getElementById('shared-list'),detail,null);});
  await page.setViewportSize({width:360,height:800});
  const search=page.getByRole('searchbox',{name:'Поиск по списку'}),filter=page.getByLabel('Фильтр пунктов');
  await search.fill('огнеТУШИТЕЛЬ');
  assert.equal(await page.locator('#sh-item-7').isVisible(),true);
  assert.equal(await page.locator('#sh-item-8').isVisible(),false);
  assert.match(await page.locator('.sh-filter-result').textContent(),/Найдено: 1/);
  await page.evaluate(()=>{detail.rev++;detail.items.push({id:9,text:'Огнетушитель второй',done:false,quantity:'1',unit:'шт',version:1});_shRenderList(document.getElementById('shared-list'),detail,null);});
  assert.equal(await search.inputValue(),'огнеТУШИТЕЛЬ');assert.equal(await page.locator('#sh-item-9').isVisible(),true);
  assert.equal(await search.evaluate(el=>document.activeElement===el),true);
  await search.fill('нет совпадения');assert.match(await page.locator('.sh-filter-result').textContent(),/Ничего не найдено/);
  await search.fill('');await filter.selectOption('mine');
  assert.match(await page.locator('.sh-filter-result').textContent(),/ответственные ещё не загружены/);
  await page.evaluate(()=>{for(const item of detail.items){const entry=document.querySelector('#sh-item-'+item.id).parentElement,bar=document.createElement('div');bar.className='np-sh-assignment';bar._npAssignmentContext={id:detail.id,detail};bar._npAssignmentItem={assigned_uid:item.id===7?1:null};entry.append(bar);}shApplyFilters();});
  assert.equal(await page.locator('#sh-item-7').isVisible(),true);assert.equal(await page.locator('#sh-item-9').isVisible(),false);
  await filter.selectOption('unassigned');assert.equal(await page.locator('#sh-item-7').isVisible(),false);assert.equal(await page.locator('#sh-item-9').isVisible(),true);
  await filter.selectOption('open');assert.equal(await page.locator('#sh-item-7').isVisible(),true);assert.equal(await page.locator('#sh-item-8').isVisible(),false);
  await filter.selectOption('all');
  const menu=page.locator('#sh-item-7 .sh-row-menu');
  await menu.locator('summary').click();
  assert.equal(await menu.getByRole('button',{name:'Изменить пункт'}).isVisible(),true);
  assert.equal(await menu.getByRole('button',{name:'Удалить пункт'}).isVisible(),true);
  await menu.locator('summary').click();
  await page.evaluate(()=>{detail.items=detail.items.filter(i=>i.id!==9);_shRenderList(document.getElementById('shared-list'),detail,null);});
  await page.locator('#sh-item-7 [role=checkbox]').focus();await page.keyboard.press('Space');
  await page.waitForFunction(()=>document.querySelector('.sh-progress').textContent.includes('Выполнено 2 из 2'));
  assert.deepEqual(await page.evaluate(()=>sent.body),{done:true,version:3});
  assert.equal(await page.locator('#sh-item-7 [role=checkbox]').getAttribute('aria-checked'),'true');
  assert.equal(await page.locator('#sh-item-7').evaluate(el=>getComputedStyle(el).opacity),'1');
  assert.equal(await page.locator('#sh-item-7 .shop-text').evaluate(el=>getComputedStyle(el).textDecorationLine),'none');
  assert.equal(await page.locator('#sh-item-7 .sh-item-name').evaluate(el=>getComputedStyle(el).textDecorationLine),'line-through');
  assert.equal(await titleBackground(7),'rgba(0, 0, 0, 0)');
  // A store visit is a separate, explicit mode, without reducing title width or hiding new products.
  const start=workspace.indexOf('  const storeBusy = new Set()'),end=workspace.indexOf('  // Warn without merging quantities',start);
  const cssLines=workspace.split('\n').filter(line=>line.includes("style.textContent += '.np-store-panel")||line.includes("style.textContent += '#npcore-miniapp body #shared-list.np-store-mode"));
  await page.evaluate(({module,cssLines})=>{
    const W=window.NPWorkspace={snapshot:()=>{},formOpened:()=>{document.getElementById('shared-list')._workspaceContext='shared-list:9';}};
    window.eval('(function(){const W=NPWorkspace;'+module+'})()');
    const style=document.createElement('style');document.head.append(style);
    new Function('style',cssLines.join('\n'))(style);
    document.body.dataset.npView='shared';
    detail.items=[{id:7,text:'Огнетушитель',done:false,quantity:'1',unit:'шт',version:1,added_by:'Я'},
     {id:8,text:'Куплено',done:true,quantity:'1',unit:'шт',version:1,done_by:'Я'},
     {id:9,text:'Новый товар',done:false,quantity:'2',unit:'шт',version:1,added_by:'Другой'}];
    detail.store_visits=[{uid:1,name:'Я',me:true,start_item_id:8,session_id:'a'.repeat(32),expires_at:Date.now()/1000+3600},
      {uid:2,name:'<b>Мария</b>',me:false,expires_at:Date.now()/1000+3600}];
    _shRenderList(document.getElementById('shared-list'),detail,null);
  },{module:workspace.slice(start,end),cssLines});
  assert.equal(await page.locator('#sh-item-8').count(),0);
  await checkTitleStyle(7);
  assert.equal(await page.locator('#sh-item-9 .np-store-new-tag').count(),1);
  assert.equal(await page.locator('#sh-item-7 .np-store-new-tag').count(),0);
  assert.match(await page.locator('.np-store-panel').textContent(),/<b>Мария<\/b>/);
  assert.equal(await page.locator('.np-store-panel b').count(),0);
  assert.equal(await page.getByRole('button',{name:'Завершить покупки'}).count(),1);
  for(const compact of [false,true])for(const width of [320,360,400,768]){
    await page.evaluate(compact=>document.documentElement.classList.toggle('npcore-android-compact',compact),compact);
    await page.setViewportSize({width,height:800});
    const geo=await page.locator('#sh-item-7').evaluate(el=>({check:el.querySelector('.shop-check').getBoundingClientRect().toJSON(),
      title:el.querySelector('.shop-text').getBoundingClientRect().toJSON(),row:el.getBoundingClientRect().toJSON(),
      overflow:document.documentElement.scrollWidth>innerWidth+1}));
    assert.ok(geo.check.width>=43&&geo.check.height>=43&&geo.title.width>geo.row.width*.55&&!geo.overflow,JSON.stringify(geo));
    assert.equal(await page.locator('#sh-item-7 .sh-item-order').isVisible(),false);
  }
  await page.evaluate(()=>{detail.store_visits=[];_shRenderList(document.getElementById('shared-list'),detail,null);});
  await search.fill('огнетушитель');await filter.selectOption('open');
  await page.evaluate(()=>{detail.id=10;_shRenderList(document.getElementById('shared-list'),detail,null);});
  assert.equal(await search.inputValue(),'');assert.equal(await filter.inputValue(),'all');

  assert.equal(await page.locator('#sh-item-8').count(),1);
  assert.equal(await page.getByRole('button',{name:'🛒 Я в магазине'}).count(),1);
  assert.equal(errors.length,0,errors.join('\n'));
  if(process.env.NPCORE_SHARED_SCREENSHOT)await page.screenshot({path:process.env.NPCORE_SHARED_SCREENSHOT,fullPage:false});
  console.log('SHARED_POLISH_BROWSER_PASS');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
