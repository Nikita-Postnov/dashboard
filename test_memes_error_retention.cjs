'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');

const source = fs.readFileSync(__dirname+'/miniapp_records.js','utf8');
const moduleSource = source.slice(
  source.indexOf('/* Internet memes: one online results page')
);

test('ошибка обновления не удаляет уже загруженные мемы', async () => {
  const dom = new JSDOM(
    '<!doctype html><body>'
    + '<input id="memes-search">'
    + '<select id="memes-kind"><option value="image">Картинки</option></select>'
    + '<button id="memes-refresh"></button>'
    + '<div id="memes-gallery"></div>'
    + '<span id="memes-count"></span>'
    + '<span id="memes-page"></span>'
    + '<button id="memes-prev"></button>'
    + '<button id="memes-next"></button>'
    + '<div id="memes-status"></div>'
    + '</body>',
    {url:'https://miniapp.test',runScripts:'outside-only'}
  );

  const w = dom.window;
  let failed = false;
  const pages = [];

  w.fetch = async url => {
    const page = Number(new URL(url,w.location.origin).searchParams.get('page'));
    pages.push(page);

    if (failed) throw Error('Поиск временно недоступен');

    return {
      ok:true,
      json:async()=>({
        ok:true,
        items:[{
          id:String(page),
          kind:'image',
          title:'Мем '+page,
          url:'https://example.org/'+page+'.jpg',
          token:'test'
        }]
      })
    };
  };

  w.eval(moduleSource);

  try {
    const memes = w.NPMemes;
    await memes.search(1);

    const original = w.document.getElementById('memes-gallery').innerHTML;
    assert.equal(memes.items.length,1);

    failed = true;
    await memes.refresh();

    assert.equal(memes.items.length,1);
    assert.equal(memes.page,1);
    assert.equal(w.document.getElementById('memes-gallery').innerHTML,original);
    assert.match(
      w.document.getElementById('memes-status').textContent,
      /Предыдущие мемы сохранены/
    );

    failed = false;
    await memes.refresh();

    assert.deepEqual(pages,[1,2,2]);
    assert.equal(memes.page,2);
    assert.equal(memes.items[0].id,'2');
  } finally {
    w.NPMemes.leave();
    w.close();
  }
});
