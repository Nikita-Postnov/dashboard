// MiniApp Today priorities, action routing and safe delivery presentation.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const source = fs.readFileSync(path.join(__dirname, 'miniapp_overview.js'), 'utf8');

function fixture(payload) {
  const dom = new JSDOM(
    '<!doctype html><html><head></head><body data-np-view="today">' +
    '<div id="today-quick-entry">' +
    '<button id="today-quick-voice">Голос</button>' +
    '<button id="today-quick-text">Текст</button></div>' +
    '<div id="reminders-list"></div></body></html>',
    {url:'https://npcore.example', runScripts:'outside-only'}
  );
  const {window} = dom;
  const navigation = [], voice = [], created = [], requests = [];
  window.currentTab = 'today';
  window._npcoreTodayPayload = payload;
  window.showTab = (tab, id) => { navigation.push([tab, id]); };
  window.qaddOpen = opts => voice.push(opts);
  window.openCreateModal = () => created.push('reminder');
  window.qcOpen = mode => created.push(mode);
  window.fetch = async url => {
    requests.push(url);
    return {ok:true, json:async () => ({
      ok:true, items:[{
        id:2, text:'<img src=x onerror=alert(1)>', telegram:'sent',
        vk:'unknown', attempted_ts:1000
      }]
    })};
  };
  window.eval(source);
  if (window.document.readyState === 'loading')
    window.document.dispatchEvent(new window.Event('DOMContentLoaded'));
  return {window, navigation, voice, created, requests, dom};
}

test('Today priorities respect overdue tasks, Moscow reminders, and high priority', () => {
  const data = {
    date:'2026-11-18',
    reminders:[{id:5, text:'Встреча', datetime_local:'2026-11-18T12:15'},
               {id:6, text:'Звонок', datetime_local:'2026-11-18T11:45'}],
    todos:[{id:1,text:'Сдать отчёт',deadline_at:Date.parse('2026-11-17T12:00:00Z')/1000,priority:'normal'},
           {id:2,text:'Сделать сегодня',deadline_at:Date.parse('2026-11-18T12:00:00Z')/1000,priority:'normal'},
           {id:3,text:'Важное',priority:'high'}]
  };
  const {window} = fixture(data);
  const list = window.NPMiniappOverview.priorities(data,
    Date.parse('2026-11-18T09:00:00Z'));
  assert.deepEqual(Array.from(list, x=>[String(x.tab), Number(x.id)]),
    [['todos',1],['reminders',6],['todos',2]]);
  assert.equal(window.document.querySelectorAll('.np-overview-priority').length, 3);
});

test('Priority text is rendered literally and card navigates to original record', () => {
  const {window,navigation} = fixture({
    date:'2026-11-18', reminders:[],
    todos:[{id:3, text:'<img src=x onerror=alert(1)>', priority:'high'}]
  });
  assert.equal(window.document.querySelectorAll('.np-overview-priority img').length,0);
  const button = window.document.querySelector('.np-overview-priority');
  assert.match(button.textContent, /<img src=x/);
  button.click();
  assert.deepEqual(navigation, [['todos',3]]);
});

test('Quick center reuses existing handlers and does not create duplicate forms', () => {
  const {window,navigation,created,voice} = fixture({date:'2026-11-18'});
  const trigger=window.document.getElementById('np-actions-trigger');
  assert.ok(trigger);
  trigger.click();
  assert.equal(trigger.getAttribute('aria-expanded'),'true');
  assert.equal(window.document.getElementById('np-actions-menu').hidden,false);
  window.NPMiniappOverview.action('reminder');
  assert.deepEqual(navigation,[['reminders',undefined]]);
  assert.deepEqual(created,['reminder']);
  window.NPMiniappOverview.action('todo');
  window.NPMiniappOverview.action('note');
  assert.deepEqual(created,['reminder','todo','note']);
  window.NPMiniappOverview.action('text');
  assert.equal(voice.length,1);
  assert.equal(voice[0].autoVoice,false);
});

test('Delivery history is read-only, escaped and distinguishes unknown VK', async () => {
  const {window,requests} = fixture({date:'2026-11-18'});
  await window.NPMiniappOverview.refreshDelivery(true);
  assert.deepEqual(requests,['/api/delivery/reminders']);
  const panel=window.document.getElementById('np-delivery-history');
  assert.ok(panel);
  assert.equal(panel.querySelectorAll('img').length,0);
  assert.match(panel.textContent,/VK: подтверждение не сохранено/);
  assert.match(panel.textContent,/Telegram: отправлено через API/);
  const status=window.NPMiniappOverview.describe(
    {telegram:'sending', vk:'unknown', attempted_ts:1}, 300);
  assert.match(status.telegram,/неизвестен/);
});


test('Today focus is cleared if active Telegram account changes', () => {
  const f=fixture({
    date:'2026-11-18', reminders:[],
    todos:[{id:12,text:'Private account A task',priority:'high'}]
  });
  const focus=f.window.document.getElementById('np-overview-focus');
  assert.match(focus.textContent,/Private account A task/);
  f.window._npcoreTodayOwner=101;
  f.window.Telegram={WebApp:{initDataUnsafe:{user:{id:202}}}};
  f.window.NPMiniappOverview.onTab('today');
  assert.doesNotMatch(focus.textContent,/Private account A task/);
});
