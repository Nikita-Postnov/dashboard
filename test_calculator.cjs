'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('./miniapp_calculator.js');

function close(actual,expected,tolerance=1e-9) {
  assert.ok(Math.abs(actual-expected)<=tolerance, String(actual)+' != '+String(expected));
}

test('precedence, nested parentheses, right associative exponent and unary minus',()=>{
  assert.equal(C.expression('2+3*4'),14);
  assert.equal(C.expression('(2+3)*4'),20);
  assert.equal(C.expression('2^3^2'),512);
  assert.equal(C.expression('-2^2'),-4);
  assert.equal(C.expression('2^-2'),0.25);
  assert.equal(C.expression('2pi'),2*Math.PI);
});
test('decimal comma, percentage, factorial and answer memory',()=>{
  close(C.expression('1,5+2,5'),4);
  close(C.expression('200*15%'),30);
  assert.equal(C.expression('5!'),120);
  assert.equal(C.expression('ans+mem','deg',8,12),20);
});
test('trigonometry and angle modes',()=>{
  close(C.expression('sin(30)+cos(60)'),1);
  close(C.expression('sin(pi/2)','rad'),1);
  close(C.expression('asin(1)'),90);
  close(C.expression('log(100)+ln(e)'),3);
});
test('combinatorics and number theory',()=>{
  assert.equal(C.expression('ncr(10;3)'),120);
  assert.equal(C.expression('npr(5;2)'),20);
  assert.equal(C.expression('gcd(60;24)'),12);
  assert.equal(C.expression('lcm(6;8)'),24);
  assert.equal(C.expression('mod(17;5)'),2);
});
test('errors reject unsafe input and mathematical domain failures',()=>{
  for(const s of ['1/0','(-1)!','sqrt(-1)','alert(1)','2+','1+'.repeat(300)])
    assert.throws(()=>C.expression(s));
  assert.throws(()=>C.expression('171!'));
  assert.throws(()=>C.expression('pow(2)'));
  assert.throws(()=>C.expression('((((((((((((((((((((((((((((((((((((((((2))))))))))))))))))))))))))))))))))))))))'));
});
test('metric, imperial, speed, data and temperature conversions',()=>{
  assert.equal(C.convert(1,'Длина','км','м'),1000);
  close(C.convert(1,'Длина','миля','м'),1609.344);
  close(C.convert(1,'Скорость','м/с','км/ч'),3.6);
  assert.equal(C.convert(1,'Данные','КиБ','Б'),1024);
  close(C.convert(32,'Температура','°F','°C'),0);
  close(C.convert(0,'Температура','°C','K'),273.15);
  assert.throws(()=>C.convert(-274,'Температура','°C','K'));
});
test('statistics uses sorted median and population vs sample deviation',()=>{
  const s=C.statistics('2;4;4;4;5;5;7;9');
  assert.equal(s.count,8);assert.equal(s.sum,40);
  assert.equal(s.mean,5);assert.equal(s.median,4.5);
  assert.equal(s.variance,4);assert.equal(s.stdev,2);
  assert.deepEqual(s.mode,[4]);
  close(s.sampleVariance,32/7);
  assert.throws(()=>C.statistics('1;bad'));
});
test('discount, tax, compound interest and zero rate annuity',()=>{
  assert.equal(C.finance('discount',1000,20,1).result,800);
  assert.equal(C.finance('tax',1000,20,1).extra,200);
  assert.equal(C.finance('interest',1000,10,2).result,1210.0000000000002);
  assert.equal(C.finance('loan',120000,0,12).result,10000);
  close(C.finance('loan',120000,12,12).result,10661.85,0.1);
  assert.throws(()=>C.finance('loan',12000,-5,12));
});
test('date calculations handle leap days without DST shifts',()=>{
  const x=C.dateMath('2024-02-28','2024-03-01',2);
  assert.equal(x.days,2);assert.equal(x.added,'2024-03-01');
  assert.equal(C.dateMath('2025-01-01','2024-12-31',-1).days,-1);
  assert.throws(()=>C.dateMath('2025-02-29','2025-03-01',1));
});
test('unsigned 64 bit programmer supports all bases and bitwise operations',()=>{
  assert.equal(C.programmer('FF','F',16,'AND').HEX,'F');
  assert.equal(C.programmer('1010','101',2,'XOR').DEC,'15');
  assert.equal(C.programmer('7','1',8,'SHL').DEC,'14');
  assert.equal(C.programmer('1','0',10,'NOT').HEX,'FFFFFFFFFFFFFFFE');
  assert.equal(C.programmer('18446744073709551615','0',10,'VALUE').HEX,'FFFFFFFFFFFFFFFF');
  assert.throws(()=>C.programmer('18446744073709551616','1',10,'AND'));
  assert.throws(()=>C.programmer('1','64',10,'SHL'));
});
test('currency conversion uses rubles-per-unit rates',()=>{
  assert.equal(C.currency(1000,'RUB','USD',{RUB:1,USD:100}),10);
  assert.equal(C.currency(1,'EUR','USD',{EUR:120,USD:100}),1.2);
  assert.throws(()=>C.currency(1,'EUR','USD',{EUR:120}));
});
