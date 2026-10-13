const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),{JSDOM}=require('jsdom');
const html=fs.readFileSync(__dirname+'/miniapp.html','utf8');
function fixture(){
 const dom=new JSDOM('<div id="shared-list"></div>',{url:'https://test.local',runScripts:'outside-only'}),w=dom.window,requests=[],toasts=[];
 let detail={id:9,title:'Список',kind:'shop',rev:1,members:[],role:'editor',items:[{id:1,text:'Первый',done:false},{id:2,text:'Второй',done:false},{id:3,text:'Третий',done:true}]},failure=false,hold;
 w._shOpen=9;w._shReminderBadge=()=>'';w.escHtml=s=>s;w._icon=()=>'';w.toast=s=>toasts.push(s);
 w.fetch=async(url,opt)=>{requests.push(JSON.parse(opt.body));if(hold)await hold;if(failure)throw Error('Нет связи');detail={...detail,rev:detail.rev+1,items:JSON.parse(opt.body).ids.map(id=>detail.items.find(item=>item.id===id))};return new Response('{"ok":true}');};
 w.eval(html.slice(html.indexOf('function shQuantityValue('),html.indexOf('async function _shPost(')));
 w.eval(html.slice(html.indexOf('var _shItemMoving ='),html.indexOf('window.shEdit =')));
 w._shLoadList=async()=>w._shRenderList(w.document.getElementById('shared-list'),detail,null);
 return{w,dom,requests,toasts,setFailure:v=>failure=v,setHold:v=>hold=v,render:()=>w._shLoadList(),order:()=>detail.items.map(item=>item.id)};
}
test('item arrows save a shared order with revision and keep completed items below open ones',async()=>{
 const f=fixture();try{await f.render();const buttons=f.w.document.querySelectorAll('.sh-item-move');assert.equal(buttons[0].disabled,true);assert.equal(buttons[3].disabled,true);assert.equal(buttons[4].disabled,true);assert.equal(buttons[5].disabled,true);await f.w.shMoveItem(2,-1);assert.deepEqual(f.requests,[{ids:[2,1,3],expected_rev:1}]);assert.deepEqual(f.order(),[2,1,3]);assert.equal(f.w.document.querySelectorAll('.sh-item-move')[0].disabled,true);await f.w.shMoveItem(3,-1);assert.equal(f.requests.length,1);}finally{f.dom.window.close();}
});
test('failed and simultaneous movements never replace the order or duplicate a request',async()=>{
 const f=fixture();try{await f.render();f.setFailure(true);let resolve;f.setHold(new Promise(r=>resolve=r));const moving=f.w.shMoveItem(2,-1);await f.w.shMoveItem(2,-1);assert.equal(f.requests.length,1);resolve();await moving;assert.deepEqual(f.order(),[1,2,3]);assert.equal(f.toasts[0],'Нет связи');assert.equal(f.w.document.querySelectorAll('.sh-item-move')[2].disabled,false);}finally{f.dom.window.close();}
});
