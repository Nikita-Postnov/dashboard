const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright');
const source = fs.readFileSync(process.env.NPCORE_FINANCE_SOURCE || 'miniapp.html','utf8');
const fixture = source.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi,'');
const extract = (start,end) => {
  const a=source.indexOf(start), b=source.indexOf(end,a);
  assert.ok(a>=0&&b>a,start); return source.slice(a,b);
};
const baseline=process.env.NPCORE_FINANCE_BASELINE==='1';
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.NPCORE_CHROMIUM_PATH?{executablePath:process.env.NPCORE_CHROMIUM_PATH}:{})});
  try {
    const page=await browser.newPage({viewport:{width:320,height:800},isMobile:true,hasTouch:true});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('https://npcore.test/**',r=>r.fulfill({contentType:'text/html',body:r.request().url()==='https://npcore.test/'?fixture:'{}'}));
    await page.route(/^(?!https:\/\/npcore\.test)/,r=>r.abort());
    await page.goto('https://npcore.test/');
    await page.evaluate(()=>{
      document.documentElement.classList.remove('np-first-frame-pending');
      window.Telegram={WebApp:{initDataUnsafe:{user:{id:123}},safeAreaInset:{top:0,bottom:24},contentSafeAreaInset:{top:0,bottom:0},onEvent:()=>{}}};
      window.NPNextPersonalStorage=localStorage;window._personalLocal=localStorage;window._CACHE_UID=123;
      window._keepScroll=()=>{};window._kbReset=()=>{};
      window._focusField=field=>{const el=typeof field==='string'?document.getElementById(field):field;el?.focus();};
      window.escHtml=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
      window.toast=()=>{};window.requests=[];
      const sub={id:1,status:'active',name:'Сервис',amount:399,currency:'RUB',amount_label:'399 ₽',next_label:'15 января',next_charge:'2027-01-15',period:'month',period_label:'Каждый месяц',days_left:4,remind_before:2};
      const large={...sub,id:2,name:'Длинное название синтетической ежегодной подписки '+('А'.repeat(22)),amount:123456.78,amount_label:'123 456,78 ₽',period:'year',period_label:'Каждый год'};
      const expense={id:4,emoji:'📦',note:'Покупка',amount:499,amount_label:'499 ₽',day:'2027-01-02',category:'other'};
      const longExpense={...expense,id:5,note:'Синтетическое длинное описание расходов '+('Т'.repeat(35)),amount:123456.78,amount_label:'123 456,78 ₽',category:'connect'};
      const reading={id:8,value_label:'123 456,789',usage_label:'1 234,567',day:'2027-01-02'};
      const meter={id:6,kind:'cold',name:'Вода',emoji:'💧',unit:'м³',last:reading,history:[{...reading,value_label:'123,45',usage_label:'12,345'},reading],done_this_month:true,usage_label:'123,45'};
      const longMeter={...meter,id:7,name:'Длинное имя счётчика для синтетической квартиры',unit:'киловатт-час',last:{...reading,value_label:'123 456 789,123'},history:[{...reading,value_label:'123 456 789,123',usage_label:'12 345 678,123'}]};
      window.testData={
        subs:{ok:true,active:2,next:large,upcoming_label:'123 855,78 ₽',items:[sub,large]},
        expenses:{ok:true,today:'2027-01-02',month_label:'Январь 2027',prev_month:'2026-12',next_month:'2027-02',is_current:true,total_label:'123 955,78 ₽',count:2,categories:[{category:'other',emoji:'📦',title:'Другое',label:'499 ₽',pct:1},{category:'connect',emoji:'📱',title:'Связь и подписки',label:'123 456,78 ₽',pct:99}],days:[{label:'02 января, суббота',total_label:'123 955,78 ₽',items:[expense,longExpense]}]},
        meters:{ok:true,today:'2027-01-02',due:true,copy_text:'synthetic',prefs:{day:15,hhmm:'10:00'},kinds:[{id:'cold',title:'Холодная вода',emoji:'💧',unit:'м³'}],meters:[meter,longMeter]}
      };
      window._cachedJson=async url=>{window.requests.push(url);return window.testData[url.split('/')[2].split('?')[0]];};
      window.currentTab='today';
      document.getElementById('today-ocr')?.setAttribute('hidden','');
      window.showTab=tab=>{
        currentTab=tab;document.body.dataset.npView=tab;
        for(const name of ['today','subs','expenses','meters'])document.getElementById(name+'-list').style.display=name===tab?'':'none';
        const ocr=document.getElementById('today-ocr');if(ocr)ocr.style.display=tab==='today'?'':'none';
        window.NPMiniappNext.onTab(tab);window._layoutFloatingControls?.();
        if(tab==='subs')loadSubs();if(tab==='expenses')loadExpenses();if(tab==='meters')loadMeters();
      };
      document.getElementById('today-list').style.display='';
    });
    await page.evaluate(code=>window.eval(code),extract('function _npPatchList(host, html) {','function _shopPatchDOM'));
    await page.evaluate(code=>window.eval(code),extract('// ─────── SUBS v1:','// Manually maintained, private colleague contacts.'));
    await page.addScriptTag({path:'miniapp_finance.js'});
    await page.addScriptTag({path:'miniapp_next.js'});
    await page.evaluate(code=>window.eval(code),extract('(function floatingControlLayout() {','</script>'));
    await page.evaluate(code=>window.eval(code),extract("(function () {\n  var btn = document.getElementById('scroll-top');",'</script>'));
    const go=async tab=>{
      await page.getByRole('button',{name:'Разделы'}).click();
      await page.locator('.tab[data-tab="'+tab+'"]').click();
      await page.locator('#'+tab+'-list').waitFor({state:'visible'});
      await page.locator('#'+tab+'-list '+({subs:'.subs-item',expenses:'.exp-row',meters:'.mtr-card'}[tab])).first().waitFor();
      await page.evaluate(()=>window.scrollTo(0,0));
    };
    const metrics=async (sel,scope)=>page.evaluate(({sel,scope})=>{
      const root=document.querySelector(scope),rect=root.getBoundingClientRect();
      return [...root.querySelectorAll(sel)].filter(e=>e.getBoundingClientRect().width>0).map(e=>{
        const r=e.getBoundingClientRect(),p=e.parentElement.getBoundingClientRect();
        return {cls:e.className||e.tagName,txt:e.textContent.trim().slice(0,48),w:Math.round(r.width),h:Math.round(r.height),clipped:r.right>rect.right+1||r.left<rect.left-1||r.right>p.right+1||r.left<p.left-1||e.scrollWidth>e.clientWidth+1};
      });
    },{sel,scope});
    for(const width of [320,360,400,768]){
      await page.setViewportSize({width,height:800});
      await go('subs');
      if(!await page.locator('#subs-1').evaluate(e=>e.classList.contains('open')))await page.locator('#subs-1 .subs-row').click();
      const subs=await metrics('.subs-row,.subs-sum button,.subs-acts button,.subs-name,.subs-amt,.subs-sum .big','#subs-list');
      await page.locator('#subs-1 .subs-acts button').filter({hasText:'Изменить'}).click();
      await page.locator('#subs-overlay').waitFor();
      assert.equal(await page.locator('#subs-f-name').inputValue(),'Сервис');
      await page.locator('#subs-overlay button').filter({hasText:'Отмена'}).click();
      await page.locator('.subs-sum button').click();
      await page.locator('#subs-overlay').waitFor();
      assert.equal(await page.locator('#subs-f-name').inputValue(),'');
      await page.locator('#subs-overlay button').filter({hasText:'Отмена'}).click();
      if(width===320&&process.env.NPCORE_FINANCE_SCREENSHOTS)await page.screenshot({path:process.env.NPCORE_FINANCE_SCREENSHOTS+'-subs.png'});
      await go('expenses');
      const exp=await metrics('.exp-nav button,.exp-cat,.exp-row,.exp-cat .r span,.exp-row .n,.exp-row .a,.exp-dh span','#expenses-list');
      await page.locator('.exp-row').first().click();
      await page.locator('#exp-overlay').waitFor();
      assert.equal(await page.locator('#exp-f-note').inputValue(),'Покупка');
      await page.locator('#exp-overlay button').filter({hasText:'Отмена'}).click();
      await page.locator('.exp-cat').first().click();
      assert.equal(await page.locator('.exp-row').count(),1);
      if(!baseline){const r=await page.getByRole('button',{name:'Показать все'}).boundingBox();assert.ok(r.width>=44&&r.height>=44);}
      await page.getByRole('button',{name:'Показать все'}).click();
      assert.equal(await page.locator('.exp-row').count(),2);
      await page.getByRole('button',{name:'Прошлый месяц'}).click();
      await page.waitForFunction(()=>window.requests.includes('/api/expenses?month=2026-12'));
      if(width===320&&process.env.NPCORE_FINANCE_SCREENSHOTS)await page.screenshot({path:process.env.NPCORE_FINANCE_SCREENSHOTS+'-expenses.png'});
      await go('meters');
      if(!await page.locator('#mtr-6').evaluate(e=>e.classList.contains('open')))await page.locator('#mtr-6 .mtr-h').click();
      if(!await page.locator('#mtr-7').evaluate(e=>e.classList.contains('open')))await page.locator('#mtr-7 .mtr-h').click();
      const meters=await metrics('.mtr-h,.mtr-h .n,.mtr-h .v,.mtr-hr button,.mtr-hr .v,.mtr-hr .u,.mtr-set input,.mtr-add,.mtr-acts button','#meters-list');
      if(width===320&&process.env.NPCORE_FINANCE_SCREENSHOTS)await page.screenshot({path:process.env.NPCORE_FINANCE_SCREENSHOTS+'-meters.png'});
      await page.locator('.mtr-acts button').filter({hasText:'Внести показания'}).click();
      await page.locator('#mtr-overlay').waitFor();
      assert.equal(await page.locator('#mtr-r-6').getAttribute('placeholder'),'123 456,789');
      await page.locator('#mtr-overlay button').filter({hasText:'Отмена'}).click();
      const findings={
        subs:subs.filter(m=>m.clipped||(['subs-row','BUTTON'].includes(m.cls)&&(m.h<44||m.w<44))),
        expenses:exp.filter(m=>m.clipped||(['exp-cat','exp-row','BUTTON'].includes(m.cls)&&(m.h<44||m.w<44))),
        meters:meters.filter(m=>m.clipped||(['mtr-h','BUTTON','np-danger-icon','INPUT'].includes(m.cls)&&(m.h<44||m.w<44))||(m.cls==='n'&&m.w<100))
      };
      const name=await page.locator('#mtr-7 .mtr-h .n').boundingBox();
      console.log(width,JSON.stringify(findings),'meterName='+Math.round(name.width)+'x'+Math.round(name.height));
      if(!baseline)assert.deepEqual(findings,{subs:[],expenses:[],meters:[]},'mobile touch targets or card geometry '+width);
    }
    assert.deepEqual(errors,[]);
    console.log('FINANCE_MOBILE_BROWSER_PASS');
  } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exit(1);});
