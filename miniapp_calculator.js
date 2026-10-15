/* NPCore Calculator: offline-safe arithmetic, scientific, programming and utilities. */
(function (root) {
  'use strict';
  const LIMIT = 420;
  const dec = text => Number(String(text).trim().replace(',', '.'));
  function finite(n) {
    if (!Number.isFinite(n)) throw Error('Результат вне допустимого диапазона');
    return n;
  }
  function fmt(n) {
    if (!Number.isFinite(n)) return '—';
    if (Object.is(n, -0) || n === 0) return '0';
    return Number(n.toPrecision(13)).toLocaleString('ru-RU', {maximumFractionDigits: 12});
  }
  function fact(n) {
    if (!Number.isInteger(n) || n < 0 || n > 170) throw Error('Факториал: целое число от 0 до 170');
    let x = 1;
    for (let i = 2; i <= n; i++) x *= i;
    return x;
  }
  function expression(source, angle='deg', answer=0, memory=0) {
    const input = String(source).replace(/(\d),(\d)/g, '$1.$2')
      .replace(/[×]/g, '*').replace(/[÷]/g, '/').replace(/[−]/g, '-');
    if (!input.trim() || input.length > LIMIT) throw Error('Введите выражение до 420 символов');
    const tokens = [];
    const re = /\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_πφτ]+|[()+*/^%!;−-]/gy;
    let pos = 0;
    while (pos < input.length) {
      re.lastIndex = pos;
      const m = re.exec(input);
      if (!m || m.index !== pos) throw Error('Недопустимый символ в выражении');
      pos = re.lastIndex;
      if (!/^\s+$/.test(m[0])) tokens.push(m[0]);
      if (tokens.length > 200) throw Error('Слишком длинное выражение');
    }
    let i = 0, depth = 0;
    const peek = () => tokens[i];
    const pop = v => peek() === v && (i++, true);
    const next = () => tokens[i++];
    const radians = v => angle === 'deg' ? v * Math.PI / 180 : v;
    const degrees = v => angle === 'deg' ? v * 180 / Math.PI : v;
    const funcs = {
      sin: x => Math.sin(radians(x)), cos: x => Math.cos(radians(x)),
      tan: x => Math.tan(radians(x)), asin: x => degrees(Math.asin(x)),
      acos: x => degrees(Math.acos(x)), atan: x => degrees(Math.atan(x)),
      sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
      sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs,
      ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp,
      floor: Math.floor, ceil: Math.ceil, round: Math.round,
      sign: Math.sign, fact, factorial: fact,
      pow: (a,b) => Math.pow(a,b), root: (a,b) => Math.pow(a,1/b),
      min: (...a) => Math.min(...a), max: (...a) => Math.max(...a),
      gcd: (a,b) => {
        if (![a,b].every(Number.isSafeInteger)) throw Error('НОД: нужны целые числа');
        a = Math.abs(a); b = Math.abs(b);
        while (b) { const t = b; b = a % b; a = t; }
        return a;
      },
      lcm: (a,b) => a === 0 || b === 0 ? 0 : Math.abs(a / funcs.gcd(a,b) * b),
      ncr: (a,b) => {
        if (![a,b].every(Number.isInteger) || a < 0 || b < 0 || b > a || a > 170)
          throw Error('C(n;k): 0 ≤ k ≤ n ≤ 170');
        b = Math.min(b, a-b);
        let z = 1; for (let j=1;j<=b;j++) z=z*(a-b+j)/j; return z;
      },
      npr: (a,b) => {
        if (![a,b].every(Number.isInteger) || a < 0 || b < 0 || b > a || a > 170)
          throw Error('A(n;k): 0 ≤ k ≤ n ≤ 170');
        let z = 1; for(let j=0;j<b;j++) z *= a-j; return z;
      },
      mod: (a,b) => { if (!b) throw Error('Деление на ноль'); return a%b; }
    };
    function primary() {
      if (++depth > 36) throw Error('Слишком глубокие скобки');
      try {
        if (pop('(')) {
          const n = add();
          if (!pop(')')) throw Error('Пропущена закрывающая скобка');
          return n;
        }
        const t = next();
        if (t === undefined) throw Error('Незавершённое выражение');
        if (/^(?:\d|\.)/.test(t)) {
          const n = Number(t);
          if (!Number.isFinite(n)) throw Error('Число слишком велико');
          return n;
        }
        const key = String(t).toLowerCase();
        const constants = {pi:Math.PI, 'π':Math.PI, e:Math.E, tau:2*Math.PI, 'τ':2*Math.PI,
          phi:(1+Math.sqrt(5))/2, 'φ':(1+Math.sqrt(5))/2, ans:answer, mem:memory};
        if (Object.prototype.hasOwnProperty.call(constants, key)) return constants[key];
        if (!Object.prototype.hasOwnProperty.call(funcs, key)) throw Error('Неизвестная функция: ' + t);
        if (!pop('(')) throw Error('После ' + t + ' нужны скобки');
        const args = [];
        if (!pop(')')) {
          do { args.push(add()); } while (pop(';'));
          if (!pop(')')) throw Error('Пропущена закрывающая скобка');
        }
        const pair = ['pow','root','gcd','lcm','ncr','npr','mod'];
        if (pair.includes(key) && args.length !== 2) throw Error(t + ' требует 2 аргумента через ;');
        if (!pair.includes(key) && ['min','max'].includes(key) && !args.length) throw Error('Нет аргументов');
        if (!pair.includes(key) && !['min','max'].includes(key) && args.length !== 1)
          throw Error(t + ' требует 1 аргумент');
        return finite(funcs[key](...args));
      } finally { depth--; }
    }
    function postfix() {
      let n = primary();
      while (peek() === '!' || peek() === '%') {
        n = next() === '!' ? fact(n) : n / 100;
      }
      return n;
    }
    function power() {
      let n = postfix();
      if (pop('^')) n = Math.pow(n, unary());
      return finite(n);
    }
    function unary() {
      if (pop('+')) return unary();
      if (pop('-')) return -unary();
      return power();
    }
    function multiply() {
      let n = unary();
      while (true) {
        if (pop('*')) n *= unary();
        else if (pop('/')) { const d = unary(); if (!d) throw Error('Деление на ноль'); n /= d; }
        else if (peek() === '(' || /^[A-Za-z_πφτ]/.test(peek() || '') || /^(?:\d|\.)/.test(peek() || '')) n *= unary();
        else break;
        finite(n);
      }
      return n;
    }
    function add() {
      let n = multiply();
      while (peek() === '+' || peek() === '-') {
        n = next() === '+' ? n + multiply() : n - multiply();
        finite(n);
      }
      return n;
    }
    const result = finite(add());
    if (i !== tokens.length) throw Error('Лишняя часть выражения');
    return result;
  }

  const UNITS = {
    'Длина': {м:1, км:1000, см:.01, мм:.001, миля:1609.344, ярд:.9144, фут:.3048, дюйм:.0254, 'морская миля':1852},
    'Площадь': {'м²':1,'км²':1e6,'см²':1e-4, га:10000, акр:4046.8564224,'фут²':.09290304},
    'Объём': {л:1,'м³':1000, мл:.001,'галлон США':3.785411784,'кварта США':.946352946,'чашка США':.2365882365},
    'Масса': {кг:1, г:.001, мг:1e-6, т:1000, фунт:.45359237, унция:.028349523125},
    'Время': {с:1, мин:60, ч:3600, день:86400, неделя:604800},
    'Скорость': {'м/с':1,'км/ч':1/3.6, mph:.44704, узел:1852/3600},
    'Давление': {Па:1, кПа:1000, бар:100000, атм:101325, psi:6894.757293},
    'Энергия': {Дж:1, кДж:1000, кал:4.184, ккал:4184, Втч:3600, кВтч:3600000},
    'Мощность': {Вт:1, кВт:1000, лс:735.49875},
    'Данные': {бит:0.125, Б:1, КБ:1000, МБ:1e6, ГБ:1e9, КиБ:1024, МиБ:1048576, ГиБ:1073741824},
    'Частота': {Гц:1, кГц:1000, МГц:1e6, ГГц:1e9},
    'Угол': {рад:1, град:Math.PI/180, гон:Math.PI/200},
    'Температура': {'°C':1,'°F':1, K:1}
  };
  function convert(value, category, from, to) {
    const n = dec(value);
    if (!Number.isFinite(n)) throw Error('Введите число');
    const units = UNITS[category];
    if (!units || !(from in units) || !(to in units)) throw Error('Выберите единицы');
    if (category === 'Температура') {
      const c = from === '°C' ? n : from === '°F' ? (n-32)*5/9 : n-273.15;
      if (c < -273.150000001) throw Error('Температура ниже абсолютного нуля');
      return finite(to === '°C' ? c : to === '°F' ? c*9/5+32 : c+273.15);
    }
    return finite(n*units[from]/units[to]);
  }
  function statistics(input) {
    const raw=String(input).trim().split(/[;\s]+/).filter(Boolean);
    if (!raw.length || raw.length > 1000) throw Error('Введите от 1 до 1000 чисел');
    const values=raw.map(dec);
    if (!values.every(Number.isFinite)) throw Error('Числа разделяйте пробелом, ; или новой строкой');
    const sorted=[...values].sort((a,b)=>a-b), n=values.length;
    const sum=finite(values.reduce((a,b)=>a+b,0)), mean=sum/n;
    const med=n%2?sorted[(n-1)/2]:(sorted[n/2-1]+sorted[n/2])/2;
    const square=finite(values.reduce((a,b)=>a+(b-mean)**2,0));
    const map=new Map();for (const v of values) map.set(v,(map.get(v)||0)+1);
    const maxFreq=Math.max(...map.values());
    const mode=maxFreq>1?[...map].filter(x=>x[1]===maxFreq).map(x=>x[0]):[];
    return {count:n,sum,mean,median:med,min:sorted[0],max:sorted[n-1],
      range:sorted[n-1]-sorted[0],variance:square/n,stdev:Math.sqrt(square/n),
      sampleVariance:n>1?square/(n-1):null, sampleStdev:n>1?Math.sqrt(square/(n-1)):null, mode};
  }
  function finance(kind, amount, rate, term) {
    const a=dec(amount), r=dec(rate), n=dec(term);
    if (![a,r,n].every(Number.isFinite)) throw Error('Введите числовые значения');
    if (a<0 || Math.abs(r)>1000000 || n<0) throw Error('Проверьте исходные числа');
    if (kind==='discount') return {result:finite(a*(1-r/100)), extra:finite(a*r/100), label:'После скидки', detail:'Экономия'};
    if (kind==='tax') return {result:finite(a*(1+r/100)), extra:finite(a*r/100), label:'С налогом / наценкой', detail:'Добавлено'};
    if (kind==='tip') return {result:finite(a*(1+r/100)), extra:finite(a*r/100), label:'Итого с чаевыми', detail:'Чаевые'};
    if (kind==='interest') return {result:finite(a*Math.pow(1+r/100,n)), extra:finite(a*(Math.pow(1+r/100,n)-1)), label:'Будущая сумма', detail:'Проценты'};
    if (kind==='loan') {
      if (!Number.isInteger(n) || n<1 || n>1200 || r<0) throw Error('Срок кредита: 1–1200 месяцев, ставка неотрицательна');
      const m=r/1200, payment=m===0?a/n:a*m/(1-Math.pow(1+m,-n));
      const total=finite(payment*n);
      return {result:finite(payment),extra:finite(total-a),label:'Платёж в месяц',detail:'Переплата'};
    }
    throw Error('Неизвестный вид расчёта');
  }
  function dateMath(a,b,offset) {
    function parse(date) {
      if (!/^\d{4}-\d\d-\d\d$/.test(date)) throw Error('Укажите дату');
      const [y,m,d]=date.split('-').map(Number);
      const utc=Date.UTC(y,m-1,d), dt=new Date(utc);
      if (dt.getUTCFullYear()!==y || dt.getUTCMonth()!==m-1 || dt.getUTCDate()!==d) throw Error('Неверная дата');
      return utc;
    }
    const start=parse(a), end=parse(b), shift=Number(offset);
    if (!Number.isSafeInteger(shift) || Math.abs(shift)>1000000) throw Error('Смещение: целое количество дней');
    const shifted=new Date(start+shift*86400000);
    return {days:Math.round((end-start)/86400000), added:shifted.toISOString().slice(0,10)};
  }

  // Calendar arithmetic uses local wall-clock dates, with end-of-month clamping.
  function parseClock(value) {
    const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(value||''));
    if(!m)throw Error('Укажите дату и время');
    const [y,month,day,hour,minute,second]=m.slice(1).map(Number);
    if(y<1||y>9999||month<1||month>12||day<1||day>31||hour>23||minute>59||second>59)
      throw Error('Неверная дата или время');
    const d=new Date(0);
    d.setFullYear(y,month-1,day);
    d.setHours(hour,minute,second,0);
    if(d.getFullYear()!==y||d.getMonth()!==month-1||d.getDate()!==day
      ||d.getHours()!==hour||d.getMinutes()!==minute||d.getSeconds()!==second)
      throw Error('Неверная дата или время');
    return d;
  }
  function clockValue(date) {
    const p=n=>String(n).padStart(2,'0');
    return String(date.getFullYear()).padStart(4,'0')+'-'+p(date.getMonth()+1)+'-'+p(date.getDate())
      +'T'+p(date.getHours())+':'+p(date.getMinutes())+':'+p(date.getSeconds());
  }
  function clockLabel(date) {
    const dow=['вс','пн','вт','ср','чт','пт','сб'];
    const p=n=>String(n).padStart(2,'0');
    return p(date.getDate())+'.'+p(date.getMonth()+1)+'.'+date.getFullYear()+' '
      +p(date.getHours())+':'+p(date.getMinutes())+':'+p(date.getSeconds())
      +' ('+dow[date.getDay()]+')';
  }
  function clockMonths(date, offset) {
    const d=new Date(date.getTime()), day=d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth()+offset);
    if(!Number.isFinite(d.getTime()))throw Error('Дата вне допустимого диапазона');
    const last=new Date(d.getTime());
    last.setMonth(last.getMonth()+1);
    last.setDate(0);
    d.setDate(Math.min(day,last.getDate()));
    return d;
  }
  function timeShift(base, increments={}) {
    const date=parseClock(base), delta={};
    for(const field of ['years','months','weeks','days','hours','minutes','seconds']){
      const raw=increments[field]??0;
      const n=raw===''?0:Number(raw);
      if(!Number.isSafeInteger(n)||Math.abs(n)>1000000)throw Error('Интервал: нужны целые числа до 1 000 000');
      delta[field]=n;
    }
    const d=clockMonths(date,delta.years*12+delta.months);
    d.setDate(d.getDate()+delta.weeks*7+delta.days);
    d.setHours(d.getHours()+delta.hours);
    d.setMinutes(d.getMinutes()+delta.minutes);
    d.setSeconds(d.getSeconds()+delta.seconds);
    if(!Number.isFinite(d.getTime())||d.getFullYear()<1||d.getFullYear()>9999)
      throw Error('Дата вне допустимого диапазона');
    return {value:clockValue(d),text:clockLabel(d)};
  }
  function timeUntil(target,now=new Date()) {
    const goal=parseClock(target), current=now instanceof Date?new Date(now):parseClock(now);
    if(!Number.isFinite(current.getTime()))throw Error('Неверное текущее время');
    const past=goal.getTime()<current.getTime();
    const a=new Date(Math.min(goal.getTime(),current.getTime()));
    const b=new Date(Math.max(goal.getTime(),current.getTime()));
    let months=(b.getFullYear()-a.getFullYear())*12+b.getMonth()-a.getMonth();
    let cursor=clockMonths(a,months);
    if(cursor>b){months--;cursor=clockMonths(a,months);}
    let days=0;
    while(true){
      const next=new Date(cursor.getTime());
      next.setDate(next.getDate()+1);
      if(next>b)break;
      days++;
      cursor=next;
    }
    let rest=Math.floor((b.getTime()-cursor.getTime())/1000);
    const hours=Math.floor(rest/3600);rest%=3600;
    const minutes=Math.floor(rest/60),seconds=rest%60;
    const years=Math.floor(months/12),remMonths=months%12;
    const parts=[[years,'г'],[remMonths,'мес'],[days,'дн'],
      [hours,'ч'],[minutes,'мин'],[seconds,'сек']]
      .filter(x=>x[0]>0).map(x=>x[0]+' '+x[1]);
    return {past,years,months:remMonths,days,hours,minutes,seconds,
      text:(past?'Прошло: ':'Осталось: ')+(parts.join(' ')||'меньше секунды')};
  }
  const MASK=(1n<<64n)-1n;
  function programmer(a,b,base,op) {
    const prefixes={2:/^[01]+$/i,8:/^[0-7]+$/i,10:/^\d+$/,16:/^[0-9a-f]+$/i};
    const radix=Number(base);
    if (!(radix in prefixes)) throw Error('Основание: 2, 8, 10 или 16');
    function read(v) {
      let s=String(v).trim().replace(/\s/g,'').replace(/^0[xob]/i,'');
      if (!prefixes[radix].test(s)) throw Error('Недопустимая цифра для выбранной системы');
      const prefix=radix===16?'0x':radix===8?'0o':radix===2?'0b':'';
      const number=BigInt(prefix+s);
      if (number<0n || number>MASK) throw Error('Допустимы беззнаковые числа от 0 до 2⁶⁴−1');
      return number;
    }
    const x=read(a), y=(op==='NOT'||op==='VALUE')?0n:read(b);
    if ((op==='SHL'||op==='SHR') && y>63n) throw Error('Сдвиг: 0–63 разряда');
    const result=op==='AND'?x&y:op==='OR'?x|y:op==='XOR'?x^y:
      op==='NOT'?(~x)&MASK:op==='SHL'?(x<<y)&MASK:op==='SHR'?x>>y:x;
    return {DEC:result.toString(10),HEX:result.toString(16).toUpperCase(),
      OCT:result.toString(8),BIN:result.toString(2)};
  }
  function currency(amount,from,to,rates) {
    const n=dec(amount), a=Number(rates?.[from]), b=Number(rates?.[to]);
    if (![n,a,b].every(Number.isFinite)||a<=0||b<=0) throw Error('Курс для валюты недоступен');
    return finite(n*a/b);
  }
  const API={expression,convert,statistics,finance,dateMath,timeShift,timeUntil,programmer,currency,units:UNITS,format:fmt};
  if (typeof module!=='undefined' && module.exports) module.exports=API;
  root.NPCalculator=API;
  if (typeof document==='undefined') return;

  const $=id=>document.getElementById(id);
  let started=false, mode='basic', angle='deg', answer=0, memory=0, fxData=null, draft='', timeMode='add';
  const memoryKey='npcore_calc_memory_v1';
  try { const saved=Number(localStorage.getItem(memoryKey));if(Number.isFinite(saved))memory=saved; } catch(_) {}
  function saveMemory(){try{localStorage.setItem(memoryKey,String(memory));}catch(_){}}
  const key='npcore_calc_history_v1';
  let history=[];
  try { const raw=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(raw))history=raw.slice(0,30); }catch(_){}
  const safe=text=>String(text).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  function node(type,className='',text) { const x=document.createElement(type);x.className=className;if(text!==undefined)x.textContent=text;return x; }
  function action(label,what,kind='') {
    return '<button type="button" class="npc-key '+kind+'" data-action="'+safe(what)+'">'+safe(label)+'</button>';
  }
  const keypad=[
    ['AC','clear'],['⌫','back'],['(', '('],[')',')'],
    ['7','7'],['8','8'],['9','9'],['÷','/'],
    ['4','4'],['5','5'],['6','6'],['×','*'],
    ['1','1'],['2','2'],['3','3'],['−','-'],
    ['±','sign'],['0','0'],[',','.'],['+','+'],
    ['%','%'],['x²','^2'],['Ans','ans'],['=','equals']
  ];
  const scientific=[
    ['sin','sin('],['cos','cos('],['tan','tan('],['π','pi'],['e','e'],
    ['asin','asin('],['acos','acos('],['atan','atan('],['xʸ','^'],['n!','!'],
    ['√','sqrt('],['∛','cbrt('],['ln','ln('],['log','log('],['1/x','inverse'],
    ['|x|','abs('],['eˣ','exp('],['log₂','log2('],['x mod y','mod('],['C(n;k)','ncr('],
    ['A(n;k)','npr('],['НОД','gcd('],['НОК','lcm('],['min','min('],['max','max('],
    ['sinh','sinh('],['cosh','cosh('],['tanh','tanh('],['⌊x⌋','floor('],['⌈x⌉','ceil('],
    ['φ','phi'],['τ','tau'],['округл.','round('],['корень','root('],['степень','pow(']
  ];
  const tabs=[['basic','Обычный'],['scientific','Инженерный'],['programmer','Программист'],
    ['converter','Единицы'],['currency','Валюты'],['statistics','Статистика'],
    ['finance','Финансы'],['dates','Даты'],['time','Время']];
  function init() {
    if (started) return;
    const host=$('calculator-list');if(!host)return;
    started=true;
    host.innerHTML='<div class="npc-calc"><div class="npc-modes-wrap">'
      +'<button type="button" class="npc-modes-scroll" data-calc-scroll="-1" aria-label="Режимы влево" title="Режимы влево">‹</button>'
      +'<div class="npc-modes" role="tablist" aria-label="Режим калькулятора">'
      +tabs.map(([id,label])=>'<button type="button" role="tab" data-mode="'+id+'">'+label+'</button>').join('')
      +'</div><button type="button" class="npc-modes-scroll" data-calc-scroll="1" aria-label="Режимы вправо" title="Режимы вправо">›</button>'
      +'</div><div id="npc-calc-body"></div><div class="npc-feedback" id="npc-calc-error" role="status" aria-live="polite"></div></div>';
    const modesBar=host.querySelector('.npc-modes');
    function updateModeArrows(){
      const maximum=Math.max(0,modesBar.scrollWidth-modesBar.clientWidth);
      host.querySelector('[data-calc-scroll="-1"]').disabled=modesBar.scrollLeft<=1;
      host.querySelector('[data-calc-scroll="1"]').disabled=modesBar.scrollLeft>=maximum-1;
    }
    function moveModes(distance){
      const maximum=Math.max(0,modesBar.scrollWidth-modesBar.clientWidth);
      modesBar.scrollLeft=Math.max(0,Math.min(maximum,modesBar.scrollLeft+distance));
      updateModeArrows();
    }
    modesBar.addEventListener('scroll',updateModeArrows,{passive:true});
    // Scroll over the mode strip with a desktop mouse wheel.
    modesBar.addEventListener('wheel',e=>{
      if(e.ctrlKey||e.metaKey||Math.abs(e.deltaY)<=Math.abs(e.deltaX))return;
      if(window.matchMedia&&!window.matchMedia('(hover: hover) and (pointer: fine)').matches)return;
      const amount=e.deltaY*(e.deltaMode===1?32:e.deltaMode===2?modesBar.clientWidth:1);
      const previous=modesBar.scrollLeft;
      moveModes(amount);
      if(Math.abs(modesBar.scrollLeft-previous)>0.5)e.preventDefault();
    },{passive:false});
    window.addEventListener('resize',updateModeArrows);
    updateModeArrows();
    if(typeof requestAnimationFrame==='function')requestAnimationFrame(updateModeArrows);
    // Pointer taps must not steal focus from the expression or open the mobile keyboard.
    // Native click handlers still run; keyboard navigation is unaffected.
    host.addEventListener('pointerdown',e=>{
      if(e.target.closest('button[data-action],button[data-mode],button[data-history],button[data-calc-scroll]')) e.preventDefault();
    },{passive:false});
    host.addEventListener('mousedown',e=>{
      if(e.target.closest('button[data-action],button[data-mode],button[data-history],button[data-calc-scroll]')) e.preventDefault();
    });
    host.addEventListener('click',e=>{
      const scrollButton=e.target.closest('[data-calc-scroll]');
      if(scrollButton){
        moveModes(Number(scrollButton.dataset.calcScroll)*Math.max(160,Math.floor(modesBar.clientWidth*.7)));
        return;
      }
      const modeButton=e.target.closest('[data-mode]');
      if(modeButton){
        if(mode===modeButton.dataset.mode)return;
        mode=modeButton.dataset.mode;render();return;
      }
      const button=e.target.closest('[data-action]');
      if(button){perform(button.dataset.action);return;}
      const historical=e.target.closest('[data-history]');
      if(historical){
        const entry=history[Number(historical.dataset.history)];
        if(entry){
          if(mode!=='basic'){mode='basic';render();}
          $('npc-expression').value=entry.expr;calculate();
        }
        return;
      }
    });
    host.addEventListener('input',e=>{
      if(e.target.id==='npc-expression')calculate(true);
      else if(e.target.matches('[data-calc-input]'))updateMode();
    });
    host.addEventListener('change',e=>{if(e.target.matches('[data-calc-input]')){if(mode==='currency' && e.target.id==='npc-currency-from'){}updateMode();}});
    host.addEventListener('keydown',e=>{
      if(e.target.id==='npc-expression' && e.key==='Enter'){e.preventDefault();commit();}
      if(e.target.id==='npc-expression' && e.key==='Escape'){e.preventDefault();$('npc-expression').value='';calculate(true);}
    });
    render();
  }
  function warning(text){const x=$('npc-calc-error');if(x)x.textContent=text||'';}
  function render(){
    document.querySelectorAll('#calculator-list [data-mode]').forEach(x=>{const sel=x.dataset.mode===mode;x.setAttribute('aria-selected',String(sel));x.classList.toggle('active',sel);});
    warning('');
    if(mode==='basic'||mode==='scientific')renderMath();
    else if(mode==='programmer')renderProgrammer();
    else if(mode==='converter')renderConverter();
    else if(mode==='currency')renderCurrency();
    else if(mode==='statistics')renderStats();
    else if(mode==='finance')renderFinance();
    else if(mode==='dates')renderDates();
    else if(mode==='time')renderTime();
    updateMode();
  }
  function historyHtml(){
    return history.map((entry,i)=>'<button type="button" data-history="'+i+'"><span>'+safe(entry.expr)+'</span><b>'+safe(entry.value)+'</b></button>').join('');
  }
  function updateHistory(){
    const entries=$('npc-history-entries');
    if(entries)entries.innerHTML=historyHtml();
  }
  function renderMath(){
    const adv=mode==='scientific';
    $('npc-calc-body').innerHTML='<div class="npc-panel"><div class="npc-calc-toolbar">'
      +action('MC','mc')+action('MR','mr')+action('M+','mplus')+action('M−','mminus')
      +(adv?action(angle.toUpperCase(),'angle','npc-active'):'')+'</div>'
      +'<label for="npc-expression" class="npc-label">Выражение</label>'
      +'<input id="npc-expression" inputmode="decimal" autocapitalize="off" autocomplete="off" spellcheck="false" maxlength="420" value="'+safe(draft)+'" placeholder="0" />'
      +'<output class="npc-calc-display" id="npc-preview">0</output>'
      +'<div class="npc-calc-tools">'+action('Копировать','copy')+action('В память','ms')+'</div>'
      +(adv?'<div class="npc-sci-grid">'+scientific.map(([t,v])=>action(t,v)).join('')+'</div>':'')
      +'<div class="npc-key-grid">'+keypad.map(([t,v])=>action(t,v,v==='equals'?'npc-equals':'')).join('')+'</div>'
      +'</div><details class="npc-panel npc-history"><summary>История вычислений</summary><div id="npc-history-entries">'+historyHtml()
      +'</div>'+action('Очистить историю','history-clear')+'</details>';
  }
  function place(str) {
    const x=$('npc-expression');if(!x)return;
    const start=x.selectionStart??x.value.length,end=x.selectionEnd??start;
    const next=x.value.slice(0,start)+str+x.value.slice(end);
    if(next.length>LIMIT)return warning('Максимум 420 символов');
    x.value=next;
    if(typeof x.setSelectionRange==='function') x.setSelectionRange(start+str.length,start+str.length);
    calculate(true);
  }
  function calculate(silent=false){
    const exp=$('npc-expression'),out=$('npc-preview');
    if(!exp||!out)return;
    draft=exp.value;
    if(!exp.value.trim()){out.textContent='0';if(!silent)warning('');return;}
    try{const v=expression(exp.value,angle,answer,memory);out.textContent=fmt(v);if(!silent)warning('');return v;}
    catch(e){out.textContent='—';if(!silent)warning(e.message);return null;}
  }
  function commit(){
    const exp=$('npc-expression');if(!exp?.value.trim())return;
    const value=calculate();if(value===null)return;
    answer=value;
    history.unshift({expr:exp.value,value:fmt(value)});
    history=history.slice(0,30);
    try{localStorage.setItem(key,JSON.stringify(history));}catch(_){}
    draft=String(Number(value.toPrecision(13)));
    // Update just the existing input, preview and history; preserve the keypad and scroll.
    exp.value=draft;
    if(document.activeElement===exp&&typeof exp.setSelectionRange==='function'){
      exp.setSelectionRange(draft.length,draft.length);
    }
    calculate(true);
    updateHistory();
  }
  async function copy(text) {
    if(!text)return;
    try{
      if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(text);}
      else {
        const field=document.createElement('textarea');field.value=text;field.readOnly=true;
        field.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
        const scrollX=window.scrollX,scrollY=window.scrollY;
        document.body.append(field);field.select();
        const success=document.execCommand('copy');field.remove();
        if(window.scrollX!==scrollX||window.scrollY!==scrollY)window.scrollTo(scrollX,scrollY);
        if(!success)throw Error('copy');
      }
      warning('Скопировано');
    }catch(_){warning('Не удалось скопировать — выделите результат вручную');}
  }
  function perform(a){
    const e=$('npc-expression');
    if(a==='history-clear'){history=[];try{localStorage.removeItem(key);}catch(_){}updateHistory();return;}
    if(a==='angle'){
      angle=angle==='deg'?'rad':'deg';
      const button=document.querySelector('#calculator-list [data-action="angle"]');
      if(button)button.textContent=angle.toUpperCase();
      calculate(true);return;
    }
    if(a==='copy')return copy($('npc-preview')?.textContent);
    if(a==='mc'){memory=0;saveMemory();warning('Память очищена');return;}
    if(a==='mr')return place('('+memory+')');
    if(a==='ms'||a==='mplus'||a==='mminus'){
      const v=calculate();if(v===null)return;
      memory=a==='ms'?v:a==='mplus'?memory+v:memory-v;saveMemory();warning('M = '+fmt(memory));return;
    }
    if(a==='equals')return commit();
    if(a==='clear'){e.value='';return calculate();}
    if(a==='back'){const i=e.selectionStart??e.value.length,j=e.selectionEnd??i;
      e.value=j>i?e.value.slice(0,i)+e.value.slice(j):e.value.slice(0,Math.max(0,i-1))+e.value.slice(i);
      if(typeof e.setSelectionRange==='function')
        e.setSelectionRange(Math.max(0,i-1),Math.max(0,i-1));
      return calculate(true);}
    if(a==='sign'){e.value='-('+e.value+')';return calculate(true);}
    if(a==='inverse'){e.value='1/('+e.value+')';return calculate(true);}
    return place(a);
  }
  function field(id,label,type='text',value=''){
    return '<label class="npc-field"><span>'+safe(label)+'</span><input data-calc-input id="'+id+'" type="'+type+'" value="'+safe(value)+'" /></label>';
  }
  function selector(id,label,values){
    return '<label class="npc-field"><span>'+safe(label)+'</span><select data-calc-input id="'+id+'">'+values.map(([k,v])=>'<option value="'+safe(k)+'">'+safe(v)+'</option>').join('')+'</select></label>';
  }
  function result(label='Результат'){
    return '<div class="npc-calc-result"><span>'+safe(label)+'</span><strong id="npc-output">—</strong></div>';
  }
  function renderConverter(){
    const kinds=Object.keys(UNITS);
    $('npc-calc-body').innerHTML='<div class="npc-panel">'+selector('npc-kind','Категория',kinds.map(x=>[x,x]))
      +field('npc-value','Значение','text','1')
      +selector('npc-from','Из',Object.keys(UNITS[kinds[0]]).map(x=>[x,x]))
      +selector('npc-to','В',Object.keys(UNITS[kinds[0]]).map(x=>[x,x]))
      +'<div class="npc-calc-tools">'+action('⇄ Поменять','swap-units')+action('Копировать','copy-result')+'</div>'+result()+'</div>';
    $('npc-to').selectedIndex=1;
    $('npc-kind').addEventListener('change',()=>{
      const options=Object.keys(UNITS[$('npc-kind').value]);
      for(const id of ['npc-from','npc-to'])$(id).replaceChildren(...options.map(x=>{const o=node('option','',x);o.value=x;return o;}));
      $('npc-to').selectedIndex=1;updateMode();
    });
  }
  function renderCurrency(){
    $('npc-calc-body').innerHTML='<div class="npc-panel">'+field('npc-currency-amount','Сумма','text','100')
      +selector('npc-currency-from','Из',[['RUB','RUB']])+selector('npc-currency-to','В',[['USD','USD']])
      +'<div class="npc-calc-tools">'+action('⇄ Поменять','swap-currency')+action('Обновить курс','refresh-currency')+action('Копировать','copy-result')+'</div>'
      +result()+'<p class="npc-note" id="npc-currency-info">Загрузка курсов...</p></div>';
    loadRates();
  }
  async function loadRates(refresh=false){
    const info=$('npc-currency-info');if(!info)return;
    info.textContent='Получение курсов…';
    try{
      const response=await fetch('/api/fx'+(refresh?'?refresh=1':''),{cache:'no-store'});
      const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'Нет курсов');
      if(mode!=='currency')return;
      fxData=data;
      const codes=Object.keys(data.rates);
      const f=$('npc-currency-from'),t=$('npc-currency-to');
      const oldF=f.value,oldT=t.value;
      for(const sel of [f,t])sel.replaceChildren(...codes.map(c=>{const o=node('option','',c);o.value=c;return o;}));
      f.value=codes.includes(oldF)?oldF:'RUB';t.value=codes.includes(oldT)?oldT:'USD';
      info.textContent=data.source+' · '+data.date+(data.stale?' · сохранённый курс':'');
      updateMode();
    }catch(e){info.textContent='Курсы недоступны: '+e.message;warning(info.textContent);}
  }
  function renderStats(){
    $('npc-calc-body').innerHTML='<div class="npc-panel"><label class="npc-field"><span>Числа через пробел, ; или новую строку</span>'
      +'<textarea data-calc-input id="npc-stat-input" rows="4" placeholder="10; 15; 20; 25">10; 15; 20; 25</textarea></label>'
      +'<div class="npc-stat-list" id="npc-stat-list"></div></div>';
  }
  function renderFinance(){
    $('npc-calc-body').innerHTML='<div class="npc-panel">'+selector('npc-fin-kind','Расчёт',[
      ['discount','Скидка'],['tax','Наценка / налог'],['tip','Чаевые'],
      ['interest','Сложный процент (за период)'],['loan','Аннуитетный кредит']])
      +field('npc-fin-amount','Сумма','text','10000')
      +field('npc-fin-rate','Процент / ставка, %','text','10')
      +field('npc-fin-term','Периодов / месяцев','number','12')
      +result()+'<div class="npc-calc-result"><span id="npc-fin-detail">Дополнительно</span><strong id="npc-fin-extra">—</strong></div></div>';
    $('npc-fin-term').style.display='none';$('npc-fin-term').parentElement.style.display='none';
    $('npc-fin-kind').addEventListener('change',()=>{const id=$('npc-fin-kind').value;
      $('npc-fin-term').parentElement.style.display=['interest','loan'].includes(id)?'':'none';
      $('npc-fin-term').previousElementSibling.textContent=id==='loan'?'Срок, месяцев':'Количество периодов';
      updateMode();
    });
  }
  function renderDates(){
    const local=new Date(),d=local.getFullYear()+'-'+String(local.getMonth()+1).padStart(2,'0')+'-'+String(local.getDate()).padStart(2,'0');
    $('npc-calc-body').innerHTML='<div class="npc-panel">'
      +field('npc-date-start','Исходная дата (для обоих расчётов)','date',d)+'</div>'
      +'<div class="npc-panel"><h3 class="npc-dates-heading">Разница между датами</h3>'
      +field('npc-date-end','Дата для сравнения','date',d)
      +'<div class="npc-calc-result"><span>Между датами</span><strong id="npc-date-diff">—</strong></div></div>'
      +'<div class="npc-panel"><h3 class="npc-dates-heading">Прибавить или вычесть дни</h3>'
      +'<p class="npc-note">Положительное число прибавляет дни, отрицательное — вычитает. Например: 7 или -7.</p>'
      +field('npc-date-shift','Количество дней (+ или −)','number','0')
      +'<div class="npc-calc-tools">'+action('−1 день','date-minus')+action('+1 день','date-plus')+'</div>'
      +'<p class="npc-date-formula" id="npc-date-formula"></p>'
      +'<div class="npc-calc-result"><span>Новая дата</span><strong id="npc-date-added">—</strong></div></div>';
  }

  const CLOCK_INPUTS=[['years','Лет'],['months','Месяцев'],['weeks','Недель'],
    ['days','Дней'],['hours','Часов'],['minutes','Минут'],['seconds','Секунд']];
  function renderTime(value) {
    const datetime=value||clockValue(new Date());
    $('npc-calc-body').innerHTML='<div class="npc-panel">'
      +'<div class="npc-calc-tools">'
      +action('➕ Интервал','time-add',timeMode==='add'?'npc-equals':'')
      +action('⏳ Прошло/осталось','time-until',timeMode==='until'?'npc-equals':'')
      +'</div>'
      +'<label class="npc-field"><span>'+(timeMode==='add'?'Исходные дата и время':'Дата и время события')+'</span>'
      +'<input data-calc-input type="datetime-local" step="1" id="npc-time-base" value="'+safe(datetime)+'"></label>'
      +'<div class="npc-calc-tools">'+action('Сейчас','time-now')+'</div>'
      +(timeMode==='add'?'<div class="npc-time-fields">'
        +CLOCK_INPUTS.map(([id,label])=>field('npc-time-'+id,label,'number','0')).join('')
        +'</div><p class="npc-note">Отрицательные значения вычитаются. Месяцы и годы считаются по календарю.</p>':'')
      +'<div class="npc-calc-tools">'+action('Вычислить','time-compute','npc-equals')+'</div>'
      +'<div class="npc-calc-result"><span>Результат</span><strong id="npc-time-result">—</strong></div>'
      +'</div>';
  }
  function renderProgrammer(){
    const b=[['2','BIN'],['8','OCT'],['10','DEC'],['16','HEX']];
    $('npc-calc-body').innerHTML='<div class="npc-panel">'+selector('npc-prog-base','Система ввода',b)
      +field('npc-prog-a','Первое число','text','255')+field('npc-prog-b','Второе число / сдвиг','text','3')
      +selector('npc-prog-op','Операция',[
        ['VALUE','Конвертация'],['AND','AND'],['OR','OR'],['XOR','XOR'],['NOT','NOT (64 бита)'],
        ['SHL','Сдвиг влево'],['SHR','Сдвиг вправо']])
      +'<div class="npc-stat-list" id="npc-prog-result"></div><p class="npc-note">Беззнаковые целые числа до 64 бит. Сдвиги 0–63.</p></div>';
    $('npc-prog-base').value='10';
  }
  function definition(title,val){return '<div class="npc-data-pair"><span>'+safe(title)+'</span><b>'+safe(val)+'</b></div>';}
  function updateMode(){
    warning('');
    try{
      if(mode==='basic'||mode==='scientific')return calculate(true);
      if(mode==='converter'){
        const v=convert($('npc-value').value,$('npc-kind').value,$('npc-from').value,$('npc-to').value);
        $('npc-output').textContent=fmt(v);return;
      }
      if(mode==='currency'){
        if(!fxData?.rates)return;
        $('npc-output').textContent=fmt(currency($('npc-currency-amount').value,$('npc-currency-from').value,$('npc-currency-to').value,fxData.rates));
        return;
      }
      if(mode==='statistics'){
        const x=statistics($('npc-stat-input').value);
        const entries=[['Количество',x.count],['Сумма',fmt(x.sum)],['Среднее',fmt(x.mean)],['Медиана',fmt(x.median)],
          ['Минимум',fmt(x.min)],['Максимум',fmt(x.max)],['Размах',fmt(x.range)],
          ['Дисперсия (ген.)',fmt(x.variance)],['Станд. отклонение (ген.)',fmt(x.stdev)],
          ['Дисперсия (выб.)',x.sampleVariance===null?'—':fmt(x.sampleVariance)],
          ['Станд. отклонение (выб.)',x.sampleStdev===null?'—':fmt(x.sampleStdev)],
          ['Мода',x.mode.length?x.mode.map(fmt).join('; '):'—']];
        $('npc-stat-list').innerHTML=entries.map(x=>definition(x[0],x[1])).join('');return;
      }
      if(mode==='finance'){
        const k=$('npc-fin-kind').value,x=finance(k,$('npc-fin-amount').value,$('npc-fin-rate').value,$('npc-fin-term').value);
        $('npc-output').textContent=fmt(x.result);$('npc-output').previousElementSibling.textContent=x.label;
        $('npc-fin-extra').textContent=fmt(x.extra);$('npc-fin-detail').textContent=x.detail;return;
      }
      if(mode==='time'){
        const base=$('npc-time-base').value;
        const x=timeMode==='until'?timeUntil(base):timeShift(base,
          Object.fromEntries(CLOCK_INPUTS.map(([id])=>[id,$('npc-time-'+id).value])));
        $('npc-time-result').textContent=x.text;return;
      }
      if(mode==='dates'){
        const start=$('npc-date-start').value;
        const end=$('npc-date-end').value;
        const shift=$('npc-date-shift').value;
        const difference=$('npc-date-diff'), added=$('npc-date-added'), formula=$('npc-date-formula');
        difference.textContent='—';added.textContent='—';formula.textContent='';
        const x=dateMath(start,end,shift);
        difference.textContent=fmt(x.days)+' дн. ('+fmt(x.days/7)+' нед.)';
        const n=Number(shift), pretty=iso=>iso.split('-').reverse().join('.');
        formula.textContent=pretty(start)+(n<0?' − ':' + ')+Math.abs(n)+' дн. = '+pretty(x.added);
        added.textContent=pretty(x.added);return;
      }
      if(mode==='programmer'){
        const x=programmer($('npc-prog-a').value,$('npc-prog-b').value,$('npc-prog-base').value,$('npc-prog-op').value);
        $('npc-prog-result').innerHTML=Object.entries(x).map(([k,v])=>definition(k,v)).join('');return;
      }
    }catch(e){warning(e.message);}
  }
  const oldPerform=perform;
  perform=function(a){
    if(a==='date-plus'||a==='date-minus'){
      const input=$('npc-date-shift');if(!input)return;
      const n=input.value.trim()===''?0:Number(input.value);
      if(!Number.isSafeInteger(n)||Math.abs(n)>1000000){
        warning('Введите целое количество дней');return;
      }
      input.value=String(n+(a==='date-plus'?1:-1));
      updateMode();return;
    }
    if(a==='time-add'||a==='time-until'){
      if(timeMode===(a==='time-add'?'add':'until'))return;
      const existing=$('npc-time-base')?.value;
      timeMode=a==='time-add'?'add':'until';
      renderTime(existing);
      updateMode();return;
    }
    if(a==='time-now'){
      $('npc-time-base').value=clockValue(new Date());
      updateMode();return;
    }
    if(a==='time-compute'){updateMode();return;}
    if(a==='swap-units'||a==='swap-currency'){
      const f=$(a==='swap-units'?'npc-from':'npc-currency-from'),t=$(a==='swap-units'?'npc-to':'npc-currency-to');
      if(!f||!t)return;[f.value,t.value]=[t.value,f.value];updateMode();return;
    }
    if(a==='refresh-currency'){loadRates(true);return;}
    if(a==='copy-result'){copy($('npc-output')?.textContent);return;}
    return oldPerform(a);
  };
  API.init=init;
})(typeof window!=='undefined'?window:globalThis);
