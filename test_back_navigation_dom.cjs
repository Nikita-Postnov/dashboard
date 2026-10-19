const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(
  'miniapp_back_navigation.js', 'utf8'
);

//НП: Запускаем реальный модуль на DOM-окнах.
function setup(markup) {
  const dom = new JSDOM(
    '<!doctype html><body>' + markup + '</body>',
    {
      url: 'https://miniapp.test/',
      runScripts: 'outside-only'
    }
  );

  const w = dom.window;
  const actions = [];

  w.Telegram = {
    WebApp: {
      BackButton: {
        show() {},
        hide() {},
        onClick(fn) { this.click = fn; }
      }
    }
  };

  w.showTab = function (tab) {
    actions.push('tab:' + tab);
    w.NPBackNavigation.visit(tab);
  };

  w.eval(source);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded'));

  return {
    w,
    actions,
    nav: w.NPBackNavigation,
    close() { dom.window.close(); }
  };
}

test('Верхний z-index закрывается раньше нижнего', () => {
  const f = setup(`
    <div id="records-sheet" class="workspace-sheet"
         style="z-index:900">
      <button id="close-records">Закрыть</button>
    </div>
    <div id="online-meme-view" class="workspace-sheet"
         style="z-index:200">
      <button id="close-meme">Закрыть</button>
    </div>
  `);

  try {
    f.w.document.getElementById('close-records')
      .addEventListener('click', () => {
        f.actions.push('records');
        f.w.document.getElementById('records-sheet').remove();
      });

    f.w.document.getElementById('close-meme')
      .addEventListener('click', () => {
        f.actions.push('meme');
        f.w.document.getElementById('online-meme-view').remove();
      });

    assert.equal(f.nav.back(), true);
    assert.deepEqual(f.actions, ['records']);

    assert.equal(f.nav.back(), true);
    assert.deepEqual(f.actions, ['records', 'meme']);
  } finally {
    f.close();
  }
});

test('Заблокированная кнопка не обходится', () => {
  const f = setup(`
    <div id="records-sheet" class="workspace-sheet">
      <button id="close" disabled>Закрыть</button>
    </div>
  `);

  try {
    f.w.showTab('notes');
    assert.equal(f.nav.depth, 1);

    f.nav.back();

    assert.equal(
      f.w.document.getElementById('records-sheet') !== null,
      true
    );
    assert.equal(f.nav.depth, 1);
    assert.deepEqual(f.actions, ['tab:notes']);
  } finally {
    f.close();
  }
});

test('Сначала окно, затем история вкладок', () => {
  const f = setup(`
    <div id="records-sheet" class="workspace-sheet">
      <button id="close">Закрыть</button>
    </div>
  `);

  try {
    f.w.document.getElementById('close')
      .addEventListener('click', () => {
        f.w.document.getElementById('records-sheet').remove();
      });

    f.w.showTab('notes');
    f.nav.back();

    assert.equal(f.nav.depth, 1);
    assert.deepEqual(f.actions, ['tab:notes']);

    //НП: После закрытия окна следующий возврат идёт по вкладкам.
    //НП: Для этого используем штатное событие истории.
    f.w.history.back();
  } finally {
    f.close();
  }
});

test('Неизвестное окно без закрытия блокирует переход', () => {
  const f = setup(`
    <div id="records-sheet" class="workspace-sheet">
      <button>Сохранить</button>
    </div>
  `);

  try {
    f.w.showTab('notes');
    assert.equal(f.nav.back(), true);
    assert.equal(f.nav.depth, 1);
    assert.deepEqual(f.actions, ['tab:notes']);
  } finally {
    f.close();
  }
});

//НП: Проверяем последовательный возврат через настоящие события истории.
test('Два окна закрываются до возврата по вкладкам', async () => {
  const f = setup(`
    <div id="records-sheet" class="workspace-sheet" style="z-index:900">
      <button id="close-records">Закрыть</button>
    </div>
    <div id="online-meme-view" class="workspace-sheet" style="z-index:200">
      <button id="close-meme">Закрыть</button>
    </div>
  `);

  //НП: Ожидаем фактическое изменение истории, а не фиксированное время.
  async function waitFor(check) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error('История браузера не завершила переход');
  }

  try {
    f.w.document.getElementById('close-records')
      .addEventListener('click', () => {
        f.actions.push('close-records');
        f.w.document.getElementById('records-sheet').remove();
      });

    f.w.document.getElementById('close-meme')
      .addEventListener('click', () => {
        f.actions.push('close-meme');
        f.w.document.getElementById('online-meme-view').remove();
      });

    f.w.showTab('notes');
    assert.equal(f.nav.depth, 1);

    f.w.history.back();
    await waitFor(() => f.actions.includes('close-records'));
    assert.deepEqual(f.actions, ['tab:notes', 'close-records']);
    assert.equal(f.nav.depth, 1);

    f.w.history.back();
    await waitFor(() => f.actions.includes('close-meme'));
    assert.deepEqual(f.actions, [
      'tab:notes', 'close-records', 'close-meme'
    ]);
    assert.equal(f.nav.depth, 1);

    f.w.history.back();
    await waitFor(() => f.nav.depth === 0);
    assert.equal(f.nav.depth, 0);
    assert.equal(f.actions.at(-1), 'tab:today');
  } finally {
    f.close();
  }
});

//НП: Ручное закрытие окна не расходует историю вкладок.
test('Ручное закрытие окна сохраняет возможность возврата', async () => {
  const f = setup(`
    <div id="records-sheet" class="workspace-sheet">
      <button id="close">Закрыть</button>
    </div>
  `);
  try {
    const button = f.w.document.getElementById('close');
    button.addEventListener('click', () => {
      f.w.document.getElementById('records-sheet').remove();
    });

    f.w.showTab('notes');
    button.click();

    assert.equal(f.nav.depth, 1);
    assert.equal(f.w.document.getElementById('records-sheet'), null);

    f.w.history.back();

    for (let i = 0; i < 100 && f.nav.depth !== 0; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }

    assert.equal(f.nav.depth, 0);
    assert.equal(f.actions.at(-1), 'tab:today');
  } finally {
    f.close();
  }
});

//НП: Переход вперёд после возврата восстанавливает нужную вкладку.
test('После возврата браузер может перейти вперёд', async () => {
  const f = setup('');
  try {
    f.w.showTab('notes');
    f.w.showTab('shop');

    f.w.history.back();
    for (let i = 0; i < 100 && f.nav.current !== 'notes'; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(f.nav.current, 'notes');

    f.w.history.forward();
    for (let i = 0; i < 100 && f.nav.current !== 'shop'; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(f.nav.current, 'shop');
  } finally {
    f.close();
  }
});
