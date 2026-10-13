const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8'),css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
function fixture(markup){return new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+markup+'</body></html>');}
function themedRules(dom,element){return [...dom.window.document.styleSheets[0].cssRules].filter(rule=>rule.selectorText?.startsWith('#npcore-miniapp')&&element.matches(rule.selectorText));}
test('control theme follows Telegram changes even when the OS theme is opposite',()=>{
 const source=html.slice(html.indexOf('(function syncControlTheme()'),html.indexOf('</script>',html.indexOf('(function syncControlTheme()')));
 const dom=fixture('<button class="colleague-delete">Удалить</button><select><option>Тип</option></select>'),w=dom.window;
 let themeChanged,osChanged;
 try{w.matchMedia=()=>({matches:true,addEventListener:(name,fn)=>{osChanged=fn;}});w.Telegram={WebApp:{colorScheme:'light',onEvent:(name,fn)=>{assert.equal(name,'themeChanged');themeChanged=fn;}}};
 // Run the production hook with this window and document without loading the application.
 Function('window','document',source)(w,w.document);
 assert.equal(w.document.documentElement.dataset.npTheme,'light');osChanged();assert.equal(w.document.documentElement.dataset.npTheme,'light');
 w.Telegram.WebApp.colorScheme='dark';themeChanged();assert.equal(w.document.documentElement.dataset.npTheme,'dark');
 w.Telegram.WebApp.colorScheme='light';themeChanged();assert.equal(w.document.documentElement.dataset.npTheme,'light');
 w.Telegram=undefined;w.matchMedia=()=>({matches:false,addEventListener:()=>{}});Function('window','document',source)(w,w.document);assert.equal(w.document.documentElement.dataset.npTheme,'light');
 const light=[...w.document.styleSheets[0].cssRules].find(r=>r.selectorText===':root[data-np-theme="light"]');assert.equal(light.style.getPropertyValue('--np-color-scheme'),'light');
 const danger=themedRules(dom,w.document.querySelector('button')).find(r=>r.style.getPropertyValue('--np-control-foreground')==='var(--np-danger-text)');assert.ok(danger);assert.equal(danger.style.getPropertyPriority('color'),'important');
 }finally{w.close();}
});
test('danger text has readable contrast on both light and dark control backgrounds',()=>{
 const dom=fixture('');
 const rgb=hex=>hex.replace('#','').match(/../g).map(x=>parseInt(x,16));
 const luminance=c=>c.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((s,x,i)=>s+x*[.2126,.7152,.0722][i],0);
 try{for(const [theme,bg] of [['light','#ffffff'],['light','#f0f0f0'],['dark','#0e1116'],['dark','#1c1e26']]){
 const root=[...dom.window.document.styleSheets[0].cssRules].find(r=>r.selectorText===':root');
 const light=[...dom.window.document.styleSheets[0].cssRules].find(r=>r.selectorText===':root[data-np-theme="light"]');
 const fg=rgb((theme==='light'?light:root).style.getPropertyValue('--np-danger-text').trim());
 const tint=root.style.getPropertyValue('--np-danger-background').match(/[\d.]+/g).map(Number);
 const background=rgb(bg).map((v,i)=>v*(1-tint[3])+tint[i]*tint[3]);
 const a=luminance(fg),b=luminance(background),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
 assert.ok(ratio>=4.5,`${theme} on ${bg}: ${ratio}`);
 }}finally{dom.window.close();}
});
test('native and dynamically created buttons share Expenses control geometry, including dialogs',()=>{
 const dom=fixture('<div class="receipt-toolbar"><button class="btn-secondary">Чек</button></div><div id="colleagues-list"><button>Добавить коллегу</button></div><div class="workspace-sheet"><button class="btn-primary">Сохранить</button></div><button class="sys-btn">Система</button>');
 try{const button=dom.window.document.createElement('button');button.style.cssText='background:white;border-radius:25px;border:2px solid black';dom.window.document.body.append(button);
 for(const element of dom.window.document.querySelectorAll('button')){const rules=themedRules(dom,element);assert.ok(rules.some(rule=>rule.style.getPropertyValue('border-radius')==='8px'&&rule.style.getPropertyPriority('border-radius')==='important'));assert.ok(rules.some(rule=>rule.style.getPropertyPriority('background')==='important'));assert.ok(rules.some(rule=>rule.style.getPropertyValue('font-size')==='14px'));}
 const reference=dom.window.getComputedStyle(dom.window.document.querySelector('.receipt-toolbar button'));
 assert.equal(reference.borderRadius,'8px');assert.equal(reference.fontSize,'14px');
 // jsdom does not implement stylesheet !important over inline declarations;
 // for those controls inspect the matching production rules and their priority.
 }finally{dom.window.close();}
});
test('every select uses Notes sort spacing, border and typography despite old per-tab styles',()=>{
 const dom=fixture('<div id="notes-filter"><select id="notes-sort"><option>Закреплённые сверху</option></select></div><div class="wt-acts"><select><option>30 мин</option></select></div><select style="border-radius:20px;background:white;font-size:20px"><option>Тип</option></select>');
 try{for(const select of dom.window.document.querySelectorAll('select')){const rule=themedRules(dom,select).find(rule=>rule.style.getPropertyValue('padding')==='7px 10px');assert.ok(rule);assert.equal(rule.style.getPropertyValue('border-radius'),'8px');assert.equal(rule.style.getPropertyValue('border'),'1px solid var(--border)');assert.equal(rule.style.getPropertyPriority('padding'),'important');assert.equal(rule.style.getPropertyValue('font-size'),'14px');}const first=dom.window.getComputedStyle(dom.window.document.querySelector('#notes-sort'));assert.equal(first.borderRadius,'8px');assert.equal(first.padding,'7px 10px');}finally{dom.window.close();}
});
test('primary, selected, dangerous and disabled controls retain distinguishable states',()=>{
 const dom=fixture('<button class="btn-primary">Сохранить</button><button class="tab active">Сегодня</button><button class="colleague-delete">Удалить</button><button disabled>Сохранить</button>');
 try{const all=dom.window.document.querySelectorAll('button');assert.equal(dom.window.getComputedStyle(all[0]).getPropertyValue('--np-control-background'),'var(--btn)');assert.equal(dom.window.getComputedStyle(all[1]).getPropertyValue('--np-control-background'),'var(--btn)');assert.equal(dom.window.getComputedStyle(all[2]).getPropertyValue('--np-control-foreground'),'var(--np-danger-text)');assert.equal(dom.window.getComputedStyle(all[3]).opacity,'0.45');}finally{dom.window.close();}
});
