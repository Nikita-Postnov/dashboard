'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync(require('node:path').join(__dirname, 'miniapp.html'), 'utf8');
const start = html.indexOf('function _renderSystemResources(sys, ts)');
const end = html.indexOf('function _renderSystem(d)', start);
assert.ok(start >= 0 && end > start, 'functions should be in MiniApp');

function setup(fetcher) {
  const button = { disabled: false, textContent: '↻ Обновить' };
  const section = { outerHTML: '' };
  const messages = [];
  const context = {
    fetch: fetcher,
    Date,
    escHtml: (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'),
    toast: (s) => messages.push(s),
    document: {
      getElementById(id) {
        return id === 'system-resources' ? section
          : id === 'sys-resources-refresh' ? button : null;
      }
    }
  };
  vm.runInNewContext(html.slice(start, end), context);
  return { context, button, section, messages };
}

test('resources button fetches fresh disk values without full tab reload', async () => {
  let called = 0;
  const o = setup(async (url, options) => {
    called++;
    assert.match(url, /^\/api\/system\/resources\?fresh=\d+$/);
    assert.equal(options.cache, 'no-store');
    return {
      ok: true,
      json: async () => ({
        system: {
          cpu: '1.0', cpu_pct: 1,
          mem: '1000/2907', mem_pct: 34,
          disk: '14G/30G (47%)', disk_pct: 47,
          load: '0.02 0.03 0.04', uptime_short: '1д',
        },
        ts: '2026-11-08 16:00:00'
      })
    };
  });
  assert.match(o.context._renderSystemResources({disk: '16G/20G (84%)', disk_pct: 84}, '15:00'), /20G/);
  await o.context.refreshSystemResources();
  assert.equal(called, 1);
  assert.match(o.section.outerHTML, /14G\/30G \(47%\)/);
  assert.match(o.section.outerHTML, /Обновлено: 2026-11-08 16:00:00/);
  assert.match(o.section.outerHTML, /CPU/);
  assert.equal(o.button.disabled, false);
  assert.deepEqual(o.messages, ['Ресурсы обновлены']);
});

test('failed update preserves existing metrics and unlocks button', async () => {
  const o = setup(async () => ({ok: false, status: 503}));
  o.section.outerHTML = 'СТАРЫЕ РЕСУРСЫ';
  await o.context.refreshSystemResources();
  assert.equal(o.section.outerHTML, 'СТАРЫЕ РЕСУРСЫ');
  assert.equal(o.button.disabled, false);
  assert.deepEqual(o.messages, ['Не удалось обновить ресурсы']);
});
