// НП: Справка является только описанием реальных кнопок, не меняет напоминания.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'miniapp.html'), 'utf8');
const match = html.match(/function _remCardButtonsHelpHtml\(\) \{[\s\S]*?\n\}/);
assert.ok(match, 'Не найдена функция справки карточек');

const icon = name => '<svg data-icon="' + name + '"></svg>';
const buildHelp = vm.runInNewContext('(' + match[0] + ')', {_icon: icon});

test('справка находится в отдельном раскрывающемся разделе до списка', () => {
  const help = buildHelp();
  assert.match(help, /^<details id="rem-card-buttons-help" class="rem-settings-details">/);
  assert.match(help, /<summary>❔ Справка по кнопкам напоминаний<\/summary>/);
  assert.match(help, /<\/details>$/);
  assert.match(html, /_deskBoxHtml\(\) \+\s*_remCardButtonsHelpHtml\(\)/);
  assert.match(html, /if \(!host\) \{/);
  assert.doesNotMatch(help, /<details[^>]*\sopen(?:\s|>|=)/);
});

test('в справке перечислены все действия реальной карточки и их значки', () => {
  const help = buildHelp();
  for (const iconName of ['pause','play','skip','edit','convert','trash','clock']) {
    assert.match(help, new RegExp('data-icon="' + iconName + '"'));
  }
  for (const label of [
    'Пауза', 'Возобновить', 'Пауза до даты', 'Пропустить ближайшее',
    'История расписания', 'История доставки', 'Изменить', 'Шаблон', 'Дублировать',
    'Копировать', 'Перенести', 'Удалить', 'Связанные записи', 'Быстро отложить'
  ]) {
    assert.ok(help.includes(label), 'Нет пояснения: ' + label);
  }
  for (const symbol of ['📅','🕘','📨','⭐','⧉','⎘','🔗']) {
    assert.ok(help.includes(symbol), 'Нет значка: ' + symbol);
  }
  assert.equal((help.match(/class="rem-card-help-item"/g)||[]).length, 14);
});

test('быстрое откладывание не переполняет квадратный значок', () => {
  const help = buildHelp();
  const fast = help.match(/<div class="rem-card-help-item">[\s\S]*?Быстро отложить[\s\S]*?<\/div><\/div>/);
  assert.ok(fast, 'Карточка быстрого откладывания отсутствует');
  assert.match(fast[0], /<svg data-icon="clock"><\/svg>/);
  assert.doesNotMatch(help, /<span class="rem-card-help-symbol"[^>]*>\+1ч/);
  assert.equal((help.match(/class="rem-card-help-mini-action"/g) || []).length, 3);
  for (const caption of ['+1ч', '+3ч', 'Завтра']) {
    assert.ok(help.includes('<span class="rem-card-help-mini-action">' + caption + '</span>'));
  }
  assert.match(html, /\.rem-card-help-mini-actions\s*\{[^}]*flex-wrap:wrap;/);
  assert.match(html, /\.rem-card-help-mini-action\s*\{[^}]*white-space:nowrap;/);
  assert.match(html, /\.rem-card-help-copy\s*\{[^}]*min-width:0;/);
});

test('описание отличает паузу, пропуск, шаблон и откладывание разового', () => {
  const help = buildHelp();
  assert.match(help, /бессрочно/);
  assert.match(help, /одно ближайшее срабатывание повторяющегося/);
  assert.match(help, /разового напоминания/);
  assert.match(help, /Снятие отметки шаблона не возобновляет/);
  assert.match(help, /МСК/);
});

test('справка не содержит интерактивных действий и безопасна при обновлении списка', () => {
  const help = buildHelp();
  assert.doesNotMatch(help, /<button\b|onclick=|onchange=|oninput=|<script\b|href=/i);
  assert.match(html, /\.rem-card-help-grid\s*\{\s*display:flex;\s*flex-wrap:wrap;/);
  assert.match(html, /\.rem-card-help-item\s*\{[^}]*flex:1 1 250px;/);
  // Раздел создаётся один раз в родительском блоке, который не перерисовывается списком.
  assert.match(html, /if \(!host\)[\s\S]*?host\.innerHTML =[\s\S]*?_remCardButtonsHelpHtml\(\)/);
});

test('справка компактна, а неполная последняя строка растягивается по ширине', () => {
  const help = buildHelp();
  assert.equal((help.match(/class="rem-card-help-item"/g) || []).length, 14);
  assert.match(html, /\.rem-card-help-grid\s*\{[^}]*align-items:stretch;/);
  assert.match(html, /\.rem-card-help-item\s*\{[^}]*min-width:min\(100%,250px\)/);
  assert.match(html, /\.rem-card-help-item\s*\{[^}]*padding:8px;/);
  assert.match(html, /\.rem-card-help-symbol\s*\{[^}]*width:34px; height:34px;/);
  assert.match(help, /<\/div><div class="rem-card-help-note">/);
});

test('подписи справки стали контрастнее, а заголовки сохранили цвет', () => {
  assert.match(html, /\.rem-card-help-copy\s*\{[^}]*color:var\(--text\);/);
  assert.match(html, /\.rem-card-help-copy > span\s*\{[^}]*opacity:\.82;/);
  assert.match(html, /\.rem-card-help-copy strong\s*\{[^}]*color:var\(--text\);/);
  assert.match(html, /\.rem-card-help-note\s*\{[^}]*color:var\(--text\); opacity:\.78;/);
});
