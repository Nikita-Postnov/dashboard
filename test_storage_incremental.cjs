const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const html = fs.readFileSync('miniapp_storage_tools.js','utf8');
const a = html.indexOf('function _storagePatchDOM(');
const b = html.indexOf('async function loadStorage()',a);
assert.ok(a >= 0 && b > a);

function setup() {
  const dom = new JSDOM('<div id="storage-list"></div>', {
    runScripts:'outside-only'
  });
  dom.window.eval(html.slice(a,b));
  const host = dom.window.document.getElementById('storage-list');
  return {
    dom,host,
    patch: (html,same=true) =>
      dom.window._storagePatchDOM(host,html,same)
  };
}

const view = (name='B.txt',busy=false) =>
  '<div class="toolbar">' +
  `<button ${busy?'disabled':''}>Загрузить</button>` +
  '<input id="storage-file-input" type="file">' +
  '</div>' +
  '<div id="storage-drop">' +
  '<div class="sys-row" data-file="a">A.txt</div>' +
  `<div class="sys-row" data-file="b">${name}</div>` +
  '</div>' +
  '<div id="storage-upload-progress" hidden>' +
  '<progress value="0" max="100"></progress></div>';

test('неизменившийся файл сохраняется при обновлении другого',()=>{
  const f=setup();
  try {
    f.patch(view(),false);
    const first=f.host.querySelector('[data-file="a"]');
    f.patch(view('B2.txt'));
    assert.equal(f.host.querySelector('[data-file="a"]'),first);
  } finally {f.dom.window.close();}
});

test('состояние кнопки обновляется при загрузке',()=>{
  const f=setup();
  try {
    f.patch(view(),false);
    f.patch(view('B.txt',true));
    assert.equal(f.host.querySelector('button').disabled,true);
  } finally {f.dom.window.close();}
});

test('индикатор загрузки сохраняет свой DOM',()=>{
  const f=setup();
  try {
    f.patch(view(),false);
    const meter=f.host.querySelector('progress');
    meter.value=55;
    f.patch(view('B2.txt'));
    assert.equal(f.host.querySelector('progress'),meter);
    assert.equal(meter.value,55);
  } finally {f.dom.window.close();}
});

// Постнов Никита
// Проверяем сохранение файлов при изменении состава папки.
test('добавление файла сохраняет существующие строки',()=>{
  const f=setup();
  try {
    const initial=view();
    f.patch(initial,false);
    const a=f.host.querySelector('[data-file="a"]');
    const b=f.host.querySelector('[data-file="b"]');
    const added=initial.replace(
      '<div class="sys-row" data-file="a">',
      '<div class="sys-row" data-file="new">New.txt</div>' +
      '<div class="sys-row" data-file="a">'
    );
    f.patch(added);
    assert.equal(f.host.querySelector('[data-file="a"]'),a);
    assert.equal(f.host.querySelector('[data-file="b"]'),b);
  } finally {f.dom.window.close();}
});

test('удаление файла сохраняет соседнюю строку',()=>{
  const f=setup();
  try {
    f.patch(view(),false);
    const b=f.host.querySelector('[data-file="b"]');
    const changed=view().replace(
      '<div class="sys-row" data-file="a">A.txt</div>',''
    );
    f.patch(changed);
    assert.equal(f.host.querySelector('[data-file="b"]'),b);
  } finally {f.dom.window.close();}
});

test('при перемещении файла кнопка блокируется',()=>{
  const f=setup();
  try {
    const initial=view().replace(
      '<div class="sys-row" data-file="a">A.txt</div>',
      '<div class="sys-row" data-file="a">' +
      '<button>Переместить</button></div>'
    );
    f.patch(initial,false);
    f.patch(initial.replace(
      '<button>Переместить</button>',
      '<button disabled>Переместить</button>'
    ));
    assert.equal(
      f.host.querySelector('[data-file="a"] button').disabled,
      true
    );
  } finally {f.dom.window.close();}
});
