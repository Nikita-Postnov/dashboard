const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('miniapp.html', 'utf8');
const start = html.indexOf('window._qaVoiceError = function (visible, message) {');
const end = html.indexOf('\n</script>', start);
assert.ok(start >= 0 && end > start);
const source = html.slice(start, end);

async function scenario(answer, initial = '', plan = null) {
  let recorder;
  let parses = 0;
  const elements = {};
  const requests = [];

  function element(id) {
    if (!elements[id]) {
      const classes = new Set(id === 'qadd-ov' ? ['show'] : []);
      elements[id] = {
        id,
        disabled: false,
        value: id === 'qadd-in' ? initial : '',
        textContent: '',
        style: {display: 'none'},
        classList: {
          add: name => classes.add(name),
          remove: name => classes.delete(name),
          contains: name => classes.has(name)
        }
      };
    }
    return elements[id];
  }

  class FakeRecorder {
    static isTypeSupported() { return false; }
    constructor() {
      recorder = this;
      this.mimeType = 'audio/webm';
      this.state = 'inactive';
    }
    start() { this.state = 'recording'; }
    stop() { this.state = 'inactive'; }
  }

  const context = {
    document: {getElementById: element},
    navigator: {mediaDevices: {
      getUserMedia: async () => ({
        getTracks: () => [{stop() {}}]
      })
    }},
    MediaRecorder: FakeRecorder,
    Blob: class {
      constructor(parts, options) {
        this.parts = parts;
        this.type = options.type;
      }
    },
    FormData: class {
      append() {}
    },
    fetch: async url => {
      requests.push(url);
      return {json: async () => answer};
    },
    setTimeout() {},
    qaddGo() { parses++; },
    _qaResetParsed() {},
    _qaPlanIdle() { return Boolean(plan && plan.active === null); },
    _qaPlanStep() { return plan && plan.active !== null ? plan.steps[plan.active] : null; },
    toast() {},
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context);

  await context.qaddMic();
  if (recorder) {
    recorder.ondataavailable({data: {size: 1}});
    await recorder.onstop();
  }

  return {
    text: element('qadd-in').value,
    warning: element('qadd-voice-error').style.display,
    message: element('qadd-voice-error').textContent,
    parses,
    requests
  };
}

test('Ошибка распознавания сохраняет пустое поле', async () => {
  const r = await scenario({ok: false, error: 'не разобрал речь'});
  assert.equal(r.text, '');
  assert.equal(r.warning, '');
  assert.equal(r.parses, 0);
  assert.deepEqual(r.requests, ['/api/quick_voice']);
});

test('Ошибка не уничтожает введённый текст', async () => {
  const r = await scenario({ok: false}, 'Моя заметка');
  assert.equal(r.text, 'Моя заметка');
  assert.equal(r.warning, '');
  assert.equal(r.parses, 0);
});

test('Пустой успешный ответ не запускает разбор', async () => {
  const r = await scenario({ok: true, text: '   '});
  assert.equal(r.text, '');
  assert.equal(r.warning, '');
  assert.equal(r.parses, 0);
});

test('Успешное распознавание продолжает работать', async () => {
  const r = await scenario({ok: true, text: 'Купить молоко'});
  assert.equal(r.text, 'Купить молоко');
  assert.equal(r.warning, 'none');
  assert.equal(r.parses, 1);
});

test('Серверная ошибка Whisper показывается понятным текстом на ПК и телефоне', async () => {
  const r = await scenario({ok: false, error: 'Не работает VPN-прокси сервера NPCore'});
  assert.equal(r.warning, '');
  assert.equal(r.message, 'Не работает VPN-прокси сервера NPCore');
  assert.equal(r.text, '');
  assert.equal(r.parses, 0);
});

test('Неизвестная ошибка не выводит бессмысленную надпись', async () => {
  const r = await scenario({ok: false});
  assert.match(r.message, /Не удалось распознать речь/);
  assert.equal(r.parses, 0);
});

test('Ожидающий выбора шаг или частично выполненный шаг не запускает микрофон', async () => {
  for (const plan of [{active:null,steps:[]},{active:0,steps:[{partial:true}]}]) {
    const r = await scenario({ok:true,text:'Купить молоко'},'Текущий план',plan);
    assert.deepEqual(r.requests,[]);
    assert.equal(r.text,'Текущий план');
    assert.equal(r.parses,0);
  }
});
