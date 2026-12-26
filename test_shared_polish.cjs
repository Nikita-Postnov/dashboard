const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(__dirname+'/miniapp.html','utf8');
const part=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
function fixture(){
 const dom=new JSDOM('<div id="shared-list"></div>',{runScripts:'outside-only',url:'https://test.local/'}),w=dom.window,box=w.document.getElementById('shared-list');
 const detail={id:9,rev:1,kind:'shop',title:'Продукты',role:'owner',members:[{uid:1,name:'Владелец',role:'owner',me:true,status:'active'},{uid:2,name:'Редактор',role:'editor',status:'active'},{uid:3,name:'Ожидает',role:'editor',status:'invited'}],groups:[],items:[{id:7,text:'Хлеб',quantity:'2',unit:'шт',version:3,done:false,added_by:'Владелец'},{id:8,text:'Сыр',quantity:'1',unit:'кг',version:4,done:true,done_by:'Редактор'}]};
 const calls=[],requests=[],photos=[],prompts=[],messages=[];let release;
 w._shOpen=9;w._shPicker=false;w._shRev=1;w._shReminderBadge=()=>'';w._icon=()=>'';w.toast=x=>messages.push(x);w.confirm=x=>{prompts.push(x);return true;};w.escHtml=s=>{const el=w.document.createElement('span');el.textContent=s;return el.innerHTML;};w._shLoadList=async()=>{};w._shPost=(url,method,body)=>{calls.push({url,method,body});return new Promise(r=>release=r);};w.NPSharedImages={beforeCreate:()=>true,afterCreate:async(id,data)=>photos.push([id,data.ids]),hasNewPhoto:()=>false,queuedNewPhoto:()=>{}};
 w.eval(part('function shQuantityValue(','async function _shPost('));
 w.eval(part('var _shAddBusy=','window.shGroupEdit ='));
 w.eval(part('// SHARED-LINK-ACTIONS:START','// SHARED-LINK-ACTIONS:END'));
 w.eval(part('var _shMemberBusy =','window.shLeave ='));
 w._shRenderList(box,detail,null);
 return{w,box,detail,calls,requests,photos,prompts,messages,render:people=>w._shRenderList(box,detail,people),el:id=>w.document.getElementById(id),resolve:v=>release(v),close:()=>dom.window.close()};
}
test('list header shows progress, pending invitations and role-aware controls',()=>{const f=fixture();try{
 assert.match(f.box.querySelector('.sh-progress').textContent,/Выполнено 1 из 2 · Осталось 1/);
 assert.equal(f.box.querySelector('progress').value,1);assert.equal(f.box.querySelector('progress').max,2);
 assert.match(f.box.querySelector('.sh-people-heading').textContent,/Участники: 2 · ожидают ответа: 1/);
 assert.match(f.box.querySelector('.sh-chip.pending').textContent,/приглашён/);
 assert.equal(f.box.querySelector('.sh-people-heading button').textContent,'➕ Пригласить');
 assert.equal(f.box.querySelector('#sh-item-7 [role=checkbox]').getAttribute('aria-checked'),'false');
 assert.equal(f.box.querySelector('#sh-item-8 [role=checkbox]').getAttribute('aria-checked'),'true');
 assert.match(f.box.querySelector('#sh-item-8 .sh-by').textContent,/Выполнил: Редактор/);
 f.detail.items[0].pending_sync=true;f.render(false);assert.match(f.box.querySelector('.sh-progress').textContent,/Есть изменения в очереди: 1/);assert.match(f.box.querySelector('.sh-pick').textContent,/Не удалось загрузить/);
 f.detail.role='editor';f.render(null);assert.equal(f.box.querySelector('.sh-people-heading button'),null);assert.equal(f.box.querySelector('.sh-chip-remove'),null);
 }finally{f.close();}});
test('double add is one request; photo is attached to originally selected list after navigation',async()=>{const f=fixture();try{
 f.el('sh-add-in').value='Молоко';f.el('sh-add-quantity').value='2,5';f.el('sh-add-unit').value='л';
 const first=f.w.shAdd();await f.w.shAdd();assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,'/api/shared/9/items');assert.equal(f.calls[0].body.quantity,'2.5');assert.equal(f.el('sh-add-photo').disabled,true);
 f.w._shOpen=10;f.box.innerHTML='<div class="sh-add"><input id="sh-add-in" value="Другая запись"></div>';
 f.resolve({ok:true,ids:[11]});await first;assert.deepEqual(f.photos,[[9,[11]]]);assert.equal(f.el('sh-add-in').value,'Другая запись');
 }finally{f.close();}});
test('successful add resets quantity only when the input still describes the saved item',async()=>{const f=fixture();try{
 f.el('sh-add-in').value='Сливки';f.el('sh-add-quantity').value='3';f.el('sh-add-unit').value='л';let p=f.w.shAdd();f.resolve({ok:true,ids:[10]});await p;assert.equal(f.el('sh-add-in').value,'');assert.equal(f.el('sh-add-quantity').value,'1');assert.equal(f.el('sh-add-unit').value,'шт');
 f.el('sh-add-in').value='Рис';f.el('sh-add-quantity').value='4';p=f.w.shAdd();f.el('sh-add-in').value='Гречка';f.el('sh-add-quantity').value='5';f.resolve({ok:true,ids:[12]});await p;assert.equal(f.el('sh-add-in').value,'Гречка');assert.equal(f.el('sh-add-quantity').value,'5');
 }finally{f.close();}});
test('done sends original version and stays locked until refresh; invite and revoke deduplicate',async()=>{const f=fixture();try{
 let refresh;f.w._shLoadList=()=>new Promise(r=>refresh=r);
 let p=f.w.shDone(7,true);await f.w.shDone(7,true);assert.equal(f.calls.length,1);assert.equal(f.calls[0].body.version,3);assert.equal(f.box.querySelector('#sh-item-7 [role=checkbox]').getAttribute('aria-busy'),'true');
 f.resolve({ok:true,queued:true});await new Promise(r=>setImmediate(r));await f.w.shDone(7,true);assert.equal(f.calls.length,1);refresh();await p;
 f.w._shLoadList=async()=>{};p=f.w.shInvite(9,4);await f.w.shInvite(9,4);assert.equal(f.calls.length,2);f.resolve({ok:true});await p;
 p=f.w.shKick(9,3);await f.w.shKick(9,3);assert.equal(f.calls.length,3);assert.match(f.prompts[0],/Отозвать приглашение: Ожидает/);f.resolve({ok:true});await p;
 }finally{f.close();}});
test('access loss removes previously displayed private list rather than showing stale content',async()=>{const f=fixture();try{
 f.w.NPWorkspace={readJson:async()=>{const e=Error('removed');e.status=403;throw e;},snapshot:()=>{}};
 f.w.eval(part('async function _shLoadList(force)','async function _shInvitable('));await f.w._shLoadList(false);
 assert.equal(f.w._shOpen,null);assert.equal(f.w._shCurrentDetail,null);assert.match(f.box.textContent,/Список больше недоступен/);assert.doesNotMatch(f.box.textContent,/Хлеб/);
 }finally{f.close();}});
