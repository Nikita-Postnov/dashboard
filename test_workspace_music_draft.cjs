'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// Постнов Никита
// Проверяем фильтрацию служебного музыкального поля.
const source = fs.readFileSync('miniapp_workspace.js', 'utf8');

const declaration = source.split('\n')
  .find(line => line.trim().startsWith('const SETTINGS = '));

assert.ok(declaration);

const expression = declaration.trim()
  .slice('const SETTINGS = '.length)
  .replace(/;$/, '');

const settings = vm.runInNewContext(expression);

test('ссылка Яндекс Музыки не создаёт черновик тренировки', () => {
  assert.equal(settings.test('ym-playlist'), true);
});

test('обычные поля записи остаются доступными для черновиков', () => {
  assert.equal(settings.test('qc-text'), false);
  assert.equal(settings.test('new-check-name'), false);
  assert.equal(settings.test('new-check2-name'), false);
});

test('существующие настройки по-прежнему исключаются', () => {
  assert.equal(settings.test('todos-autoclean-days'), true);
  assert.equal(settings.test('sh-add-quantity'), true);
});
