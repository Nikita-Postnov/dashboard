// Постнов Никита
// Производственный календарь РФ для пятидневной рабочей недели.
(function (root) {
  'use strict';

  const years = {
    2026: {
      off: ['01-09','03-09','05-11','12-31'],
      short: ['04-30','05-08','06-11','11-03']
    },
    2027: {
      off: ['02-22','05-03','05-10','06-14','11-05','12-31'],
      work: ['02-20'],
      short: ['02-20','04-30','06-11','11-03']
    }
  };

  const holidays = {
    '01-01':'Новый год',
    '01-02':'Новогодние каникулы',
    '01-03':'Новогодние каникулы',
    '01-04':'Новогодние каникулы',
    '01-05':'Новогодние каникулы',
    '01-06':'Новогодние каникулы',
    '01-07':'Рождество Христово',
    '01-08':'Новогодние каникулы',
    '02-23':'День защитника Отечества',
    '03-08':'Международный женский день',
    '05-01':'Праздник Весны и Труда',
    '05-09':'День Победы',
    '06-12':'День России',
    '11-04':'День народного единства'
  };

  function availableYears() {
    return Object.keys(years).map(Number).sort();
  }

  function dayInfo(year, month, day) {
    if (!years[year]) return null;
    const key = String(month).padStart(2,'0') + '-' +
                String(day).padStart(2,'0');
    const data = years[year];
    const weekday = new Date(year, month - 1, day).getDay();
    const holiday = holidays[key];
    const work = (data.work || []).includes(key);
    const off = !work && (Boolean(holiday) ||
                data.off.includes(key) ||
                weekday === 0 || weekday === 6);
    const short = !off && data.short.includes(key);

    return {
      type: holiday ? 'holiday' :
            off ? 'off' : short ? 'short' : 'work',
      working: !off,
      hours: off ? 0 : short ? 7 : 8,
      title: holiday || (off ? 'Выходной день' :
             short ? 'Сокращённый рабочий день' : 'Рабочий день')
    };
  }

  function monthInfo(year, month) {
    if (!years[year] || month < 1 || month > 12) return null;
    const count = new Date(year, month, 0).getDate();
    const result = {working:0, off:0, hours:0, short:0};
    for (let day=1; day<=count; day++) {
      const info=dayInfo(year,month,day);
      if (info.working) result.working++;
      else result.off++;
      if (info.hours===7) result.short++;
      result.hours+=info.hours;
    }
    return result;
  }

  root.NPProductionCalendar = {availableYears, dayInfo, monthInfo};
})(typeof window !== 'undefined' ? window : globalThis);
