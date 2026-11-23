const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html', 'utf8');
const safeTop = html.match(/function _applySafeTop\(\)\s*\{[\s\S]*?\n\}/)?.[0];

function applySafeTop(platform, safeAreaInset = {}, contentSafeAreaInset = {}) {
  assert.ok(safeTop, '_applySafeTop must exist');
  let value = null;
  const tg = { platform, safeAreaInset, contentSafeAreaInset };
  const document = {
    body: {
      style: {
        setProperty(name, next) {
          if (name === '--safe-top') value = next;
        }
      }
    }
  };
  vm.runInNewContext(safeTop + '\n_applySafeTop();', { tg, document });
  return value;
}

test('Telegram Web K receives space below its overlaid MiniApp titlebar', () => {
  assert.equal(applySafeTop('webk'), '44px');
});

test('Telegram Web A receives the same titlebar inset', () => {
  assert.equal(applySafeTop('weba'), '44px');
});

test('Telegram Web keeps a larger native safe-area inset when reported', () => {
  assert.equal(applySafeTop('webk', { top: 60 }), '60px');
  assert.equal(applySafeTop('webk', { top: 12 }, { top: 8 }), '44px');
});

test('native Telegram clients keep their actual safe-area inset without a web-only offset', () => {
  assert.equal(applySafeTop('android', { top: 24 }, { top: 12 }), '36px');
  assert.equal(applySafeTop('ios'), '');
  assert.equal(applySafeTop('tdesktop'), '');
});

test('MiniApp scrollbars use the active theme instead of a white browser track', () => {
  const css = html.match(/<style id="npcore-telegram-web-layout">([\s\S]*?)<\/style>/)?.[1];
  assert.ok(css, 'Telegram Web layout stylesheet must exist');
  assert.match(css, /scrollbar-color:\s*var\(--overlay-strong\)\s+var\(--bg\)/);
  assert.match(css, /scrollbar-width:\s*thin/);
  assert.match(css, /::-webkit-scrollbar-track[\s\S]*?background:\s*var\(--bg\)/);
  assert.match(css, /::-webkit-scrollbar-thumb[\s\S]*?background:\s*var\(--overlay-strong\)/);
});

test('unified navigation stays in document flow below the Telegram safe inset', () => {
  assert.match(html, /body\s*\{[^}]*padding:\s*max\(12px,\s*var\(--safe-top,\s*env\(safe-area-inset-top\)\)\)/s);
  assert.match(html, /<div class="tabs">/);
  assert.match(html, /src="\/miniapp\/next\.js\?v=20261119-search-fuzzy-layout1"/);
  assert.doesNotMatch(html, /<div class="np-tab-search" role="search"|id="np-tab-search-input"|npcore-tab-search-script/);
});


test('tabs are hidden at first paint on every screen size', () => {
  const head = html.slice(0,html.indexOf('</head>'));
  assert.match(head,/<style id="npcore-nav-first-paint">/);
  assert.match(head,/body\.np-next-compact:not\(\.np-next-nav-open\) \.tabs\s*\{\s*display:\s*none\s*!important/);
  assert.match(html,/<body class="np-next-compact">/);
  assert.ok(html.indexOf('npcore-nav-first-paint') < html.indexOf('<div class="tabs">'));
});
