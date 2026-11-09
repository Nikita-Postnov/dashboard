// НП: Проверяем системную сводку без подключения к работающему VPS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname,'miniapp.html'),'utf8');
const from = html.indexOf('// НП: Единая панель состояния.');
const to = html.indexOf('function _renderSystem(d)', from);
assert.ok(from > 0 && to > from, 'Код системной панели должен присутствовать');
const code = html.slice(from,to);
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;')
  .replace(/>/g,'&gt;').replace(/"/g,'&quot;');

function create(overrides={}) {
  const regions = new Map();
  const requests = [];
  const clipboard = [];
  const ctx = {
    window: {}, navigator: {clipboard: {writeText: async text => clipboard.push(text)}},
    document: {getElementById: id => regions.get(id) || null},
    fetch: async (uri,opts) => {
      requests.push({uri,opts});
      return {ok:true,json:async()=>({ok:true,checks:[],events:[]})};
    },
    escHtml: esc,
    _systemFoldStart: (id,title) => '<details id="'+id+'"><summary>'+esc(title)+'</summary>',
    ...overrides
  };
  vm.createContext(ctx);
  vm.runInContext(code,ctx);
  return {ctx,regions,requests,clipboard};
}

test('Система: все новые разделы видны, ошибки экранируются',()=>{
  const {ctx} = create();
  const output = ctx._renderSystemCenter({
    overview:{state:'warning',items:[{label:'Dashboard',state:'ok',detail:'Сервис работает'}]},
    backup:{state:'error',message:'ошибка',latest:{error:'<img src=x onerror=alert(1)>'},
      history:[{status:'failed',finished_at:'2026-11-09T10:00:00Z'}]},
    releases:{state:'ok',current:'abcdef',history:[{sha:'abc',title:'<script>bad()</script>'}]},
    disk_forecast:{state:'warning',message:'Оценка до 90%'}
  });
  for(const id of ['system-overview','system-backups','system-safe-diagnostics',
                   'system-events','system-releases','system-disk-forecast'])
    assert.ok(output.includes(id), id);
  assert.ok(output.includes('&lt;script&gt;'));
  assert.ok(output.includes('&lt;img'));
  assert.ok(!output.includes('<script>') && !output.includes('<img '));
  assert.equal((output.match(/<details/g)||[]).length,
               (output.match(/<\/details>/g)||[]).length);
});

test('Диагностика вызывает только GET /api/system/diagnostics',async()=>{
  const {ctx,regions,requests}=create({
    fetch:async (uri,opts)=>{
      requests.push({uri,opts});
      return {ok:true,json:async()=>({checks:[{ok:true,name:'SQLite',detail:'ok'}]})};
    }
  });
  regions.set('system-safe-diagnostics-result',{textContent:'',innerHTML:''});
  await ctx._npCenterDiagnostics();
  assert.equal(requests.length,1);
  assert.equal(requests[0].uri,'/api/system/diagnostics');
  assert.equal(requests[0].opts.method,undefined);
  assert.match(regions.get('system-safe-diagnostics-result').innerHTML,/SQLite/);
});

test('Журнал загружается без выполнения опасных действий',async()=>{
  const {ctx,regions,requests}=create({
    fetch:async (uri,opts)=>{
      requests.push({uri,opts});
      return {ok:true,json:async()=>({events:[{level:'warning',title:'Перезапуск сервиса'}]})};
    }
  });
  regions.set('system-events-result',{textContent:'',innerHTML:''});
  await ctx._npCenterEvents();
  assert.equal(requests.length,1);
  assert.equal(requests[0].uri,'/api/system/events');
  assert.match(regions.get('system-events-result').innerHTML,/Перезапуск/);
});

test('Откат из интерфейса не запускается: копируется только команда проверки',async()=>{
  const {ctx,regions,clipboard}=create();
  const button={textContent:''};
  regions.set('system-releases',{querySelector:()=>button});
  ctx.window._npSystemRelease={previous:'a'.repeat(40)};
  await ctx._npCenterCopyRollback();
  assert.equal(clipboard.length,1);
  assert.match(clipboard[0],/--check$/);
  assert.ok(!clipboard[0].includes('--apply'));
});
