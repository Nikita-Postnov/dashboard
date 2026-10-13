const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8'),css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));
function fixture(markup){return new JSDOM('<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'+markup+'</body></html>');}
function themedRules(dom,element){return [...dom.window.document.styleSheets[0].cssRules].filter(rule=>rule.selectorText?.startsWith('#npcore-miniapp')&&element.matches(rule.selectorText));}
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
 try{const all=dom.window.document.querySelectorAll('button');assert.equal(dom.window.getComputedStyle(all[0]).getPropertyValue('--np-control-background'),'var(--btn)');assert.equal(dom.window.getComputedStyle(all[1]).getPropertyValue('--np-control-background'),'var(--btn)');assert.equal(dom.window.getComputedStyle(all[2]).color,'rgb(255, 139, 139)');assert.equal(dom.window.getComputedStyle(all[3]).opacity,'0.45');}finally{dom.window.close();}
});
