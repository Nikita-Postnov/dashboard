'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {JSDOM}=require('jsdom');

const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const workspace=fs.readFileSync(__dirname+'/miniapp_workspace.js','utf8');

const start=workspace.indexOf('function _workspaceHideRedundantSeparators(host)');
const end=workspace.indexOf('W.applyToday = applyToday;',start);
assert.ok(start>=0 && end>start,'Функция настройки экрана «Сегодня» существует');
const applyCode=workspace.slice(start,end+'W.applyToday = applyToday;'.length);

function todayFixture(){
  const dom=new JSDOM('<!doctype html><body>'+
    '<section id="workspace-today">'+
    '<button id="workspace-today-settings">Мой экран</button>'+
    '<div id="today-list" data-workspace-block="reminders">Напоминания</div>'+
    '<div id="today-ocr" data-workspace-block="ocr">Текст с изображения</div>'+
    '<div class="workspace-today-separator" data-workspace-block="separator1"></div>'+
    '<div class="workspace-today-separator" data-workspace-block="separator2"></div>'+
    '<div id="shared-widget" data-workspace-block="shared">Список</div>'+
    '</section>'+
    '<section id="system-list"><div id="np-client-diagnostics">Диагностика MiniApp</div></section>'+
    '</body>',{runScripts:'outside-only'});
  const w=dom.window;
  w.eval('var W={};'+
    'var BLOCKS=["reminders","ocr","shared","separator1","separator2"];'+
    'var prefs={today:{order:["reminders","ocr","separator1","separator2","shared"],hidden:[],compact:false}};'+
    'var currentTab="today";'+
    'function $(id){return document.getElementById(id);};'+applyCode);
  const workspaceHost=w.document.getElementById('workspace-today');
  const diagnostics=w.document.getElementById('np-client-diagnostics');
  return {w,workspaceHost,diagnostics,close:()=>w.close()};
}

