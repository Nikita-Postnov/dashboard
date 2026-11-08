/* #НП: Редактирование записей через действующий API без prompt и потери черновика. */
(function () {
  'use strict';

  function button(text, action) {
    var element = document.createElement('button');
    element.type = 'button';
    element.textContent = text;
    element.onclick = action;
    element.style.cssText = 'padding:8px 11px;border-radius:9px;border:1px solid var(--border);background:var(--secondary);color:var(--text);cursor:pointer';
    return element;
  }

  function formModal(title, definitions, onSave) {
    var previous = document.getElementById('np-record-edit-overlay');
    if (previous) previous.remove();

    var overlay = document.createElement('div');
    overlay.id = 'np-record-edit-overlay';
    overlay.setAttribute('role', 'presentation');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10050;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box';

    var panel = document.createElement('form');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', title);
    panel.style.cssText = 'background:var(--card,#20232b);color:var(--text,#fff);border:1px solid var(--border,#888);border-radius:14px;box-shadow:0 16px 40px #0008;padding:18px;width:min(100%,420px);max-height:85vh;overflow-y:auto;display:flex;flex-direction:column;gap:12px';

    var heading = document.createElement('strong');
    heading.textContent = title;
    heading.style.cssText = 'font-size:17px';
    panel.appendChild(heading);

    var inputs = {};
    definitions.forEach(function (definition) {
      var label = document.createElement('label');
      label.style.cssText = 'display:flex;flex-direction:column;gap:5px;font-size:13px';
      label.appendChild(document.createTextNode(definition.title));
      var input = document.createElement('input');
      input.name = definition.name;
      input.type = definition.type || 'text';
      input.value = String(definition.value === null || definition.value === undefined ? '' : definition.value);
      input.style.cssText = 'width:100%;box-sizing:border-box;padding:10px;border:1px solid var(--border,#999);border-radius:8px;background:var(--input-bg,#fff);color:var(--text,#111);font:inherit';
      if (definition.maxLength) input.maxLength = definition.maxLength;
      if (definition.type === 'number') {
        if (definition.min !== undefined) input.min = String(definition.min);
        if (definition.max !== undefined) input.max = String(definition.max);
        if (definition.step !== undefined) input.step = String(definition.step);
      }
      input.required = definition.required !== false;
      label.appendChild(input);
      panel.appendChild(label);
      inputs[definition.name] = input;
    });

    var error = document.createElement('div');
    error.setAttribute('role', 'alert');
    error.style.cssText = 'color:#ed2537;font-size:13px;min-height:16px';
    panel.appendChild(error);

    var actions = document.createElement('div');
    actions.style.cssText = 'display:flex;justify-content:flex-end;gap:8px';
    var cancel = button('Отмена', function () { overlay.remove(); });
    var save = button('Сохранить', function () { panel.requestSubmit(); });
    save.className = 'btn-primary';
    actions.append(cancel, save);
    panel.appendChild(actions);

    panel.onsubmit = async function (event) {
      event.preventDefault();
      save.disabled = true;
      cancel.disabled = true;
      error.textContent = '';
      try {
        var values = {};
        Object.keys(inputs).forEach(function (key) { values[key] = inputs[key].value; });
        await onSave(values);
        overlay.remove();
      } catch (failure) {
        error.textContent = (failure && failure.message) || 'Не удалось сохранить';
      } finally {
        save.disabled = false;
        cancel.disabled = false;
      }
    };
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    if (definitions.length) inputs[definitions[0].name].focus();
    return overlay;
  }

  async function send(url, body) {
    var response = await fetch(url, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    var data;
    try { data = await response.json(); }
    catch (_) { throw new Error('Сервер не вернул данные'); }
    if (!response.ok || !data || !data.ok)
      throw new Error((data && (data.error || data.detail)) || ('Ошибка HTTP ' + response.status));
    return data;
  }

  function openTime(id) {
    var state = window._tmState;
    var item = state && Array.isArray(state.items) &&
      state.items.find(function (entry) { return entry.id === id; });
    if (!item) return;
    formModal('Изменить запись секундомера', [
      {name:'label', title:'Название', value:item.label || '', maxLength:120, required:false},
      {name:'sec', title:'Длительность (секунды)', type:'number', value:item.sec || 0,
       min:0, max:31622400, step:1}
    ], async function (values) {
      var seconds = Number(values.sec);
      if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > 31622400)
        throw new Error('Длительность должна быть целым числом секунд');
      await send('/api/time/' + id, {
        label: values.label, sec: seconds,
        expected_label: item.label || '', expected_sec: item.sec || 0
      });
      if (typeof window._tmLoad === 'function') await window._tmLoad();
    });
  }

  function enhanceTime() {
    var box = document.getElementById('tm-box');
    if (!box) return;
    box.querySelectorAll('.tm-item').forEach(function (row) {
      if (row.querySelector('[data-np-edit-time]')) return;
      var removal = row.querySelector('.tm-x');
      var match = removal && /^tmDel\((\d+)\)$/.exec(removal.getAttribute('onclick') || '');
      if (!match) return;
      var id = Number(match[1]);
      if (id <= 0) return;
      var edit = button('✎', function () { openTime(id); });
      edit.setAttribute('data-np-edit-time', String(id));
      edit.title = 'Редактировать запись';
      edit.setAttribute('aria-label', 'Редактировать запись времени');
      edit.className = 'tm-x';
      row.insertBefore(edit, removal);
    });
  }

  async function openPlace(name) {
    var response = await fetch('/api/map/places', {cache:'no-store'});
    if (!response.ok) throw new Error('Не удалось получить сохранённые места');
    var data = await response.json();
    var item = (data.items || []).find(function (place) {
      return String(place.name || '').toLocaleLowerCase() === name.toLocaleLowerCase();
    });
    if (!item) throw new Error('Место уже удалено');
    formModal('Изменить сохранённое место', [
      {name:'name', title:'Название', value:item.name, maxLength:60},
      {name:'lat', title:'Широта', type:'number', value:item.lat, min:-90, max:90, step:'any'},
      {name:'lon', title:'Долгота', type:'number', value:item.lon, min:-180, max:180, step:'any'},
      {name:'label', title:'Описание', value:item.label || '', maxLength:500, required:false}
    ], async function (values) {
      if (!values.name.trim()) throw new Error('Название не должно быть пустым');
      await send('/api/map/places/' + encodeURIComponent(item.name), {
        name:values.name, lat:Number(values.lat), lon:Number(values.lon),
        label:values.label,
        expected: {name:item.name, lat:item.lat, lon:item.lon, label:item.label || ''}
      });
      if (typeof window._placesLoad === 'function') await window._placesLoad();
    });
  }

  async function openUser(id) {
    var response = await fetch('/api/users', {cache:'no-store'});
    if (!response.ok) throw Error('Не удалось загрузить пользователей');
    var data = await response.json();
    if (!data || !Array.isArray(data.items)) throw Error('Неверный ответ сервера');
    var item = data.items.find(function (row) { return row.id === id; });
    if (!item) throw Error('Пользователь не найден');
    formModal('Изменить имя пользователя', [
      {name:'name', title:'Имя', value:item.name || '', maxLength:120}
    ], async function (values) {
      if (!values.name.trim()) throw Error('Имя не должно быть пустым');
      await send('/api/users/' + id, {
        name:values.name, expected_name:item.name || ''
      });
      if (typeof window.loadUsers === 'function') await window.loadUsers();
    });
  }

  function enhancePlaces() {
    var box = document.getElementById('map-saved');
    if (!box || box.children.length < 2) return;
    var content = box.children[1];
    Array.from(content.children).forEach(function (row) {
      if (!row || row.children.length !== 2 || !row.firstElementChild || !row.lastElementChild) return;
      var actions = row.lastElementChild;
      if (actions.querySelector('[data-np-edit-place]')) return;
      var name = row.firstElementChild.textContent;
      var remove = Array.from(actions.children).find(function (element) { return element.textContent === 'Удалить'; });
      if (!remove) return;
      var edit = button('Изменить', async function () {
        try { await openPlace(name); }
        catch (failure) { if (typeof window.toast === 'function') window.toast(failure.message); }
      });
      edit.setAttribute('data-np-edit-place', name);
      actions.insertBefore(edit, remove);
    });
  }

  function attachmentEditor(base,id,attachment,record,refresh) {
    if(document.getElementById('np-attachment-replace'))return;
    var wrap=document.createElement('div');
    wrap.id='np-attachment-replace';
    wrap.style.cssText='position:fixed;inset:0;z-index:10050;background:#000a;display:flex;align-items:center;justify-content:center;padding:16px';
    var panel=document.createElement('div');
    panel.setAttribute('role','dialog');
    panel.setAttribute('aria-label','Заменить вложение');
    panel.style.cssText='background:var(--card,#252525);color:var(--text,#fff);padding:18px;border-radius:12px;max-width:440px;width:100%;display:flex;flex-direction:column;gap:12px';
    var title=document.createElement('strong');
    title.textContent='Заменить вложение «'+(attachment.name||'файл')+'»';
    var file=document.createElement('input');
    file.type='file';
    file.setAttribute('aria-label','Новый файл');
    var message=document.createElement('div');
    message.setAttribute('role','alert');
    var actions=document.createElement('div');
    actions.style.cssText='display:flex;gap:8px;justify-content:flex-end';
    var cancel=button('Отмена',function(){if(!busy)wrap.remove();});
    var save=button('Заменить',async function(){
      if(busy)return;
      var chosen=file.files&&file.files[0];
      if(!chosen||!chosen.size||chosen.size>20*1024*1024){
        message.textContent='Выбери непустой файл до 20 МБ';return;
      }
      var payload=new FormData();
      payload.append('file',chosen);
      busy=true;save.disabled=cancel.disabled=file.disabled=true;
      message.textContent='Сохраняю новый файл…';
      try{
        var response=await fetch(base+'/'+id+'/attach/'+encodeURIComponent(attachment.id)+'/replace',{
          method:'POST',
          headers:{
            'X-NPCore-Attachment-Expected-Name':attachment.name,
            'X-NPCore-Attachment-Expected-Size':String(attachment.size)
          },
          body:payload
        });
        var data=await response.json();
        if(!response.ok||!data.ok||!data.attachment)
          throw Error(data.error||data.detail||'Не удалось заменить файл');
        record.attachments=record.attachments.map(function(a){
          return a.id===attachment.id?data.attachment:a;
        });
        wrap.remove();
        refresh();
      }catch(error){
        message.textContent=error.message+' Если соединение прервалось, обнови запись перед повторной заменой.';
      }finally{
        busy=false;save.disabled=cancel.disabled=file.disabled=false;
      }
    });
    var busy=false;
    actions.append(cancel,save);
    panel.append(title,file,message,actions);
    wrap.append(panel);
    document.body.append(wrap);
  }

  function enhanceAttachments(host,base,id,record,refresh){
    if(!host||!record||!Array.isArray(record.attachments)||!id)return;
    var rows=host.querySelectorAll('.attach-row');
    rows.forEach(function(row,index){
      var item=record.attachments[index];
      var remove=row.querySelector('.attach-del');
      if(!item||!remove||row.querySelector('[data-np-replace-attachment]'))return;
      var edit=button('Заменить',function(){
        attachmentEditor(base,id,item,record,refresh);
      });
      edit.className='attach-replace';
      edit.setAttribute('data-np-replace-attachment',String(item.id));
      edit.setAttribute('aria-label','Заменить вложение '+String(item.name||''));
      row.insertBefore(edit,remove);
    });
  }

  if(typeof window.renderAttachList==='function'&&typeof window._qcAttachTarget==='function'){
    var originalAttachList=window.renderAttachList;
    window.renderAttachList=function(){
      var result=originalAttachList.apply(this,arguments);
      var target=window._qcAttachTarget();
      enhanceAttachments(document.getElementById('qc-attach-list'),
        target.base,target.id,target.rec,function(){window.renderAttachList();});
      return result;
    };
  }

  if(typeof window.remRenderAttach==='function'&&typeof window._remCur==='function'){
    var originalReminderList=window.remRenderAttach;
    window.remRenderAttach=function(){
      var result=originalReminderList.apply(this,arguments);
      var reminder=window._remCur();
      enhanceAttachments(document.getElementById('rem-attach-list'),
        '/api/reminders',reminder&&reminder.id,reminder,
        function(){window.remRenderAttach();});
      return result;
    };
  }

  if (typeof window._tmPaint === 'function') {
    var paint = window._tmPaint;
    window._tmPaint = function () {
      var result = paint.apply(this, arguments);
      enhanceTime();
      return result;
    };
  }

  if (typeof window._placesLoad === 'function') {
    var load = window._placesLoad;
    window._placesLoad = async function () {
      var result = await load.apply(this, arguments);
      enhancePlaces();
      return result;
    };
  }

  window.NPRecordEdits = { enhanceTime: enhanceTime, enhancePlaces: enhancePlaces, openTime: openTime, openPlace: openPlace, openUser: openUser };
  enhanceTime();
  enhancePlaces();
})();
