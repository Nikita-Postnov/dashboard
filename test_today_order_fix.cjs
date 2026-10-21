const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');
const workspace = fs.readFileSync('miniapp_workspace.js', 'utf8');

test('Задачи участвуют в общей сортировке Сегодня', () => {
  assert.match(
    html,
    /class="today-sec" data-workspace-block="todos"/
  );
  assert.match(workspace, /'reminders','todos'/);
});

test('порядок восстанавливается после обновления Сегодня', () => {
  assert.match(
    html,
    /box\.innerHTML = _renderToday\(d\);\s*window\.NPWorkspace\?\.applyToday\(\)/
  );
});

test('разделители продолжают участвовать в сортировке', () => {
  assert.match(workspace, /line\.dataset\.workspaceBlock = id/);
  assert.match(workspace, /order\.indexOf\(id\)/);
});
