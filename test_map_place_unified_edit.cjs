'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const section=html.slice(html.indexOf('async function _placesLoad'),html.indexOf('window.placeDel =',html.indexOf('async function _placesLoad')));
test('saved map place has exactly three visible actions',()=>{
  assert.match(section,/actions\.append\(show, editLocation, remove\)/);
  assert.match(section,/show\.textContent = 'Показать'/);
  assert.match(section,/editLocation\.textContent = 'Изменить'/);
  assert.match(section,/remove\.textContent = 'Удалить'/);
  assert.doesNotMatch(section,/textContent = 'Переименовать'/);
  assert.doesNotMatch(section,/textContent = 'Изменить адрес'/);
});
test('unified editor contains name, address and coordinates',()=>{
  assert.match(section,/newName\.setAttribute\('aria-label', 'Название места'\)/);
  assert.match(section,/address\.setAttribute\('aria-label', 'Адрес места'\)/);
  assert.match(section,/latitude\.setAttribute\('aria-label', 'Широта'\)/);
  assert.match(section,/longitude\.setAttribute\('aria-label', 'Долгота'\)/);
  assert.match(section,/editor\.append\(newName, address, latitude, longitude, findAddress,/);
});
test('unified form saves all fields to one atomic API',()=>{
  assert.match(section,/fetch\('\/api\/map\/places\/edit', \{/);
  assert.match(section,/old_name:place\.name, new_name:nameValue, label:address\.value\.trim\(\), lat:lat, lon:lon/);
  assert.match(section,/if \(!data\.ok\) throw Error\(data\.error \|\| 'Не сохранено'\)/);
  assert.doesNotMatch(section,/fetch\('\/api\/map\/places\/location'/);
});
test('find address and pick point remain available',()=>{
  assert.match(section,/findAddress\.textContent = 'Найти адрес'/);
  assert.match(section,/selectPoint\.textContent = 'Выбрать на карте'/);
});
