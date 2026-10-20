const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const html = fs.readFileSync('miniapp.html', 'utf8');

test('keyboard layout is scoped to open modal overlays', () => {
  assert.match(
    html,
    /\.modal-overlay\.kb-open\s*\{[^}]*--np-visible-height/s
  );
  assert.match(
    html,
    /\.modal-overlay\.kb-open \.modal\s*\{[^}]*max-height: calc\(var\(--np-visible-height/s
  );
  assert.match(
    html,
    /overscroll-behavior:\s*contain/
  );
});

test('keyboard geometry uses actual visual viewport height', () => {
  assert.match(
    html,
    /var vv = window\.visualViewport;\s*var height = vv \? vv\.height : window\.innerHeight;/
  );
  assert.match(
    html,
    /style\.setProperty\(\s*'--np-visible-height'/
  );
});

test('existing keyboard focus handling is preserved', () => {
  assert.match(html, /addEventListener\('focusin'/);
  assert.match(html, /addEventListener\('focusout'/);
  assert.match(html, /_syncInputViewport/);
});