test('переключение вкладок сразу обновляет отображение контейнера «Сегодня»',()=>{
  const switchStart=html.indexOf('function showTab(tab, focusId)');
  const switchEnd=html.indexOf('var _translatorState',switchStart);
  assert.ok(switchStart>0 && switchEnd>switchStart);
  const showTab=html.slice(switchStart,switchEnd);
  assert.match(showTab,/currentTab = tab;[\s\S]*?\['today', 'dayplans', 'reminders',[\s\S]*?window\.NPWorkspace\?\.applyToday\?\.\(\)/);
  const first=showTab.indexOf('currentTab = tab;');
  const update=showTab.indexOf('window.NPWorkspace?.applyToday?.();');
  const system=showTab.indexOf("else if (tab === 'system') loadSystem();");
  assert.ok(first<update && update<system,'Скрытие «Сегодня» происходит до загрузки «Системы»');
});

test('на Системе весь контейнер Сегодня скрывается, включая OCR, настройки и линии',()=>{
  const f=todayFixture();
  try{
    f.w.W.applyToday();
    assert.equal(f.workspaceHost.hidden,false);
    f.w.currentTab='system';
    f.w.W.applyToday();
    assert.equal(f.workspaceHost.hidden,true);
    assert.equal(f.diagnostics.textContent,'Диагностика MiniApp');
    assert.equal(f.diagnostics.closest('#workspace-today'),null);
    assert.match(html,/#npcore-miniapp body #workspace-today\[hidden\]\{display:none!important\}/);
  }finally{f.close();}
});

test('после возвращения на Сегодня все видимые пользовательские блоки остаются на местах',()=>{
  const f=todayFixture();
  try{
    f.w.W.applyToday();
    f.w.currentTab='system';f.w.W.applyToday();
    f.w.currentTab='today';f.w.W.applyToday();
    assert.equal(f.workspaceHost.hidden,false);
    assert.equal(f.w.document.getElementById('today-ocr').hidden,false);
    assert.equal(f.w.document.getElementById('workspace-today-settings').hidden,false);
    assert.equal(f.w.document.querySelectorAll('[data-workspace-block="separator1"]').length,1);
    assert.equal(f.w.prefs.today.order.length,5);
  }finally{f.close();}
});

const floatStart=html.indexOf('(function floatingControlLayout() {');
const floatEnd=html.indexOf('\n})();',floatStart);
assert.ok(floatStart>0 && floatEnd>floatStart,'Найден менеджер плавающих кнопок');
const floatCode=html.slice(floatStart,floatEnd+6);

function controlsWithDiagnostics(tab){
  const width=420,height=740,callbacks=[];
  function node(id,left,top,w,h,display='block'){
    const style={left:left+'px',top:top+'px',display,visibility:''};
    return {id,style,nodeType:1,parentElement:null,dataset:{},
      classList:{contains(){return false;}},offsetWidth:w,offsetHeight:h,
      getBoundingClientRect(){
        const x=parseFloat(style.left),y=parseFloat(style.top);
        return {left:x,top:y,right:x+w,bottom:y+h,width:w,height:h};
      }};
  }
  const items=new Map([
    ['qadd-fab',node('qadd-fab',14,580,44,44)],
    ['scroll-top',node('scroll-top',362,540,44,44)],
    ['fab',node('fab',362,660,44,44,'none')],
    ['system-list',node('system-list',0,0,width,height)],
    ['np-client-diagnostics',node('np-client-diagnostics',8,500,width-16,200)],
    ['backup-settings-box',node('backup-settings-box',8,430,width-16,52)]
  ]);
  const root={scrollHeight:1320,scrollTop:200};
  const doc={body:{scrollHeight:1320},documentElement:root,scrollingElement:root,
    getElementById(id){return items.get(id)||null;},
    querySelectorAll(selector){
      return selector.includes('#system-list #np-client-diagnostics') &&
        selector.includes('#backup-settings-box') && tab==='system'
        ? [items.get('np-client-diagnostics'),items.get('backup-settings-box')] : [];
    },
    addEventListener(){}
  };
  const win={document:doc,innerWidth:width,innerHeight:height,scrollY:200,addEventListener(){},Telegram:null};
  class MutationObserver {observe(){} disconnect(){}}
  const ctx={document:doc,window:win,currentTab:tab,MutationObserver,
    getComputedStyle(el){return el.style;},
    requestAnimationFrame(fn){callbacks.push(fn);return 1;}
  };
  vm.runInNewContext(floatCode,ctx);
  assert.equal(callbacks.length,1);
  callbacks.shift()();
  return items;
}

function overlaps(a,b){
  return a.left<b.right && a.right>b.left && a.top<b.bottom && a.bottom>b.top;
}

test('плавающие кнопки не перекрывают диагностическую карточку на Системе',()=>{
  const items=controlsWithDiagnostics('system');
  const diagnostics=items.get('np-client-diagnostics').getBoundingClientRect();
  const backup=items.get('backup-settings-box').getBoundingClientRect();
  for(const id of ['qadd-fab','scroll-top']){
    const control=items.get(id);
    if(control.style.visibility==='hidden')continue;
    assert.equal(overlaps(control.getBoundingClientRect(),diagnostics),false,id+' — диагностика');
    assert.equal(overlaps(control.getBoundingClientRect(),backup),false,id+' — расписание');
  }
});

test('регрессия: поле диагностики не меняет поведение плавающих кнопок на Сегодня',()=>{
  const items=controlsWithDiagnostics('today');
  assert.notEqual(items.get('qadd-fab').style.visibility,'hidden');
  assert.notEqual(items.get('scroll-top').style.visibility,'hidden');
});

test('обновление системы сохраняет перерисовку панели диагностики',()=>{
  assert.match(html,/NPDiagnostics\?\.render\(\)/);
  assert.match(html,/NPDiagnostics\.runFull\(\)/);
});
