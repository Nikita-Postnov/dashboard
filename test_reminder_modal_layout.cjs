'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');

const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const css=html.slice(html.indexOf('<style>')+7,html.indexOf('</style>'));

function fixture(width) {
  const markup='<html id="npcore-miniapp"><head><style>'+css+'</style></head><body>'
    +'<div id="modal-overlay" class="modal-overlay show"><div class="modal">'
    +['rem-cal','rem-cal2'].map((id,i)=>'<div id="'+id+'"><div style="display:grid;grid-template-columns:repeat(7,1fr);gap:3px">'
      +'<button onclick="'+(i?'_cal2PickDay(14)':'_calPickDay(14)')+'" style="padding:8px 0;font-size:14px">14</button>'
      +'<button onclick="'+(i?'_cal2PickDay(30)':'_calPickDay(30)')+'" style="padding:8px 0;font-size:14px">30</button>'
      +'</div></div>').join('')
    +'<div id="rem-attach-sec"><div style="display:flex;justify-content:space-between;align-items:center">'
    +'<span>📎 Вложения</span><button class="icon-btn">+ Файл</button></div></div>'
    +'</div></div></body></html>';
  const dom=new JSDOM(markup),w=dom.window;
  w.document.documentElement.style.width=width+'px';
  return{dom,w,by:selector=>w.getComputedStyle(w.document.querySelector(selector))};
}

test('both reminder calendars keep date numbers unbroken at phone widths',()=>{
  for(const width of [320,360,390,412]) {
    const f=fixture(width);
    try {
      for(const id of ['rem-cal','rem-cal2']) {
        //НП: JSDOM оставляет inline-сетку в getComputedStyle даже при CSS !important.
        //НП: Проверяем приоритет настоящего правила, которое браузер применяет поверх inline.
        const grid=f.w.document.querySelector('#'+id+' > div');
        assert.equal(grid.style.gridTemplateColumns,'repeat(7,1fr)');
        const rule=Array.from(f.w.document.styleSheets[0].cssRules).find(item=>
          item.selectorText?.includes(':is(#rem-cal,#rem-cal2) > div[style*="display:grid"]'));
        assert.ok(rule,'mobile calendar grid override exists');
        assert.match(rule.style.getPropertyValue('grid-template-columns'),/repeat\(7,\s*minmax\(0,\s*1fr\)\)/,id+' columns '+width);
        assert.equal(rule.style.getPropertyPriority('grid-template-columns'),'important',id+' priority '+width);
        //НП: Браузер применяет !important поверх встроенного padding, но JSDOM показывает inline-значение.
        const dayRule=Array.from(f.w.document.styleSheets[0].cssRules).find(item=>
          item.selectorText?.includes('#'+id+' button[onclick^="'+(id==='rem-cal'?'_calPickDay(':'_cal2PickDay(')+'"]'));
        assert.ok(dayRule,id+' date-button style exists');
        for(const [property,value] of [['padding','0'],['font-size','13px']]) {
          assert.equal(dayRule.style.getPropertyValue(property),value,id+' '+property+' '+width);
          assert.equal(dayRule.style.getPropertyPriority(property),'important',id+' '+property+' priority '+width);
        }
        for(const day of [14,30]) {
          const node=f.w.document.querySelector('#'+id+' button[onclick$="('+day+')"]');
          assert.ok(node.matches(dayRule.selectorText),id+' day '+day+' style selector matches');
          const button=f.w.getComputedStyle(node);
          assert.equal(button.whiteSpace,'nowrap',id+' day '+day+' '+width);
          assert.equal(button.overflowWrap,'normal',id+' day '+day+' '+width);
          assert.equal(button.wordBreak,'normal',id+' day '+day+' '+width);
          assert.match(button.minWidth,/^0(?:px)?$/,id+' day '+day+' '+width);
          assert.equal(button.width,'100%',id+' day '+day+' '+width);
        }
      }
    } finally {f.dom.window.close();}
  }
});

test('reminder attachment picker keeps the full File label on phones',()=>{
  for(const width of [320,360,390,412]) {
    const f=fixture(width);
    try {
      const row=f.by('#rem-attach-sec > div:first-child');
      const button=f.by('#rem-attach-sec button.icon-btn');
      assert.equal(row.flexWrap,'nowrap');
      assert.equal(button.whiteSpace,'nowrap');
      assert.equal(button.wordBreak,'normal');
      assert.equal(button.minWidth,'72px');
      assert.equal(button.padding,'6px 10px');
    } finally {f.dom.window.close();}
  }
});

test('long reminder errors stay legible away from modal save controls',()=>{
  const f=fixture(320);
  try {
    const toast=f.w.document.createElement('div');
    toast.id='toast';toast.className='toast show';
    toast.textContent='Ошибка: Для правки повторяющегося или геонапоминания нужна связь';
    f.w.document.body.appendChild(toast);
    const style=f.w.getComputedStyle(toast);
    assert.equal(style.width,'max-content');
    assert.match(style.maxWidth,/calc\(100vw - 32px\)/);
    assert.equal(style.bottom,'auto');
    assert.match(style.top,/calc\(/);
  } finally {f.dom.window.close();}
});
