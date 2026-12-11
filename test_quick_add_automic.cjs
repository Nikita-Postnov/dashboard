const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');
const open = html.split('window.qaddOpen = function (options) {')[1]
  .split('// QR is untrusted input:')[0];
const mic = html.split('window.qaddMic = async function () {')[1]
  .split('// ─────── QRSCAN')[0];

test('Открытие быстрого добавления сразу включает микрофон', () => {
  assert.match(open, /window\.qaddMic\(\)/);
  assert.match(open, /autoVoice && !alreadyOpen/);
});

test('QR не включает микрофон автоматически', () => {
  assert.match(html, /qaddOpen\(\{ autoVoice: false \}\)/);
});

test('Закрытие отменяет ожидание разрешения', () => {
  assert.match(html, /window\._qaMicRequest = \(window\._qaMicRequest \|\| 0\) \+ 1/);
  assert.match(mic, /request !== window\._qaMicRequest/);
  assert.match(mic, /track\.stop\(\)/);
});

test('Повторный запрос микрофона блокируется', () => {
  assert.match(mic, /window\._qaMicStarting \|\| btn\.disabled/);
  assert.match(mic, /window\._qaMicStarting = false/);
});

test('Остальные голосовые функции сохранены', () => {
  assert.match(html, /window\.toggleVoiceCreate = async function/);
  assert.match(html, /window\._voiceToText = async function/);
  assert.match(html, /window\.NPBackNavigation\?\.visit\(tab\)/);
});

test('Закрытие сбрасывает ожидание микрофона', () => {
  const close = html.split('window.qaddClose = function (completed) {')[1]
    .split("document.addEventListener('keydown'", 1)[0];
  assert.match(close, /window\._qaMicStarting = false/);
});

test('Старый запрос не сбрасывает состояние нового', () => {
  assert.match(
    mic,
    /if \(request === window\._qaMicRequest\) \{\s*window\._qaMicStarting = false;/
  );
});
