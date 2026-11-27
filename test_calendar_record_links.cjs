const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const html = fs.readFileSync('miniapp.html','utf8');
const start = html.indexOf('window.revealLinkedCalendarEvent = async function');
const end = html.indexOf('\nfunction showDayEvents(',start);
assert.ok(start >= 0 && end > start);
const script = html.slice(start,end);
function fixture(events,changeTab=false) {
  const calls=[];
  const context={window:{},calYear:2026,calMonth:11,currentTab:'calendar',calData:null,
    toast:m=>calls.push(['toast',m]),
    document:{querySelector:s=>({click:()=>calls.push(['select',s])}),
      getElementById:id=>({scrollIntoView:()=>calls.push(['scroll',id])})}};
  context.loadCalendar=async()=>{context.calData={year:context.calYear,month:context.calMonth,days:{'15':events}};if(changeTab)context.currentTab='notes';};
  vm.runInNewContext(script,context);
  return {context,calls,open:context.window.revealLinkedCalendarEvent};
}
test('linked calendar event navigates to correct month and day',async()=>{
  const f=fixture([{type:'event',id:7}]);
  await f.open(7,'2027-01-15T18:00');
  assert.equal(f.context.calYear,2027);
  assert.equal(f.context.calMonth,1);
  assert.deepEqual(f.calls,[['select','#cal-grid .cal-cell[data-cal-day="15"]'],['scroll','cal-event-7']]);
});
test('deleted or moved event does not open unrelated record',async()=>{
  const f=fixture([{type:'reminder',id:7}]);
  await f.open(7,'2027-01-15T18:00');
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][0],'toast');
});
test('late response cannot navigate after leaving calendar',async()=>{
  const f=fixture([{type:'event',id:7}],true);
  await f.open(7,'2027-01-15T18:00');
  assert.deepEqual(f.calls,[]);
});
