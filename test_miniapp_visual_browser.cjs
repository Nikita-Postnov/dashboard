const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const source = fs.readFileSync('miniapp.html','utf8');
const fixture = source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
const extract = (start,end) => {
  const a=source.indexOf(start), b=source.indexOf(end,a);
  assert.ok(a>=0&&b>a,start); return source.slice(a,b);
};
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
  try {
    const page=await browser.newPage({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://npcore.test/**',r=>r.fulfill({contentType:'text/html',body:r.request().url()==='https://npcore.test/'?fixture:'{}'}));
    await page.route(/^(?!https:\/\/npcore\.test)/,r=>r.abort());
    await page.goto('https://npcore.test/');
    await page.evaluate(()=>{
      document.documentElement.classList.remove('np-first-frame-pending');
      window.Telegram={WebApp:{initDataUnsafe:{user:{id:123}},safeAreaInset:{top:0,bottom:24},contentSafeAreaInset:{top:0,bottom:0},onEvent:()=>{}}};
      window.NPNextPersonalStorage=localStorage;
      localStorage.setItem('qadd_fab_pos_v1',JSON.stringify({fx:.79,fy:.38}));
      window.currentTab='today';
      window.showTab=tab=>{
        window.currentTab=tab;document.body.dataset.npView=tab;
        document.getElementById('today-list').style.display=tab==='today'?'':'none';
        document.getElementById('notes-list').style.display=tab==='notes'?'':'none';
        document.getElementById('fab').style.display=tab==='notes'?'':'none';
        window.NPMiniappNext.onTab(tab);window._layoutFloatingControls?.();
      };
      window.qaddOpen=()=>window.clicked='quick';
      window.openCreateModal=()=>window.clicked='create';
      document.getElementById('today-list').style.display='';
      document.getElementById('fs-btn').style.display='block';
      document.getElementById('notes-list').innerHTML=Array.from({length:12},(_,i)=>
        '<div class="card"><div class="text record-text">Синтетическая заметка '+i+'<br>Очень длинное предложение с несколькими словами для проверки переносов и читаемости. Условная строка '+('Х'.repeat(65))+
        '</div><div class="meta">2026-01-01</div><div class="actions"><button class="icon-btn">✎</button><button class="icon-btn">♧</button><button class="record-more-button">⋯ Ещё</button></div></div>').join('');
      // Simulate the user's chosen larger serif typography, without any real records.
      document.head.insertAdjacentHTML('beforeend','<style>#npcore-miniapp body{font-family:Georgia,serif!important}#npcore-miniapp body .card .text{font-size:19px!important;line-height:1.6!important}</style>');
    });
    await page.addScriptTag({path:'miniapp_next.js'});
    await page.evaluate(code=>window.eval(code),extract('(function () {\n  var KEY = \'qadd_fab_pos_v1\'','//НП: При открытии быстрого добавления')+'\n'+extract('(function floatingControlLayout() {','</script>'));
    await page.evaluate(code=>window.eval(code),extract('(function () {\n  var btn = document.getElementById(\'scroll-top\');','</script>'));
    await page.getByRole('button',{name:'Разделы'}).click();
    await page.locator('.tab[data-tab="notes"]').click();
    for(const width of [320,360,400,768]){
      await page.setViewportSize({width,height:800});
      await page.evaluate(()=>window.scrollTo(0,420));
      await page.waitForFunction(()=>document.body.hasAttribute('data-np-float-dock')&&getComputedStyle(document.getElementById('scroll-top')).visibility==='visible'&&getComputedStyle(document.getElementById('scroll-top')).display!=='none');
      const geometry=await page.evaluate(()=>{
        const rect=id=>document.getElementById(id).getBoundingClientRect();
        const controls=['qadd-fab','fab','scroll-top'].map(id=>({id,r:rect(id).toJSON()}));
        const dockHeight=parseFloat(getComputedStyle(document.body).getPropertyValue('--np-float-dock-height'));
        const hitNames=controls.map(({r})=>document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.id);
        return {controls,dockHeight,hitNames,body:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth,header:[rect('conn-badge').bottom,rect('fs-btn').bottom,rect('np-next-menu-button').top],rowWidth:document.querySelector('.card .text').clientWidth,rowScroll:document.querySelector('.card .text').scrollWidth,rail: getComputedStyle(document.body,'::after').backgroundColor};
      });
      assert.equal(geometry.body,geometry.viewport,'page overflow at '+width);
      assert.ok(geometry.rowScroll<=geometry.rowWidth+1,'long text overflows at '+width);
      assert.ok(geometry.header[2]>=Math.max(...geometry.header.slice(0,2)),'header covers menu at '+width);
      assert.deepEqual(geometry.hitNames,['qadd-fab','fab','scroll-top'],'buttons not clickable at '+width);
      assert.notEqual(geometry.rail,'rgba(0, 0, 0, 0)','rail must have opaque background');
      for(const {r} of geometry.controls){
        assert.ok(r.width>=44&&r.height>=44&&r.left>=0&&r.right<=width&&r.top>=800-geometry.dockHeight&&r.bottom<=800-32,'control escapes safe rail '+width+' '+JSON.stringify(r));
      }
      for(const [a,b] of [[0,1],[0,2],[1,2]]){
        const x=geometry.controls[a].r,y=geometry.controls[b].r;
        assert.ok(x.right+9<=y.left||y.right+9<=x.left,'controls overlap '+width);
      }
      // Last record's actions must scroll completely above the rail.
      await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
      await page.waitForFunction(()=>window.scrollY>500);
      assert.ok(await page.evaluate(()=>document.querySelector('#notes-list .card:last-child .actions').getBoundingClientRect().bottom<=innerHeight-parseFloat(getComputedStyle(document.body).getPropertyValue('--np-float-dock-height'))+1),'last card is covered '+width);
    }
    await page.setViewportSize({width:360,height:800});
    await page.locator('#qadd-fab').click();
    assert.equal(await page.evaluate(()=>window.clicked),'quick');
    await page.locator('#fab').click();
    assert.equal(await page.evaluate(()=>window.clicked),'create');
    await page.evaluate(()=>document.getElementById('sel-bar').classList.add('show'));
    await page.waitForFunction(()=>!document.body.hasAttribute('data-np-float-dock')&&getComputedStyle(document.getElementById('qadd-fab')).visibility==='hidden');
    await page.evaluate(()=>document.getElementById('sel-bar').classList.remove('show'));
    await page.waitForFunction(()=>document.body.hasAttribute('data-np-float-dock'));
    await page.evaluate(()=>document.getElementById('qadd-ov').classList.add('show'));
    await page.waitForFunction(()=>!document.body.hasAttribute('data-np-float-dock'));
    await page.evaluate(()=>document.getElementById('qadd-ov').classList.remove('show'));
    await page.waitForFunction(()=>document.body.hasAttribute('data-np-float-dock'));
    const box=await page.locator('#qadd-fab').boundingBox();
    await page.mouse.move(box.x+22,box.y+22);await page.mouse.down();await page.mouse.move(42,box.y-160,{steps:10});await page.mouse.up();
    await page.waitForFunction(()=>typeof JSON.parse(localStorage.getItem('qadd_fab_mobile_x_v1'))==='number');
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('qadd_fab_pos_v1'))),{fx:.79,fy:.38},'desktop position changed by mobile drag');
    const dragged=await page.locator('#qadd-fab').boundingBox();
    assert.ok(dragged.y>=700&&dragged.x<100,'mobile drag should remain on rail');
    await page.setViewportSize({width:1024,height:800});
    await page.waitForFunction(()=>!document.body.hasAttribute('data-np-float-dock'));
    const desktop=await page.locator('#qadd-fab').boundingBox();
    assert.ok(desktop.y<500,'desktop position not restored');
    assert.deepEqual(errors,[]);
    console.log('VISUAL_BROWSER_PASS widths=320,360,400,768 desktop=1024 safe-inset=24');
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exit(1);});
