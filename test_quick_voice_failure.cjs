const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('miniapp.html', 'utf8');
const mic = html.split('window.qaddMic = async function () {')[1]
  .split('\n</script>')[0];

test('Предупреждение расположено над полем ввода', () => {
  const status = html.indexOf('id="qadd-voice-error"');
  const input = html.indexOf('id="qadd-in"');
  assert.ok(status >= 0 && status < input);
  assert.match(html, /role="status" aria-live="polite"/);
  assert.match(html, /Не удалось распознать речь/);
});

test('Неудачное распознавание не заполняет поле и не запускает разбор', () => {
  const guard = mic.indexOf("if (!d.ok || typeof d.text !== 'string' || !d.text.trim())");
  const input = mic.indexOf("document.getElementById('qadd-in')");
  assert.ok(guard >= 0 && guard < input);
  assert.match(mic.slice(guard, input), /_qaVoiceError\(true,\s*d\.error/);
  assert.match(mic.slice(guard, input), /return;/);
});

test('Предупреждение сбрасывается при новой попытке и ручном вводе', () => {
  assert.match(mic, /_qaVoiceError\(false\)/);
  assert.match(html, /oninput="_qaVoiceError\(false\);_qaResetParsed\(\)"/);
});
