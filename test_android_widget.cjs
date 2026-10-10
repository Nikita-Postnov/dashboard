const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {JSDOM} = require('jsdom');
const html = fs.readFileSync(__dirname + '/miniapp.html', 'utf8');
const start = html.indexOf('// Pairing data is short-lived');
const source = html.slice(start, html.indexOf('\nasync function _shLoadList', start));
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture(fetch) {
  const dom = new JSDOM('<body><div id="shared-box"></div></body>', {url:'https://npcore.example',runScripts:'outside-only'});
  const w = dom.window; w.fetch = fetch; const messages=[]; w.toast = x=>messages.push(x);
  w.eval(source); return {w,close:()=>w.close(),messages};
}
const response = data => Promise.resolve({ok:true,json:async()=>data});
test('connect code is copied without storing it as a draft; unsafe device names stay text',async()=>{
  const requests=[];
  const f=fixture((url,options)=>{requests.push([url,options]);return response(url.includes('/pair/')?{code:'A'.repeat(43),expires_in:600}:{devices:[{id:'device/1',name:'<img src=x onerror=alert(1)>'}]});});
  try {
    let copied;Object.defineProperty(f.w.navigator,'clipboard',{value:{writeText:async text=>{copied=text;}}});
    f.w.shAndroidWidget(1);await settle();
    const panel=f.w.document.getElementById('android-widget-panel');
    assert.equal(panel.querySelectorAll('img').length,0);
    assert.equal(f.w.document.getElementById('shared-box').contains(panel),false);
    panel.querySelector('[data-pair]').click();await settle();
    const expected='NPCORE1|https://npcore.example|'+'A'.repeat(43);
    assert.equal(panel.querySelector('input').value,expected);
    assert.equal(f.w.localStorage.length,0);
    panel.querySelector('[data-copy]').click();await settle();assert.equal(copied,expected);
    assert.match(f.messages[0],/скопирован/);
    panel.querySelector('[data-devices] button').click();await settle();
    assert.ok(requests.some(([url,opt])=>url.endsWith('/device%2F1')&&opt.method==='DELETE'));
    const input=panel.querySelector('input');panel.querySelector('[data-close]').click();
    assert.equal(input.value,'');assert.equal(f.w.document.getElementById('android-widget-panel'),null);
  } finally {f.close();}
});
test('an old response cannot fill a closed or newly opened panel',async()=>{
  let release;
  const f=fixture(url=>url.includes('/pair/')?new Promise(resolve=>{release=resolve;}):response({devices:[]}));
  try {
    f.w.shAndroidWidget(1);await settle();
    f.w.document.querySelector('[data-pair]').click();
    f.w.document.querySelector('[data-close]').click();f.w.shAndroidWidget(2);
    release({ok:true,json:async()=>({code:'old',expires_in:600})});await settle();
    assert.equal(f.w.document.querySelector('#android-widget-panel input').value,'');
    assert.equal(f.w.document.querySelector('[data-code]').hidden,true);
  } finally {f.close();}
});
test('code expiry clears its field and clipboard denial selects the real code',async()=>{
  const f=fixture(url=>response(url.includes('/pair/')?{code:'A'.repeat(43),expires_in:600}:{devices:[]}));
  try {
    let expire;f.w.setTimeout=fn=>{expire=fn;return 1;};f.w.clearTimeout=()=>{};
    f.w.shAndroidWidget(1);await settle();f.w.document.querySelector('[data-pair]').click();await settle();
    const input=f.w.document.querySelector('#android-widget-panel input');
    f.w.document.querySelector('[data-copy]').click();await settle();
    assert.equal(input.selectionStart,0);assert.equal(input.selectionEnd,input.value.length);
    expire();assert.equal(input.value,'');assert.equal(f.w.document.querySelector('[data-code]').hidden,true);
  } finally {f.close();}
});
