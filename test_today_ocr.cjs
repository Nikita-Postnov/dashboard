const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

const html=fs.readFileSync('miniapp.html','utf8');
const workspace=fs.readFileSync('miniapp_workspace.js','utf8');

test('Сегодня содержит камеру и галерею для OCR',()=>{
  assert.match(html,/id="today-ocr"/);
  assert.match(html,/id="today-ocr-camera"/);
  assert.match(html,/capture="environment"/);
  assert.match(html,/id="today-ocr-gallery"/);
  assert.match(html,/accept="image\/\*"/);
});

test('распознавание не создаёт пользовательские записи',()=>{
  const start=html.indexOf('window.todayOcrRead =');
  const end=html.indexOf('</script>',start);
  assert.ok(start>0 && end>start);
  const source=html.slice(start,end);
  assert.match(source,/\/api\/ocr\/image/);
  assert.match(source,/Копировать текст/);
  assert.match(source,/clipboard\.writeText/);
  assert.doesNotMatch(source,/\/api\/notes|\/api\/todos|\/api\/reminders/);
});

test('новый блок включён в настройки Сегодня',()=>{
  assert.match(workspace,/'Текст с изображения'/);
  assert.match(workspace,/'today-ocr'\]\.forEach/);
  assert.match(workspace,/'ocr'\]\[i\]/);
});
