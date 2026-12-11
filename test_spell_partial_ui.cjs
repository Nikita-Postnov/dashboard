const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const source=fs.readFileSync(__dirname+'/miniapp_spell.js','utf8');
async function render(data, verify){
  const dom=new JSDOM('<div id="spell-list"></div>',{url:'https://miniapp.test',runScripts:'outside-only'});
  const w=dom.window,feedback=[];
  w.Telegram={WebApp:{HapticFeedback:{notificationOccurred:s=>feedback.push(s)}}};
  w.toast=()=>{};
  w.fetch=async()=>({json:async()=>({ok:true,text:'тест',variants:[],meanings:[],...data})});
  try {
    assert.match(html,/spell: \{url:'\/miniapp\/spell\.js\?/);
    w.eval(source);
    w.loadSpell();w.document.getElementById('sp-in').value='тест';
    await w.spellCheck();
    verify(w.document.querySelector('.sp-head').textContent, feedback,w);
  }finally{w.close();}
}
test('partial results never use a confirmed verdict',async()=>{
  for(const correct of [false,true])for(const status of [undefined,'variant','slang']){
    await render({partial:true,correct,status},(head,feedback,w)=>{
      assert.match(head,correct?/проверка неполная: ошибок не обнаружено/:/проверка неполная: возможны ошибки/);
      assert.doesNotMatch(head,/✅|❌|основное жаргонное написание/);
      assert.deepEqual(feedback,['warning']);
      assert.equal(w.localStorage.getItem('spell_hist_v1'),null);
    });
  }
});
test('complete results retain ordinary verdicts',async()=>{
  await render({correct:true},(head,feedback)=>{assert.match(head,/ошибок не найдено/);assert.deepEqual(feedback,['success']);});
  await render({correct:true,meanings:[{word:'тест',when:'пример'}]},head=>assert.match(head,/пишется по-разному/));
  await render({correct:false,variants:[{word:'тест'}]},head=>assert.match(head,/ошибка/));
});
