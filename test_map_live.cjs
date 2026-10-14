const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const from = html.indexOf('var _mapLiveWatch = null');
const to = html.indexOf('window.mapHere = function () {', from);
assert.ok(from > 0 && to > from, 'Live-map implementation must exist');
const implementation = html.slice(from, to);

function fixture() {
  let next = 0;
  const watches = new Map(), cleared = [], listeners = {};
  const status = {textContent: ''};
  const map = {
    added: [], removed: [], moves: [],
    getZoom: () => 11,
    setView(pos, zoom) { this.moves.push(['setView', pos, zoom]); },
    panTo(pos) { this.moves.push(['panTo', pos]); },
    removeLayer(layer) { this.removed.push(layer); }
  };
  function layer(pos, options) {
    return {
      pos, options,
      addTo(map) { map.added.push(this); return this; },
      setLatLng(pos) { this.pos = pos; },
      setRadius(r) { this.options.radius = r; }
    };
  }
  const env = {
    currentTab: 'map',
    document: {hidden: false, getElementById: id => id === 'map-live-status' ? status : null,
      addEventListener: (name, fn) => { listeners[name] = fn; }},
    window: {addEventListener: (name, fn) => { listeners[name] = fn; }},
    navigator: {geolocation: {
      watchPosition(ok, error, options) { const id = ++next; watches.set(id, {ok, error, options}); return id; },
      clearWatch(id) { cleared.push(id); watches.delete(id); }
    }},
    L: {circle: layer, circleMarker: layer},
    _map: map, _mapPts: [{lat: 1, lon: 2}],
    _navWatch: null,
    _navDist: (a,b) => Math.hypot((a[0]-b[0])*111320, (a[1]-b[1])*111320),
    mapNavStop: () => {}
  };
  vm.createContext(env);
  vm.runInContext(implementation, env);
  return {env, watches, cleared, status, map, listeners};
}
const position = (lat, lon, accuracy) => ({coords: {latitude: lat, longitude: lon, accuracy}});

test('map starts GPS watch, draws live dot and accuracy circle, without adding route points', () => {
  const f = fixture();
  f.env._mapLiveStart();
  assert.equal(f.watches.size, 1);
  f.watches.get(1).ok(position(55.75, 37.61, 15));
  assert.equal(f.map.added.length, 2);
  assert.equal(f.map.moves[0][0], 'setView');
  assert.match(f.status.textContent, /онлайн.*15/);
  assert.equal(f.env._mapPts.length, 1);
  f.watches.get(1).ok(position(55.751, 37.612, 8));
  assert.equal(f.map.added.length, 2, 'GPS should update layers, not add new ones');
  assert.equal(f.map.moves.at(-1)[0], 'panTo');
  assert.equal(f.map.added[0].options.radius, 8);
  assert.equal(f.env._mapPts.length, 1);
});

test('leaving map clears watcher and ignores late location callback', () => {
  const f = fixture();
  f.env._mapLiveStart();
  const late = f.watches.get(1).ok;
  late(position(55.75, 37.61, 15));
  f.env.currentTab = 'notes';
  f.env._mapLiveStop();
  assert.deepEqual(f.cleared, [1]);
  assert.equal(f.map.removed.length, 2);
  const moves = f.map.moves.length;
  late(position(56, 38, 10));
  assert.equal(f.map.moves.length, moves);
  assert.equal(f.status.textContent, '');
});

test('background pause and foreground resume restart only one GPS watcher', () => {
  const f = fixture();
  f.env._mapLiveStart();
  f.env._mapLiveStart();
  assert.equal(f.watches.size, 1);
  f.env.document.hidden = true;
  f.listeners.visibilitychange();
  assert.equal(f.watches.size, 0);
  f.env.document.hidden = false;
  f.listeners.visibilitychange();
  assert.equal(f.watches.size, 1);
  assert.ok(f.watches.has(2));
});

test('GPS permission error is shown as status, not online', () => {
  const f = fixture();
  f.env._mapLiveStart();
  f.watches.get(1).error({code: 1, message: 'denied'});
  assert.match(f.status.textContent, /Разрешите доступ/);
  assert.doesNotMatch(f.status.textContent, /онлайн/);
});
