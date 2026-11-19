/* GPT live transport: one request ID, one chat ID, and explicit cancellation.
   Loaded after the original MiniApp handlers; preserves existing chat UI.
   A network reconnect replays one server session and never invokes /api/gpt.
*/
(function () {
  'use strict';
  if (!window.gptSend || !window._gptChats) return;
  var active = null;
  var interrupted = null;

  function el(id) { return document.getElementById(id); }
  function chat(id) { return typeof _gptFindChat === 'function' ? _gptFindChat(id) : null; }
  function uuid() {
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, function (v) { return v.toString(16).padStart(2, '0'); }).join('');
  }
  function progress(stage) {
    if (typeof _npGptProgressSignal === 'function') _npGptProgressSignal(stage);
  }
  function startProgress() {
    if (typeof _npGptProgressStart === 'function') _npGptProgressStart();
    var button = el('gpt-send');
    if (button) button.disabled = true;
    var cancel = el('np-gpt-cancel');
    if (cancel) cancel.hidden = false;
    var retry = el('np-gpt-resume');
    if (retry) retry.hidden = true;
  }
  function stopProgress() {
    if (typeof _npGptProgressStop === 'function') _npGptProgressStop();
    var button = el('gpt-send');
    if (button) button.disabled = false;
    var cancel = el('np-gpt-cancel');
    if (cancel) cancel.hidden = true;
  }
  function controls() {
    var container = el('np-gpt-progress');
    if (!container || el('np-gpt-cancel')) return;
    var cancel = document.createElement('button');
    cancel.id = 'np-gpt-cancel';
    cancel.type = 'button';
    cancel.textContent = '■ Остановить';
    cancel.hidden = true;
    cancel.style.cssText = 'margin-top:8px;padding:7px 11px;min-height:36px;border:1px solid var(--sep,#444);border-radius:9px;background:var(--card);color:var(--text);cursor:pointer;';
    cancel.addEventListener('click', function () { window.gptStop(); });
    container.appendChild(cancel);
    var retry = document.createElement('button');
    retry.id = 'np-gpt-resume';
    retry.type = 'button';
    retry.textContent = '↻ Восстановить ответ';
    retry.hidden = true;
    retry.style.cssText = 'margin:8px 0;padding:8px 11px;min-height:40px;border:1px solid var(--sep,#444);border-radius:9px;background:var(--card);color:var(--text);cursor:pointer;';
    retry.onclick = function () { if (interrupted) run(interrupted); };
    var parent = container.parentNode;
    if (parent) parent.insertBefore(retry, container.nextSibling);
  }
  function renderIfCurrent(session, final) {
    if (window._gptActiveId !== session.chatId) return;
    if (final) _gptRender();
    else if (session.acc) _gptPaintStream(session.index, session.acc);
  }
  function setText(session, content, final, meta) {
    var target = chat(session.chatId);
    if (!target || !Array.isArray(target.msgs) || session.index >= target.msgs.length) return;
    target.msgs[session.index] = {
      role: 'assistant', content: content || '…',
      ts: final ? Date.now() : undefined,
      meta: final ? meta || {} : undefined
    };
    renderIfCurrent(session, final);
    if (final) _gptSaveChats();
  }
  function finish(session, content, meta) {
    setText(session, content, true, meta);
    if (active === session) active = null;
    stopProgress();
  }
  function makeSession(isRegen) {
    if (active) return null;
    var history = window._gptHistory;
    if (!Array.isArray(history) || !history.length && isRegen) return null;
    var input = el('gpt-input');
    var question = input ? input.value.trim() : '';
    if (!isRegen && !question) return null;
    if (isRegen) {
      var last = history[history.length - 1];
      if (!last || last.role !== 'assistant' || last.content === '…') return null;
      history.pop();
    } else {
      history.push({role:'user', content:question, ts:Date.now()});
      if (input) { input.value = ''; input.style.height = 'auto'; }
    }
    var payload = history.filter(function (m) {
      return (m.role === 'user' || m.role === 'assistant') &&
        m.content !== '…' && !/^[❌⚠⏹]/.test(String(m.content || ''));
    }).map(function (m) { return {role:m.role, content:m.content}; });
    if (!payload.length || payload[payload.length - 1].role !== 'user') return null;
    history.push({role:'assistant', content:'…'});
    window._gptAtBottom = true;
    _gptSave();
    var id = window._gptActiveId;
    _gptRender();
    return {id:uuid(), chatId:id, index:history.length - 1, payload:payload,
            model:window._gptModel || '', acc:'', lastSeq:0, started:false, done:false,
            cancelled:false, controller:null, modelUsed:'', elapsed:0, error:''};
  }
  function parseEvent(session, item) {
    if (!item || typeof item !== 'object') return;
    var seq = Number(item.seq);
    if (!Number.isInteger(seq) || seq <= session.lastSeq) return;
    session.lastSeq = seq;
    if (item.status) progress('ИИ обрабатывает запрос…');
    if (typeof item.delta === 'string') {
      session.acc += item.delta;
      progress('Получение ответа…');
      setText(session, session.acc, false);
    }
    if (typeof item.replace === 'string') {
      session.acc = item.replace;
      setText(session, session.acc, false);
    }
    if (item.error) session.error = String(item.error);
    if (item.model) session.modelUsed = String(item.model);
    if (item.elapsed !== undefined) session.elapsed = Number(item.elapsed) || 0;
    if (item.cancelled) session.cancelled = true;
    if (item.done) session.done = true;
  }
  function decodeBlock(session, block) {
    var lines = block.split('\n'), data = [];
    lines.forEach(function (line) {
      if (line.indexOf('data:') === 0) data.push(line.slice(5).trimStart());
    });
    if (!data.length) return;
    try { parseEvent(session, JSON.parse(data.join('\n'))); }
    catch (_) {}
  }
  async function request(session) {
    var controller = new AbortController();
    session.controller = controller;
    var watchdog = null;
    function touch() {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(function () { controller.abort(); }, 16000);
    }
    touch();
    try {
      var resumeOnly = session.started === true;
      session.started = true;
      var response = await fetch('/api/gpt/live', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        signal:controller.signal,
        body:JSON.stringify({request_id:session.id, messages:session.payload,
                             model:session.model, after:session.lastSeq,
                             resume_only:resumeOnly})
      });
      if (!response.ok || !response.body) {
        var details = await response.json().catch(function () { return {}; });
        var failure = Error(details.error || 'Не удалось подключиться к ИИ (HTTP ' + response.status + ')');
        failure.fatal = response.status >= 400 && response.status < 500;
        throw failure;
      }
      var reader = response.body.getReader();
      var decoder = new TextDecoder();
      var buffer = '';
      while (!session.done) {
        var chunk = await reader.read();
        if (chunk.done) break;
        touch();
        buffer += decoder.decode(chunk.value, {stream:true}).replace(/\r\n/g, '\n');
        var blocks = buffer.split('\n\n');
        buffer = blocks.pop();
        blocks.forEach(function (part) { decodeBlock(session, part); });
      }
      if (session.done) {
        try { await reader.cancel(); } catch (_) {}
      } else {
        buffer += decoder.decode();
        if (buffer.trim()) decodeBlock(session, buffer);
        if (!session.done) throw Error('Поток завершился до получения результата');
      }
    } finally {
      if (watchdog) clearTimeout(watchdog);
      if (session.controller === controller) session.controller = null;
    }
  }
  function errorText(session, description) {
    return (session.acc || '') + (session.acc ? '\n\n' : '') + '⚠️ ' + description;
  }
  async function run(session) {
    if (active) return;
    controls();
    active = session;
    interrupted = null;
    startProgress();
    var attempts = 0;
    try {
      while (!session.done && !session.cancelled) {
        try {
          await request(session);
        } catch (err) {
          if (session.cancelled) break;
          if (err.fatal) throw err;
          if (++attempts >= 3) throw err;
          progress('Восстановление соединения без нового запроса…');
          await new Promise(function (resolve) { setTimeout(resolve, attempts * 700); });
        }
      }
      if (session.cancelled) {
        finish(session, session.acc || '⏹ Генерация остановлена');
      } else if (session.error) {
        finish(session, errorText(session, session.error));
      } else if (session.done) {
        finish(session, session.acc || '❌ Пустой ответ', {
          model:session.modelUsed, elapsed:session.elapsed
        });
      }
    } catch (err) {
      if (session.cancelled) {
        finish(session, session.acc || '⏹ Генерация остановлена');
      } else if (err.fatal) {
        interrupted = null;
        finish(session, errorText(session, err.message || 'Ошибка запроса к ИИ.'));
      } else {
        interrupted = session;
        finish(session, errorText(session, 'Соединение прервано. Ответ можно восстановить.'));
        var retry = el('np-gpt-resume');
        if (retry) retry.hidden = false;
      }
    }
  }
  window.gptSend = function () {
    var session = makeSession(false);
    if (session) run(session);
  };
  window.gptRegen = function () {
    var session = makeSession(true);
    if (session) run(session);
  };
  window.gptStop = function () {
    var session = active;
    if (!session || session.cancelled) return;
    session.cancelled = true;
    if (session.controller) session.controller.abort();
    fetch('/api/gpt/live/cancel', {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body:JSON.stringify({request_id:session.id})
    }).catch(function () {});
    progress('Остановка генерации…');
  };
  // Browser source can be exercised without network by the Node regression harness.
  window.NPGptLive = {
    get active() { return active && active.id; },
    get interrupted() { return interrupted && interrupted.id; },
    parseEvent:parseEvent,
    decodeBlock:decodeBlock,
    controls:controls
  };
  controls();
})();