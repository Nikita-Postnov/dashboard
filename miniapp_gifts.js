(function(){
'use strict';
const statuses={idea:'Идея',planned:'В планах',ordered:'Заказано',bought:'Куплено',given:'Подарено',archived:'Архив'};
const priorities={low:'Низкий',normal:'Обычный',high:'Высокий'};
const root=()=>document.getElementById('gifts-list');
const node=(tag,text)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;return n;};
const button=(text,fn)=>{const n=node('button',text);n.type='button';n.onclick=fn;return n;};
const money=n=>n==null?'—':new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB'}).format(n/100);
let rows=[],generation=0,query='',filter='active',sort='date';
async function request(path='',method='GET',body){
 const r=await fetch('/api/gift-ideas'+path,{method,cache:'no-store',headers:{'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
 const d=await r.json();if(!r.ok||!d.ok)throw Error(typeof d.detail==='string'?d.detail:'Ошибка сохранения');return d;
}
function select(options,value){const s=node('select');for(const [k,v] of Object.entries(options)){const o=node('option',v);o.value=k;s.append(o);}s.value=value;return s;}
function render(){
 const host=root();host.replaceChildren();
 const header=node('h3','Идеи для подарков');host.append(header,button('+ Добавить идею',()=>edit({})));
 const active=rows.filter(x=>x.status!=='archived');
 host.append(node('p','Идей: '+active.length+' · Куплено / подарено: '+active.filter(x=>['bought','given'].includes(x.status)).length));
 host.append(node('p','План: '+money(active.reduce((s,x)=>s+(x.budget||0),0))+' · Факт: '+money(active.reduce((s,x)=>s+(x.actual||0),0))));
 const search=node('input');search.placeholder='Поиск по подарку или получателю';search.value=query;search.oninput=()=>{query=search.value;cards();};
 const f=select({active:'Активные',all:'Все',...statuses},filter);f.onchange=()=>{filter=f.value;cards();};
 const order=select({date:'По дате вручения',new:'Сначала новые',priority:'По приоритету',price:'По бюджету'},sort);order.onchange=()=>{sort=order.value;cards();};
 host.append(search,f,order);const list=node('div');host.append(list);
 function cards(){
 list.replaceChildren();const q=query.trim().toLocaleLowerCase('ru');
 const found=rows.filter(x=>(filter==='all'||(filter==='active'?x.status!=='archived':x.status===filter))&&[x.title,x.recipient,x.occasion,x.notes].join(' ').toLocaleLowerCase('ru').includes(q));
 found.sort((a,b)=>sort==='date'?(a.due||'9999').localeCompare(b.due||'9999'):sort==='priority'?Object.keys(priorities).indexOf(b.priority)-Object.keys(priorities).indexOf(a.priority):sort==='price'?(b.budget||0)-(a.budget||0):b.id-a.id);
 if(!found.length)list.append(node('p','Нет подходящих идей'));
 for(const x of found){
 const card=node('div');card.className='card';card.append(node('strong',x.title),node('p',[x.recipient,x.occasion,x.due].filter(Boolean).join(' · ')),node('p',statuses[x.status]+' · '+priorities[x.priority]),node('p','План: '+money(x.budget)+' · Факт: '+money(x.actual)));
 if(x.notes){const p=node('p',x.notes);p.style.whiteSpace='pre-wrap';card.append(p);}
 if(x.url){const a=node('a','Открыть товар');a.href=x.url;a.target='_blank';a.rel='noopener noreferrer';card.append(a);}
 card.append(button('Изменить',()=>edit(x)),button('Напомнить',()=>{showTab('reminders');openCreateModal();document.getElementById('rem-text').value='Купить подарок: '+x.title+(x.recipient?' — '+x.recipient:'');}),button('Удалить',async()=>{if(!confirm('Удалить идею?'))return;try{await request('/'+x.id,'DELETE');await load();}catch(e){toast(e.message);}}));list.append(card);
 }
 }
 cards();
}
function edit(x){
 const host=root();host.replaceChildren();host.append(node('h3',x.id?'Изменить идею':'Новая идея'));
 const fields={};const form=node('form');
 function field(key,label,type='text',limit=160){const l=node('label',label);const n=node(type==='textarea'?'textarea':'input');if(type!=='textarea')n.type=type;n.maxLength=limit;n.value=x[key]??'';fields[key]=n;l.append(n);form.append(l);}
 field('title','Название');fields.title.required=true;field('recipient','Получатель','text',120);field('occasion','Повод','text',120);field('due','Дата вручения','date');field('notes','Описание','textarea',4000);field('url','Ссылка на товар','url',2000);
 for(const [key,label] of [['budget','План, ₽'],['actual','Факт, ₽']]){field(key,label,'number');fields[key].min='0';fields[key].max='1000000000';fields[key].step='0.01';fields[key].value=x[key]==null?'':String(x[key]/100);}
 for(const [key,label,options,def] of [['status','Статус',statuses,'idea'],['priority','Приоритет',priorities,'normal']]){const l=node('label',label);fields[key]=select(options,x[key]||def);l.append(fields[key]);form.append(l);}
 const save=node('button','Сохранить');save.type='submit';form.append(save,button('Отмена',render));host.append(form);
 form.onsubmit=async e=>{e.preventDefault();if(save.disabled)return;save.disabled=true;try{const data={};for(const [k,v] of Object.entries(fields))data[k]=['budget','actual'].includes(k)?v.value===''?null:Math.round(Number(v.value)*100):v.value;await request(x.id?'/'+x.id:'',x.id?'PUT':'POST',data);await load();}catch(e){toast(e.message);}finally{save.disabled=false;}};
}
async function load(){const seq=++generation;const host=root();host.replaceChildren(node('p','Загрузка…'));try{const d=await request();if(seq!==generation)return;rows=d.items;render();}catch(e){if(seq===generation){host.replaceChildren(node('p',e.message),button('Повторить',load));}}}
window.NPGifts={load};
})();
