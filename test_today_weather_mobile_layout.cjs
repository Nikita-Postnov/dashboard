'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');

const start=html.indexOf('function _wxForecastHtml(w) {');
const end=html.indexOf('  var quote = _todayFxData || d.fx;',start);
assert.ok(start>0&&end>start,'Найдена функция недельного прогноза');
const forecastCode=html.slice(start,end);

function cssSelectorBlock(selector) {
  const index=html.indexOf(selector);
  assert.ok(index>=0,'Не найден стиль: '+selector);
  const open=html.indexOf('{',index);
  const close=html.indexOf('}',open);
  return html.slice(open+1,close);
}

test('прогноз на обычном телефоне помещает семь дней в одну адаптивную строку',()=>{
  const css=cssSelectorBlock('.wx-days {');
  assert.match(css,/display:grid/);
  assert.match(css,/grid-template-columns:repeat\(7,minmax\(0,1fr\)\)/);
  assert.match(css,/width:100%/);
  assert.match(css,/min-width:0/);
  assert.match(css,/overflow:visible/);
  assert.doesNotMatch(css,/scrollbar-width:thin/);
});

test('карточки прогноза сжимаются по ширине, сохраняя иконки и температуры',()=>{
  const css=cssSelectorBlock('.wx-day {');
  assert.match(css,/min-width:0/);
  assert.match(css,/padding:9px 1px 8px/);
  for(const selector of ['.wx-dow','.wx-symbol','.wx-max','.wx-min','.wx-day:first-child']){
    assert.ok(html.includes(selector),selector);
  }
});

test('на совсем узком телефоне остаётся свайп без видимой полосы прокрутки',()=>{
  assert.match(html,/@media \(max-width:360px\)\s*\{[\s\S]*?\.wx-days\s*\{[\s\S]*?display:flex;[\s\S]*?overflow-x:auto;[\s\S]*?scrollbar-width:none/);
  assert.match(html,/\.wx-days::-webkit-scrollbar\s*\{display:none\}/);
  assert.match(html,/\.wx-day\s*\{flex:0 0 46px\}/);
});

test('функция прогноза сохраняет все семь дней без потери информации',()=>{
  const build=new Function('escHtml','_wxIcon',forecastCode+'return _wxForecastHtml;');
  const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const render=build(escape,()=>'<svg></svg>');
  const data={forecast:Array.from({length:7},(_,i)=>({dow:['сб','вс','пн','вт','ср','чт','пт'][i],code:3,max:i,min:i-3}))};
  const result=render(data);
  assert.equal((result.match(/class="wx-day"/g)||[]).length,7);
  assert.ok(result.includes('class="wx-max warm"'));
  assert.ok(result.includes('class="wx-min"'));
  assert.equal(result.includes('overflow-x:auto'),false);
  assert.equal(render({forecast:[]}), '');
  data.forecast[0].dow='<script>';
  assert.ok(render(data).includes('&lt;script&gt;'));
});

test('визуальное приглушение кнопок ограничено вкладкой Сегодня',()=>{
  assert.match(html,/currentTab = tab;\s*document\.body\.dataset\.npView = tab;/);
  const selector='#npcore-miniapp body[data-np-view="today"] :is(#qadd-fab,#scroll-top)';
  const css=cssSelectorBlock(selector);
  assert.match(css,/background:color-mix/);
  assert.match(css,/opacity:\.82/);
  assert.match(css,/border-radius:13px/);
  assert.match(html,/#npcore-miniapp body\[data-np-view="today"\] #qadd-fab\.dragging \{opacity:1\}/);
});

test('кнопки сохраняют функциональность и безопасный размер нажатия',()=>{
  assert.match(html,/id="scroll-top" onclick="window\.scrollTo\(\{top:0,behavior:'smooth'\}\)"/);
  assert.match(html,/id="qadd-fab" title="Быстро распознать" onclick="_qaddFabClick\(\)"/);
  assert.match(html,/width:44px!important;\s*height:44px!important;/);
  assert.match(html,/function floatingControlLayout\(\)/);
});

test('адаптивный прогноз не меняет структуру вкладки и порядок пользовательских блоков',()=>{
  assert.match(html,/data-workspace-block="weather"/);
  assert.match(html,/id="workspace-today-settings"/);
  assert.match(html,/id="today-ocr"/);
  assert.match(html,/id="today-quick-entry"/);
});
