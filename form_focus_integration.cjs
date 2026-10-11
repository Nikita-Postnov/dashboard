// Read-only browser regression: first click/tap must reach the real input.
// Optional development dependency: Playwright with Chromium installed.
// node form_focus_integration.cjs
const {chromium}=require(process.env.NPCORE_PLAYWRIGHT_MODULE || 'playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const read=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const html=read('miniapp.html').replace(/<script\b[^>]*\bsrc=[^>]*>\s*<\/script>/g,'')
  .replace('</body>','<script>'+read('miniapp_records.js')+'</script><script>'+read('miniapp_workspace.js')+'</script></body>');

async function fixture(route){
  const pathname=new URL(route.request().url()).pathname;
  if(pathname==='/miniapp')return route.fulfill({contentType:'text/html',body:html});
  let data={ok:true,items:[],points:[],services:[],system:{},errors:[],healthchecks:{},lists:[],invites:[],order:[],channels:[],kind:'sport'};
  if(['/api/notes','/api/todos','/api/checks','/api/subs','/api/birthdays'].includes(pathname))data=[];
  if(pathname==='/api/todos/lists')data=['default'];
  if(pathname==='/api/workspace/preferences')data={ok:true,today:{order:[],hidden:[],compact:false},version:'one'};
  if(pathname==='/api/today')data={ok:true,reminders:[],todos:[],birthdays:[],date:'2026-10-11'};
  if(pathname==='/api/ui_prefs')data={ok:true,personal:{hidden_tabs:[],rest_seconds:90},details:{}};
  if(pathname==='/miniapp/version')data={v:'one'};
  if(pathname==='/api/fx')data={ok:true,rates:{USD:80,EUR:90,RUB:1},names:{},date:'2026-10-11'};
  // Every request, including writes and external resources, stays in this fixture.
  return route.fulfill({contentType:'application/json',body:JSON.stringify(data)});
}

const forms=[
  ['task','qc-text',()=>qcOpen('todo'),()=>qcClose()],
  ['note','qc-text',()=>qcOpen('note'),()=>qcClose()],
  ['existing task','qc-text',()=>{window._todosCache=[{id:1,text:'Task',list:'default'}];editTodo(1);},()=>qcClose()],
  ['existing note','qc-text',()=>{window._notesCache=[{id:1,text:'Note',tags:[]}];editNote(1);},()=>qcClose()],
  ['reminder','rem-text',()=>openCreateModal(),()=>closeModal()],
  ['recurring reminder','rec-text',()=>openRecurringModal(),()=>closeRecurringModal()],
  ['birthday','bday-name',()=>openBdayModal(),()=>closeBdayModal()],
  ['dictionary','wd-ed-w',()=>wdOwnOpen(),()=>wdOwnClose()],
  ['expense second field','exp-f-note',()=>expEdit(),()=>expClose()],
  ['subscription','subs-f-name',()=>subsOpenForm(),()=>subsCloseForm(true)],
  ['meter','mtr-a-name',()=>mtrAddOpen(),()=>mtrAddClose()],
  ['quick recognition','qadd-in',()=>qaddOpen(),()=>qaddClose()]
];

async function check(mobile){
  const browser=await chromium.launch({headless:true,
    executablePath:process.env.NPCORE_BROWSER_EXECUTABLE || undefined,
    args:['--no-sandbox','--disable-dev-shm-usage']});
  try{
    const page=await browser.newPage({viewport:mobile?{width:390,height:844}:{width:1100,height:800},isMobile:mobile,hasTouch:mobile});
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',fixture);
    await page.addInitScript(platform=>{
      window.Telegram={WebApp:{initData:'fixture',initDataUnsafe:{user:{id:507121583}},platform,themeParams:{},ready(){},expand(){},onEvent(){},offEvent(){},isVersionAtLeast(){return false;},HapticFeedback:{impactOccurred(){},notificationOccurred(){}},BackButton:{show(){},hide(){},onClick(){}}}};
    },mobile?'android':'tdesktop');
    await page.goto('http://127.0.0.1:7777/miniapp');
    await page.waitForFunction(()=>!!window.NPWorkspace && !!window.NPRecords && !!window._qaddFabClick);
    await page.evaluate(()=>showTab('todos'));
    const fab=await page.locator('#fab').boundingBox();
    await page.mouse.move(fab.x+fab.width/2,fab.y+fab.height/2);
    await page.mouse.down();await page.waitForTimeout(650);await page.mouse.up();
    assert.equal(await page.locator('#qc-overlay').evaluate(n=>n.classList.contains('show')),true);
    assert.equal(await page.locator('#fab-popover-backdrop').isVisible(),false);
    await page.evaluate(()=>qcClose());
    for(const [name,id,open,close] of forms){
      await page.evaluate(()=>{document.getElementById('fab-popover-backdrop').style.display='block';document.getElementById('fab-popover').style.display='block';});
      await page.evaluate(open);
      // Clear automatic focus to test the pointer's first attempt independently.
      await page.evaluate(id=>document.getElementById(id).blur(),id);
      const input=page.locator('#'+id);await input.scrollIntoViewIfNeeded();const rect=await input.boundingBox();
      const at={x:rect.x+Math.min(40,rect.width/2),y:rect.y+Math.min(25,rect.height/2)};
      assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.id,at),id,name+': input covered');
      if(mobile)await page.touchscreen.tap(at.x,at.y);else await page.mouse.click(at.x,at.y);
      assert.equal(await page.evaluate(()=>document.activeElement.id),id,name+': first click missed');
      await page.keyboard.type('X');assert.match(await input.inputValue(),/X/,name+': input did not receive text');
      await page.evaluate(close);
      console.log((mobile?'Android touch emulation':'Desktop')+': '+name+' OK');
    }
    assert.deepEqual(errors,[]);
  }finally{await browser.close();}
}
(async()=>{await check(false);await check(true);})().catch(error=>{console.error(error);process.exitCode=1;});
