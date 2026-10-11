'use strict';
const status = document.getElementById('status');
const send = message => chrome.runtime.sendMessage(message).then(r => {
  if (!r.ok) throw new Error(r.error || 'Ошибка');
  return r;
});
async function refresh() {
  const s = await send({ type: 'status' });
  status.textContent = (s.connected ? 'Подключён к ' + s.server : 'Браузер не подключён') + '\n' + s.notice;
}
document.getElementById('connect').onclick = async function () {
  this.disabled = true;
  try {
    const config = JSON.parse(document.getElementById('config').value);
    const u = new URL(config.server);
    if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error('Проверь адрес MiniApp');
    // Request just this MiniApp origin, from the explicit button gesture.
    if (!await chrome.permissions.request({ origins: [u.origin + '/*'] })) throw new Error('Разреши доступ к своему MiniApp');
    await send({ type: 'connect', server: u.origin, code: config.code });
    document.getElementById('config').value = '';
    await refresh();
  } catch (e) { status.textContent = e.message; }
  finally { this.disabled = false; }
};
document.getElementById('sync').onclick = () => send({ type: 'sync' }).then(refresh).catch(e => { status.textContent = e.message; });
document.getElementById('disconnect').onclick = () => send({ type: 'disconnect' }).then(refresh).catch(e => { status.textContent = e.message; });
refresh().catch(e => { status.textContent = e.message; });
