// НП: Проверяем доступность истории из карточки и безопасный вывод без innerHTML данных.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const api = fs.readFileSync(path.join(__dirname, 'dashboard.py'), 'utf8');

test('история доступна из каждой карточки напоминания', () => {
  assert.match(html, /title="История изменений расписания"[^>]+openRemAudit\(/);
  assert.match(html, /window\.openRemAudit = async function openRemAudit\(id\)/);
  assert.match(html, /api\/reminders\/' \+ rid \+ '\/audit\?limit=50/);
});
test('история отображается безопасно, а не вставляет текст событий в HTML', () => {
  const from = html.indexOf('window.openRemAudit = async function openRemAudit(id)');
  const to = html.indexOf('async function pauseRem(id)', from);
  assert.ok(from > 0 && to > from);
  const source = html.slice(from, to);
  assert.match(source, /head\.textContent =/);
  assert.match(source, /details\.textContent =/);
  assert.match(source, /entries\.replaceChildren\(\)/);
  assert.doesNotMatch(source, /(?:head|details|entries)\.innerHTML\s*=/);
  assert.match(source, /cache:'no-store'/);
  assert.match(source, /role', 'dialog'/);
});
test('серверный API проверяет владельца и запрещает кеширование', () => {
  assert.match(api, /@app\.get\("\/api\/reminders\/\{rid\}\/audit"\)/);
  assert.match(api, /SELECT 1 FROM reminders WHERE id=\? AND user_id=\?/);
  assert.match(api, /_rem_audit\.list_for_user\(conn, rid, uid, limit\)/);
  assert.match(api, /"Cache-Control": "no-store"/);
});
