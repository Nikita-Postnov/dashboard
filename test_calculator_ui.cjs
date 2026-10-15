'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(__dirname+'/miniapp_calculator.js','utf8');

function fixture(){
  const dom=new JSDOM('<!doctype html><html><body><div id="calculator-list"></div></body></html>',
    {url:'https://npcore.test',runScripts:'outside-only'});
  const w=dom.window;
  w.eval(source);
  w.NPCalculator.init();
  const d=w.document;
  const click=action=>{
    const button=d.querySelector('#calculator-list [data-action="'+action+'"]');
    assert.ok(button,'button '+action);
    button.click();
    return button;
  };
  return {dom,w,d,click};
}
test('all number and operator taps update existing input without focusing or rebuilding the page',()=>{
  const f=fixture();
  try{
    const {w,d,click}=f, exp=d.getElementById('npc-expression');
    const calc=d.querySelector('.npc-calc');
    const body=d.getElementById('npc-calc-body');
    const keypad=d.querySelector('.npc-key-grid');
    const modeBar=d.querySelector('.npc-modes');
    const seven=d.querySelector('[data-action="7"]');
    let focused=0;
    exp.focus=()=>{focused++;};
    const down=new w.Event('pointerdown',{bubbles:true,cancelable:true});
    seven.dispatchEvent(down);
    assert.equal(down.defaultPrevented,true,'pointer tap must not steal input focus');
    click('7');click('+');click('8');
    assert.equal(exp.value,'7+8');
    assert.equal(d.getElementById('npc-preview').textContent,'15');
    click('back');click('8');
    assert.equal(exp.value,'7+8');
    click('equals');
    assert.equal(exp.value,'15');
    assert.equal(d.getElementById('npc-preview').textContent,'15');
    assert.strictEqual(d.querySelector('.npc-calc'),calc);
    assert.strictEqual(d.getElementById('npc-calc-body'),body);
    assert.strictEqual(d.querySelector('.npc-key-grid'),keypad);
    assert.strictEqual(d.querySelector('.npc-modes'),modeBar);
    assert.strictEqual(d.getElementById('npc-expression'),exp);
    assert.equal(focused,0,'calculator taps must not force mobile keyboard / viewport focus');
    click('clear');
    assert.equal(exp.value,'');
    assert.strictEqual(d.querySelector('.npc-key-grid'),keypad);
  } finally {f.dom.window.close();}
});
test('equals and history controls keep expanded history and original button nodes',()=>{
  const f=fixture();
  try{
    const {d,click}=f, exp=d.getElementById('npc-expression');
    const body=d.getElementById('npc-calc-body'), history=d.querySelector('.npc-history');
    const equals=d.querySelector('[data-action="equals"]');
    history.open=true;
    for(const value of ['2+3','8*7']){
      exp.value=value;
      exp.dispatchEvent(new f.w.Event('input',{bubbles:true}));
      equals.click();
    }
    assert.strictEqual(d.getElementById('npc-expression'),exp);
    assert.strictEqual(d.querySelector('[data-action="equals"]'),equals);
    assert.equal(history.open,true);
    assert.equal(d.querySelectorAll('[data-history]').length,2);
    d.querySelector('[data-history="1"]').click();
    assert.strictEqual(d.getElementById('npc-calc-body'),body);
    assert.equal(exp.value,'2+3');
    assert.equal(d.getElementById('npc-preview').textContent,'5');
    click('history-clear');
    assert.strictEqual(d.querySelector('.npc-history'),history);
    assert.equal(history.open,true);
    assert.equal(d.querySelectorAll('[data-history]').length,0);
  } finally {f.dom.window.close();}
});
test('switching calculator modes or DEG/RAD only changes the local mode content',()=>{
  const f=fixture();
  try{
    const {d,click}=f, modes=d.querySelector('.npc-modes'),body=d.getElementById('npc-calc-body');
    const basic=d.querySelector('[data-mode="basic"]');
    basic.click();
    assert.strictEqual(d.getElementById('npc-expression'),d.getElementById('npc-expression'));
    const oldInput=d.getElementById('npc-expression');
    basic.click();
    assert.strictEqual(d.getElementById('npc-expression'),oldInput);
    d.querySelector('[data-mode="scientific"]').click();
    assert.strictEqual(d.querySelector('.npc-modes'),modes);
    assert.strictEqual(d.getElementById('npc-calc-body'),body);
    const input=d.getElementById('npc-expression');
    const angle=click('angle');
    assert.equal(angle.textContent,'RAD');
    assert.strictEqual(d.getElementById('npc-expression'),input);
    click('angle');
    assert.equal(angle.textContent,'DEG');
    d.querySelector('[data-mode="dates"]').click();
    const dateInput=d.getElementById('npc-date-shift');
    const datePanel=d.getElementById('npc-calc-body');
    click('date-plus');click('date-minus');
    assert.equal(dateInput.value,'0');
    assert.strictEqual(d.getElementById('npc-calc-body'),datePanel);
    assert.strictEqual(d.querySelector('.npc-modes'),modes);
  } finally {f.dom.window.close();}
});

test('desktop calculator mode strip scrolls right and left with arrows and mouse wheel',()=>{
  const f=fixture();try{
    const {w,d}=f,bar=d.querySelector('.npc-modes'),body=d.getElementById('npc-calc-body');
    const left=d.querySelector('[data-calc-scroll="-1"]'),right=d.querySelector('[data-calc-scroll="1"]');
    assert.equal(left.getAttribute('aria-label'),'Режимы влево');
    assert.equal(right.getAttribute('aria-label'),'Режимы вправо');
    assert.equal(bar.getAttribute('role'),'tablist');
    Object.defineProperty(bar,'clientWidth',{configurable:true,value:240});
    Object.defineProperty(bar,'scrollWidth',{configurable:true,value:850});
    w.dispatchEvent(new w.Event('resize'));
    assert.equal(left.disabled,true);
    assert.equal(right.disabled,false);
    right.click();assert.ok(bar.scrollLeft>0,'right arrow scrolls the modes');
    assert.equal(left.disabled,false);
    const afterArrow=bar.scrollLeft;
    const wheel=new w.WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:120});
    bar.dispatchEvent(wheel);
    assert.ok(bar.scrollLeft>afterArrow,'mouse wheel advances the strip');
    assert.equal(wheel.defaultPrevented,true);
    for(let i=0;i<8;i++)right.click();
    assert.equal(bar.scrollLeft,610);
    assert.equal(right.disabled,true);
    const edge=new w.WheelEvent('wheel',{bubbles:true,cancelable:true,deltaY:120});
    bar.dispatchEvent(edge);
    assert.equal(edge.defaultPrevented,false,'page can scroll vertically at the right edge');
    left.click();assert.ok(bar.scrollLeft<610);
    assert.strictEqual(d.querySelector('.npc-modes'),bar,'does not replace tabs');
    assert.strictEqual(d.getElementById('npc-calc-body'),body,'does not rebuild calculator');
  }finally{f.dom.window.close();}
});
test('calculator desktop arrows stay hidden for touch screens and tabs do not wrap',()=>{
  const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
  const css=html.split('<style id="npc-calculator-css">')[1]?.split('</style>')[0];
  assert.ok(css);
  assert.match(css,/@media \(hover:hover\) and \(pointer:fine\)/);
  assert.match(css,/button\.npc-modes-scroll\{display:none/);
  assert.match(css,/\.npc-modes\{display:flex;flex:1 1 auto;min-width:0;/);
  assert.match(css,/\.npc-modes\{flex-wrap:nowrap !important;/);
});
