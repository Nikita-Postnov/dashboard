const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const previewStart = html.indexOf('function _noteAttachPreview(');
const todayStart = html.indexOf('function _todayText(');
const previewCode = html.slice(previewStart, html.indexOf('// Оборачивает длинный текст', previewStart));
const todayCode = html.slice(todayStart, html.indexOf('function _todayHuman(', todayStart));

test('Today displays existing image thumbnails for tasks and reminders with proper record URLs', () => {
  assert.ok(previewStart > 0 && todayStart > 0);
  const dom = new JSDOM('<div id="today-list"></div>', {url:'https://example.test',runScripts:'outside-only'});
  const w = dom.window;
  try {
    w.escHtml = value => String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    w._registerAttachGallery = () => {};
    w._attachUrl = (base,id,aid) => base + '/' + id + '/attach/' + aid + '?tgauth=test';
    w._ratesLine = () => '';
    w._todayHuman = value => value;
    w._todayFxData = null;
    w.eval(previewCode + '\n' + todayCode);
    const image = (id, name, mime) => ({id,name,mime});
    const data = {date:'2026-10-15',reminders:[{id:10,text:'Напомнить',
      attachments:[image('a','first.jpg','image/jpeg'),image('doc','paper.pdf','application/pdf')]}],
      todos:[{id:20,text:'Сделать',list:'Работа',attachments:[image('b','second.png','image/png')]}],
      birthdays:[]};
    const host = w.document.getElementById('today-list');
    host.innerHTML = w._renderToday(data);
    const thumbs = [...host.querySelectorAll('.note-att-thumb')];
    assert.equal(thumbs.length, 2);
    assert.match(thumbs[0].src, /\/api\/reminders\/10\/attach\/a\?tgauth=test$/);
    assert.match(thumbs[1].src, /\/api\/todos\/20\/attach\/b\?tgauth=test$/);
    assert.equal(host.querySelectorAll('.note-att-chip').length, 1);
    for (const thumb of thumbs) {
      assert.match(thumb.closest('a').getAttribute('onclick'), /stopPropagation\(\)/);
      assert.match(thumb.closest('a').getAttribute('onclick'), /downloadAttach\(/);
    }
    host.innerHTML = w._renderToday({date:'2026-10-15',reminders:[{id:30,text:'Без фото'}],todos:[],birthdays:[]});
    assert.equal(host.querySelectorAll('.note-att-thumb').length, 0);
  } finally { w.close(); }
});
