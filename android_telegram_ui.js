/* Android account-scoped Telegram UI. No message content is persisted in browser storage. */
(() => {
  'use strict';
  if (!Number.isSafeInteger(window.NPCoreAndroidUid) || window.NPCoreAndroidUid <= 0) return;
  const userChats=window.NPCoreUserTelegram===true;
  const userNotify=userChats&&/\bNPCoreAndroidUserTelegram\/1\b/.test(navigator.userAgent||'');
  const chatEndpoint=userChats?'/api/android/user-telegram/command':'/api/android/telegram/command';
  let linkTimer=null,linkExpiryTimer=null,linkPending=false,linkVisibility=null;
  const MAX_FILE=8*1024*1024,MAX_PREVIEW=2*1024*1024,MEDIA_BUDGET=32*1024*1024;
  const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;};
  const action=(text,fn)=>{const b=el('button',text,'nt-action');b.type='button';b.addEventListener('click',fn);return b;};
  const style=el('style');
  style.textContent="\n.nt-dialog{--nt-blue:#3390ec;--nt-surface:#fff;--nt-bg:#dfe8e9;--nt-in:#fff;--nt-out:#e2ffc7;--nt-ink:#17212b;--nt-muted:#70808c;--nt-border:#00000013;position:fixed;inset:0;width:100%;height:100%;height:100dvh;max-width:none;max-height:none;box-sizing:border-box;margin:0;padding:0;border:0;background:var(--nt-surface);color:var(--nt-ink);font:400 15px/1.35 system-ui,-apple-system,Roboto,Arial,sans-serif;overflow:hidden}\n.nt-dialog.nt-dark{--nt-blue:#64b5f6;--nt-surface:#17212b;--nt-bg:#0e1621;--nt-in:#182533;--nt-out:#2b5278;--nt-ink:#edf5fa;--nt-muted:#9aafbf;--nt-border:#ffffff16}\n.nt-dialog[open]{display:flex;flex-direction:column;gap:0}.nt-dialog [hidden]{display:none!important}.nt-dialog::backdrop{background:#000}.nt-dialog button,.nt-dialog textarea,.nt-dialog input{font-family:inherit;box-sizing:border-box}\n.nt-top{display:flex;align-items:center;gap:8px;min-height:58px;flex:none;padding:4px 8px;border-bottom:1px solid var(--nt-border);background:var(--nt-surface);z-index:2}\n.nt-title{font-size:16px;font-weight:650;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nt-heading{flex:1;min-width:0}.nt-subtitle{font-size:12px;color:var(--nt-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}\n.nt-avatar{display:grid;place-items:center;flex:none;width:42px;height:42px;border-radius:50%;background:#437db7;color:white;font-size:16px;font-weight:600;overflow:hidden;white-space:nowrap}.nt-avatar[data-color=\"1\"]{background:#8c6ec7}.nt-avatar[data-color=\"2\"]{background:#3a9c92}.nt-avatar[data-color=\"3\"]{background:#be765e}.nt-avatar[data-color=\"4\"]{background:#5b91c5}.nt-avatar[data-color=\"5\"]{background:#be6593}\n.nt-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.nt-action{min-height:40px;padding:8px 12px;border:0;border-radius:9px;background:var(--nt-in);color:var(--nt-blue);font:inherit;cursor:pointer}.nt-action:disabled{opacity:.5}.nt-icon{display:inline-grid;place-items:center;flex:none;width:44px;height:44px;min-height:44px;padding:0;background:transparent;color:var(--nt-blue);border:0;border-radius:50%;cursor:pointer}.nt-icon svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}.nt-icon:focus-visible,.nt-message:focus-visible,.nt-action:focus-visible{outline:2px solid var(--nt-blue);outline-offset:1px}\n.nt-list{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain}.nt-dialog[data-mode=\"chat\"] .nt-list{background:var(--nt-bg);padding:4px 9px 10px}.nt-chat{display:flex;flex-direction:column;gap:4px}.nt-item{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-bottom:1px solid var(--nt-border);overflow-wrap:anywhere}.nt-item button{align-self:flex-start}\n.nt-chat-row{display:flex;align-items:center;gap:11px;width:100%;min-height:72px;padding:9px 12px;border:0;border-bottom:1px solid var(--nt-border);background:transparent;text-align:left;color:var(--nt-ink);cursor:pointer}.nt-chat-row .nt-avatar{width:50px;height:50px;font-size:19px}.nt-chat-main{flex:1;min-width:0}.nt-chat-name,.nt-chat-preview{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nt-chat-name{font-weight:650;font-size:15px}.nt-chat-preview{font-size:13px;color:var(--nt-muted);margin-top:4px}.nt-chat-side{display:flex;flex-direction:column;align-items:flex-end;gap:7px;flex:none}.nt-chat-time{font-size:11px;color:var(--nt-muted)}.nt-unread{padding:2px 6px;border-radius:12px;background:var(--nt-blue);color:#fff;font-size:12px;min-width:21px;text-align:center}\n.nt-message{padding:6px 9px 4px;box-sizing:border-box;min-width:62px;max-width:85%;border-radius:13px 13px 13px 4px;align-self:flex-start;background:var(--nt-in);color:var(--nt-ink);overflow-wrap:anywhere;box-shadow:0 1px 1px #0000000c;touch-action:pan-y;position:relative;cursor:default}.nt-message.out{align-self:flex-end;background:var(--nt-out);border-radius:13px 13px 4px 13px;color:var(--nt-ink)}\n.nt-text{white-space:pre-wrap;overflow-wrap:anywhere;user-select:text;line-height:1.36;font-size:15px}.nt-sender{font-size:12px;font-weight:650;color:var(--nt-blue);margin-bottom:2px}.nt-meta{font-size:11px;color:var(--nt-muted);overflow-wrap:anywhere}.nt-message .nt-time{display:flex;justify-content:flex-end;align-items:center;gap:4px;font-size:10px;line-height:1.2;color:var(--nt-muted);margin-top:3px;white-space:nowrap}.nt-check{color:var(--nt-blue);font-size:12px;font-weight:650}.nt-date{align-self:center;background:#657887;color:#fff;padding:3px 11px;border-radius:14px;font-size:11px;font-weight:550;margin:7px 0 3px}.nt-quote{display:block;width:100%;min-width:0;max-width:100%;background:#688eb619;border:0;border-left:3px solid var(--nt-blue);border-radius:5px;padding:5px 7px;text-align:left;font:inherit;color:inherit;margin:2px 0 5px;cursor:pointer}.nt-quote b,.nt-quote span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:12px}.nt-quote b{color:var(--nt-blue);font-weight:650}.nt-quote span{opacity:.85}\n.nt-highlight{outline:2px solid var(--nt-blue);outline-offset:2px}.nt-input{box-sizing:border-box;width:100%;min-height:40px;padding:8px 10px;color:inherit;background:var(--nt-in);border:1px solid var(--nt-border);border-radius:9px;font:inherit}.nt-status{font-size:12px;padding:5px 12px;background:var(--nt-surface);color:var(--nt-muted);overflow-wrap:anywhere;flex:none}.nt-status:empty{display:none}.nt-entry{display:block;width:calc(100% - 16px);margin:8px}.nt-search{display:flex;gap:5px;align-items:center;background:var(--nt-surface);padding:5px 8px;border-bottom:1px solid var(--nt-border);flex:none}.nt-search input{flex:1;min-width:0}.nt-composer{display:flex;flex-direction:column;gap:0;background:var(--nt-surface);flex:none;padding:3px 5px max(3px,env(safe-area-inset-bottom))}.nt-composer:empty{display:none}.nt-compose-row{display:flex;align-items:flex-end;gap:4px;min-height:48px}.nt-compose-row textarea{flex:1;min-width:0;height:44px;min-height:44px;max-height:120px;padding:11px 6px;border:0;outline:none;border-radius:0;background:transparent;color:var(--nt-ink);resize:none;overflow:auto;font-size:16px;line-height:22px}.nt-compose-row textarea::placeholder{color:var(--nt-muted)}.nt-send{background:#3390ec;color:#fff;width:42px;height:42px;min-height:42px;margin:2px 1px 2px 0}.nt-compose-context{display:flex;align-items:center;gap:6px;padding:3px 7px;border-bottom:1px solid var(--nt-border)}.nt-compose-context .nt-quote{flex:1;min-width:0;margin:0}.nt-file-chip{display:flex;align-items:center;gap:5px;padding:3px 8px;font-size:12px;border-bottom:1px solid var(--nt-border)}.nt-file-chip span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nt-file{display:none}.nt-down{position:absolute;right:13px;bottom:64px;z-index:4;background:var(--nt-surface);box-shadow:0 2px 10px #0003;border:1px solid var(--nt-border)}.nt-history-more{display:block;margin:4px auto;background:var(--nt-in);font-size:12px;min-height:32px;padding:5px 12px}\n.nt-overlay{position:absolute;inset:0;background:#0006;z-index:8;display:flex;align-items:flex-end;justify-content:center}.nt-menu{width:min(100%,480px);max-height:80%;overflow:auto;background:var(--nt-surface);border-radius:16px 16px 0 0;padding:8px 8px max(10px,env(safe-area-inset-bottom));box-sizing:border-box}.nt-menu-head{font-size:12px;color:var(--nt-muted);padding:8px 12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.nt-menu button{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;text-align:left;border:0;border-radius:8px;background:transparent;color:var(--nt-ink);font:inherit;padding:8px 13px;cursor:pointer}.nt-menu button.nt-danger{color:#e15b61}.nt-menu button:active{background:var(--nt-border)}\n.nt-attachment{display:flex;flex-direction:column;gap:5px;margin:3px 0}.nt-attachment img,.nt-attachment video{display:block;max-width:100%;max-height:340px;object-fit:contain;border-radius:8px}.nt-attachment audio{width:100%;max-width:260px}.nt-attachment img{min-height:32px;cursor:zoom-in}.nt-attachment .nt-action{align-self:flex-start;min-height:36px;font-size:12px;padding:5px 8px;background:#688eb619}.nt-attachment .nt-meta{font-size:11px}.nt-viewer{position:absolute;inset:0;z-index:10;background:#090909;color:#fff;display:flex;flex-direction:column;justify-content:center;align-items:center;padding:12px;gap:12px}.nt-viewer img{max-width:100%;max-height:85%;object-fit:contain;min-height:0}.nt-viewer .nt-action{align-self:flex-end;color:#fff;background:#333}.nt-message.nt-album-part{margin-top:-2px;border-radius:4px 4px 12px 12px}.nt-album-label{font-size:11px;opacity:.8;margin-bottom:3px}.nt-thumb{max-width:100%;max-height:180px;object-fit:contain}\n@media(min-width:650px){.nt-dialog .nt-list{padding-left:max(12px,calc((100% - 760px)/2));padding-right:max(12px,calc((100% - 760px)/2))}.nt-message{max-width:75%}}";
  style.textContent+="\n#npcore-telegram-dialog.nt-dialog{\n  --nt-surface:#17212b;--nt-bg:#0e1621;--nt-in:#202d3a;--nt-out:#2b5278;--nt-ink:#edf5fa;--nt-muted:#8fa4b5;--nt-blue:#64b5f6;\n  position:fixed!important;inset:0!important;width:100%!important;height:100%!important;height:100dvh!important;max-width:none!important;max-height:none!important;\n  margin:0!important;padding:0!important;border:0!important;border-radius:0!important;\n  box-shadow:none!important;box-sizing:border-box!important;background:var(--nt-surface)!important;color:var(--nt-ink)!important;\n  font:400 15px/1.35 Roboto,Arial,\"Helvetica Neue\",sans-serif!important;color-scheme:dark;-webkit-text-size-adjust:100%;text-size-adjust:100%;\n}\n#npcore-telegram-dialog.nt-dialog[open]{display:flex!important;flex-direction:column!important;gap:0!important}\n#npcore-telegram-dialog.nt-dialog [hidden]{display:none!important}\n#npcore-telegram-dialog.nt-dialog *,#npcore-telegram-dialog.nt-dialog *::before,#npcore-telegram-dialog.nt-dialog *::after{\n  font-family:Roboto,Arial,\"Helvetica Neue\",sans-serif!important;box-sizing:border-box;\n}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog button{\n  --np-control-background:transparent;--np-control-foreground:var(--nt-ink);--np-control-padding:0;\n  background:transparent!important;color:var(--nt-ink)!important;border:0!important;border-radius:0!important;\n  padding:0!important;margin:0!important;min-width:0!important;max-width:100%;\n  font-family:Roboto,Arial,\"Helvetica Neue\",sans-serif!important;font-size:14px!important;font-weight:400!important;line-height:1.35!important;box-shadow:none!important;\n}\n#npcore-telegram-dialog.nt-dialog .nt-top{\n  flex:0 0 auto;min-height:54px;height:auto;gap:4px;padding:max(3px,env(safe-area-inset-top)) 6px 3px;border-bottom:1px solid #ffffff0b;\n}\n#npcore-telegram-dialog.nt-dialog[data-mode=\"list\"] .nt-subtitle{display:block;white-space:normal;overflow-wrap:anywhere;overflow:visible;text-overflow:clip}\n#npcore-telegram-dialog.nt-dialog .nt-heading{min-width:0;padding:0 3px}\n#npcore-telegram-dialog.nt-dialog .nt-title{font-size:17px;font-weight:600;line-height:1.25}\n#npcore-telegram-dialog.nt-dialog .nt-subtitle{font-size:12px;line-height:1.25;margin-top:1px}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-icon{\n  flex:0 0 42px!important;width:42px!important;height:42px!important;min-height:42px!important;min-width:42px!important;\n  padding:0!important;border-radius:50%!important;display:inline-grid;place-items:center;color:var(--nt-muted)!important;\n}\n#npcore-telegram-dialog.nt-dialog .nt-icon svg{width:21px;height:21px;stroke-width:1.8}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-icon:active{background:#ffffff12!important}\n#npcore-telegram-dialog.nt-dialog .nt-avatar{width:38px;height:38px;font-size:16px;flex:none;position:relative}\n#npcore-telegram-dialog.nt-dialog .nt-avatar img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:50%;display:block}\n#npcore-telegram-dialog.nt-dialog .nt-avatar[data-saved=\"1\"]{background:#358cce;color:white}\n#npcore-telegram-dialog.nt-dialog .nt-avatar svg{width:54%;height:54%;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}\n#npcore-telegram-dialog.nt-dialog[data-mode=\"list\"] .nt-list{padding:0!important}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-chat-row{\n  width:100%!important;min-height:64px!important;display:flex;align-items:center;gap:10px;padding:7px 12px!important;\n  background:transparent!important;text-align:left;border-bottom:1px solid #ffffff0b!important;border-radius:0!important;flex-wrap:nowrap!important;\n}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-chat-row:active{background:#ffffff0b!important}\n#npcore-telegram-dialog.nt-dialog .nt-chat-row .nt-avatar{width:46px;height:46px;font-size:18px}\n#npcore-telegram-dialog.nt-dialog .nt-chat-main{flex:1;min-width:0}\n#npcore-telegram-dialog.nt-dialog .nt-chat-name{font-size:15px;font-weight:600;line-height:1.3}\n#npcore-telegram-dialog.nt-dialog .nt-chat-preview{font-size:13px;font-weight:400;margin-top:2px;line-height:1.3}\n#npcore-telegram-dialog.nt-dialog .nt-chat-side{gap:4px;align-self:stretch;justify-content:center}\n#npcore-telegram-dialog.nt-dialog .nt-chat-time{font-size:11px;font-weight:400}\n#npcore-telegram-dialog.nt-dialog .nt-unread{font-size:11px;line-height:18px;min-width:20px;padding:0 5px;background:#368bc7;color:#fff}\n#npcore-telegram-dialog.nt-dialog[data-mode=\"chat\"] .nt-list{\n  padding:5px 8px 10px!important;\n  background-color:#0e1621;\n  background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='104' height='104' viewBox='0 0 104 104'%3E%3Cg fill='none' stroke='%237c9bb8' stroke-opacity='.09' stroke-width='1.1' stroke-linejoin='round' stroke-linecap='round'%3E%3Cpath d='M13 17l23-7-8 22-6-9zM22 23l14-13M72 12l2 5 5 1-4 3 1 5-4-3-5 3 1-5-4-3 6-1zM57 45a10 10 0 1 0 2 17l4 4v-8a10 10 0 0 0-6-13zM10 72l13 0 4 6-4 7H10l-4-7zM84 79l-6-6-6 6 6 6zM36 91h6m-3-3v6M92 44h5m-2.5-2.5v5'/%3E%3Ccircle cx='44' cy='18' r='1.5'/%3E%3Ccircle cx='20' cy='50' r='2'/%3E%3Ccircle cx='91' cy='96' r='1.5'/%3E%3C/g%3E%3C/svg%3E\");\n  background-repeat:repeat;background-size:104px 104px;\n}\n#npcore-telegram-dialog.nt-dialog .nt-message{max-width:min(86%,560px);font-size:15px}\n#npcore-telegram-dialog.nt-dialog .nt-message .nt-time{font-size:11px}\n#npcore-telegram-dialog.nt-dialog .nt-date{background:#263b4c;color:#c7d7e2}\n#npcore-telegram-dialog.nt-dialog .nt-compose-row,\n#npcore-telegram-dialog.nt-dialog .nt-search,\n#npcore-telegram-dialog.nt-dialog .nt-compose-context,\n#npcore-telegram-dialog.nt-dialog .nt-file-chip{flex-wrap:nowrap!important;row-gap:0!important}\n#npcore-telegram-dialog.nt-dialog .nt-compose-row{gap:3px;min-height:48px}\n#npcore-telegram-dialog.nt-dialog .nt-compose-row textarea{margin:0!important;padding:10px 6px!important;font-size:16px!important;line-height:22px!important;background:transparent!important;border:0!important;color:var(--nt-ink)!important;box-shadow:none!important}\n#npcore-telegram-dialog.nt-dialog .nt-input{font-size:15px!important;background:var(--nt-in)!important;color:var(--nt-ink)!important}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-send{background:#368bc7!important;color:white!important}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-action:not(.nt-icon){padding:7px 12px!important;background:var(--nt-in)!important;color:var(--nt-blue)!important;border-radius:8px!important;min-height:36px}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-menu button{padding:9px 13px!important;min-height:46px;background:transparent!important;color:var(--nt-ink)!important;text-align:left}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-menu button.nt-danger{color:#ef7980!important}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-quote{padding:5px 7px!important;background:#688eb619!important;border-left:3px solid var(--nt-blue)!important;color:var(--nt-ink)!important;border-radius:5px!important;text-align:left}\n#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-down{background:var(--nt-surface)!important}\n#npcore-telegram-dialog.nt-dialog .nt-viewer{padding:8px;animation:nt-view-enter 130ms ease-out}\n#npcore-telegram-dialog.nt-dialog .nt-overlay{animation:nt-view-enter 100ms ease-out}\n@keyframes nt-view-enter{from{opacity:0}to{opacity:1}}\n@keyframes nt-chat-enter{from{opacity:.55;transform:translateX(6px)}to{opacity:1;transform:translateX(0)}}\n@keyframes nt-list-enter{from{opacity:.7;transform:translateX(-4px)}to{opacity:1;transform:translateX(0)}}\n#npcore-telegram-dialog.nt-dialog .nt-enter-chat{animation:nt-chat-enter 140ms ease-out}\n#npcore-telegram-dialog.nt-dialog .nt-enter-list{animation:nt-list-enter 120ms ease-out}\n@media(min-width:650px){#npcore-telegram-dialog.nt-dialog .nt-list{padding-left:max(12px,calc((100% - 760px)/2))!important;padding-right:max(12px,calc((100% - 760px)/2))!important}}\n@media(prefers-reduced-motion:reduce){#npcore-telegram-dialog.nt-dialog *{animation:none!important;transition:none!important}}\n";
  style.textContent+=`
#npcore-telegram-dialog .nt-offline-control{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;flex:none;border-bottom:1px solid var(--nt-border);background:var(--nt-surface)}
#npcore-telegram-dialog .nt-offline-control button{min-height:36px;white-space:nowrap}
#npcore-telegram-dialog .nt-filters{display:flex;gap:6px;overflow-x:auto;padding:6px 10px;flex:none;border-bottom:1px solid var(--nt-border);background:var(--nt-surface)}
#npcore-miniapp body #npcore-telegram-dialog .nt-filters button{white-space:nowrap;min-height:36px;padding:5px 12px!important;border-radius:18px!important}
#npcore-miniapp body #npcore-telegram-dialog .nt-filters button[aria-pressed=true]{background:var(--nt-out)!important;color:var(--nt-ink)!important}
#npcore-telegram-dialog .nt-unread-line{align-self:stretch;text-align:center;padding:5px;color:var(--nt-blue);background:var(--nt-in);font-size:12px}
#npcore-telegram-dialog .nt-reactions{display:flex;gap:5px;flex-wrap:wrap;font-size:13px;margin:4px 0}
#npcore-telegram-dialog .nt-selected{outline:2px solid var(--nt-blue);outline-offset:1px}
#npcore-telegram-dialog .nt-pinned-mark{color:var(--nt-blue);font-size:11px}
#npcore-telegram-dialog .nt-viewer .nt-row{justify-content:center;flex:none}
#npcore-telegram-dialog .nt-viewer img{max-height:calc(100% - 110px)}
#npcore-telegram-dialog .nt-file-chip{flex-wrap:wrap!important}
#npcore-telegram-dialog .nt-file-chip span{flex-basis:60%}
`;
  style.textContent+=`
#npcore-telegram-dialog .nt-trim-editor{flex:0 0 100%;min-width:0;display:grid;gap:4px;padding:8px 6px;max-height:42dvh;overflow:auto;overscroll-behavior:contain}
#npcore-telegram-dialog .nt-trim-header,#npcore-telegram-dialog .nt-trim-ruler{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:var(--nt-muted);gap:8px;font-variant-numeric:tabular-nums}
#npcore-telegram-dialog .nt-trim-summary{color:var(--nt-ink);font-size:14px;white-space:nowrap}
#npcore-telegram-dialog .nt-trim-rail{padding:0 23px;touch-action:none;user-select:none;min-height:58px;display:flex;align-items:center}
#npcore-telegram-dialog .nt-trim-track{position:relative;width:100%;height:34px;background:var(--nt-bg);border-radius:8px}
#npcore-telegram-dialog .nt-trim-selection{position:absolute;top:0;bottom:0;background:#3390ec38;border:2px solid #3390ec;border-radius:4px;pointer-events:none}
#npcore-telegram-dialog .nt-trim-playhead{position:absolute;top:2px;bottom:2px;width:2px;background:#fff;pointer-events:none;z-index:1}
#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-trim-handle,#npcore-telegram-dialog .nt-trim-handle{position:absolute!important;top:50%;transform:translate(-50%,-50%);width:44px!important;height:52px!important;min-height:52px!important;min-width:44px!important;padding:0!important;border:0!important;border-radius:8px!important;background:transparent!important;color:#fff!important;touch-action:none;z-index:2;display:grid;place-items:center}
#npcore-telegram-dialog .nt-trim-handle span{display:grid;place-items:center;width:22px;height:40px;border-radius:6px;background:#2679c1;color:white;font-size:20px;flex:none}
#npcore-telegram-dialog .nt-trim-handle.nt-trim-chosen{z-index:3}
#npcore-telegram-dialog .nt-trim-handle.nt-trim-chosen span{background:#3390ec;outline:2px solid #fff}
#npcore-telegram-dialog .nt-trim-handle:focus-visible{outline:2px solid var(--nt-blue)}
#npcore-telegram-dialog .nt-trim-ruler{padding:0 23px}
#npcore-telegram-dialog .nt-trim-fine-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
#npcore-telegram-dialog .nt-trim-fine{min-width:0;background:var(--nt-in);border-radius:8px;padding:4px}
#npcore-telegram-dialog .nt-trim-caption{text-align:center;color:var(--nt-muted);font-size:12px}
#npcore-telegram-dialog .nt-trim-fine-row{display:flex;align-items:center;justify-content:space-between;gap:2px;font-variant-numeric:tabular-nums}
#npcore-telegram-dialog .nt-trim-fine-row span{flex:1;text-align:center;min-width:0;white-space:nowrap;font-size:13px;font-weight:600}
#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-trim-fine-row button,#npcore-telegram-dialog .nt-trim-fine-row button{min-width:44px!important;min-height:44px!important;padding:0!important;font-size:22px!important}
#npcore-telegram-dialog .nt-trim-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px}
#npcore-miniapp body #npcore-telegram-dialog.nt-dialog .nt-trim-actions button,#npcore-telegram-dialog .nt-trim-actions button{min-height:44px!important;white-space:normal!important;text-align:center;padding:6px!important}
#npcore-telegram-dialog .nt-trim-preview{grid-column:1/-1}
`;
  style.textContent+=`
#npcore-telegram-dialog.nt-dialog .nt-file-chip.nt-recording-draft{
  display:flex!important;flex-direction:column!important;flex-wrap:nowrap!important;align-items:stretch!important;
  width:100%;max-width:100%;min-width:0;gap:4px!important;padding:4px 8px;max-height:58dvh;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;
}
#npcore-telegram-dialog.nt-dialog .nt-recording-draft>*{min-width:0;max-width:100%;flex:0 0 auto!important}
#npcore-telegram-dialog .nt-recording-draft .nt-recording-header{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
#npcore-telegram-dialog .nt-recording-draft .nt-recording-header>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}
#npcore-telegram-dialog .nt-recording-draft .nt-recording-media{display:flex;justify-content:center;align-items:center;min-width:0;width:100%}
#npcore-telegram-dialog .nt-recording-draft .nt-recording-media video{display:block;width:min(144px,20dvh);height:min(144px,20dvh);max-width:100%;object-fit:cover;border-radius:50%}
#npcore-telegram-dialog .nt-recording-draft .nt-recording-media audio{display:block;width:100%;min-width:0;max-width:100%}
#npcore-telegram-dialog .nt-recording-draft .nt-trim-editor{width:100%;min-width:0;max-width:100%;max-height:none;overflow:visible;padding:4px 0}
#npcore-telegram-dialog .nt-recording-draft .nt-trim-editor span{flex-basis:auto;overflow:visible;text-overflow:clip}
#npcore-telegram-dialog .nt-recording-draft .nt-trim-fine-row span{flex:1 1 0;min-width:0}
#npcore-telegram-dialog .nt-recording-draft .nt-trim-header{flex-wrap:wrap}
#npcore-telegram-dialog .nt-recording-draft .nt-trim-header span,#npcore-telegram-dialog .nt-recording-draft .nt-trim-ruler span{flex:0 0 auto}
#npcore-telegram-dialog .nt-recording-draft .nt-trim-actions button{min-width:0;overflow-wrap:anywhere}
@media(max-width:340px){#npcore-telegram-dialog .nt-recording-draft .nt-trim-fine-grid{grid-template-columns:minmax(0,1fr)}}
`;
  style.textContent+=`
#npcore-telegram-dialog .nt-message[data-message-id]{touch-action:pan-y;position:relative}
#npcore-telegram-dialog .nt-message.nt-swiping{transition:none!important}
#npcore-telegram-dialog .nt-swipe-hint{position:absolute;left:-32px;top:50%;transform:translateY(-50%);color:var(--nt-blue);font-size:22px;pointer-events:none}
#npcore-telegram-dialog .nt-delivery-panel{display:flex;flex-direction:column;gap:4px;min-width:0}
#npcore-telegram-dialog .nt-delivery-card{align-self:flex-end;max-width:90%;min-width:0;overflow-wrap:anywhere}
#npcore-telegram-dialog .nt-delivery-state{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px}
#npcore-telegram-dialog .nt-delivery-error{color:#ff9797}
#npcore-telegram-dialog .nt-delivery-actions{display:flex;flex-wrap:wrap;gap:6px}
#npcore-telegram-dialog .nt-delivery-actions button{min-height:44px!important;white-space:normal!important;max-width:100%}
#npcore-telegram-dialog .nt-reaction-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(46px,1fr));gap:4px;margin:6px 0}
#npcore-telegram-dialog .nt-reaction-grid button{min-width:0!important;min-height:46px!important;font-size:24px!important;padding:4px!important;text-align:center}
`;
  style.textContent+=`
#npcore-telegram-dialog .nt-wave{display:flex;align-items:center;gap:6px;min-width:0;width:100%;margin:4px 0}
#npcore-telegram-dialog .nt-wave button{min-width:44px!important;min-height:44px!important;padding:4px!important}
#npcore-telegram-dialog .nt-wave-center{flex:1;min-width:0}
#npcore-telegram-dialog .nt-wave-bars{display:flex;align-items:center;gap:2px;height:36px;width:100%;cursor:pointer;touch-action:pan-y}
#npcore-telegram-dialog .nt-wave-bars i{display:block;flex:1;min-width:1px;background:var(--nt-muted);border-radius:3px}
#npcore-telegram-dialog .nt-wave-bars i.nt-wave-played{background:var(--nt-blue)}
#npcore-telegram-dialog .nt-wave-time{font-size:12px;color:var(--nt-muted);font-variant-numeric:tabular-nums}
#npcore-telegram-dialog .nt-trim-visual{position:absolute;inset:2px;display:flex;align-items:center;overflow:hidden;pointer-events:none;border-radius:4px}
#npcore-telegram-dialog .nt-trim-visual i{flex:1;min-width:1px;margin:0 1px;background:var(--nt-muted);border-radius:2px}
#npcore-telegram-dialog .nt-trim-visual canvas{min-width:0;flex:1;width:0;height:100%;object-fit:cover}
#npcore-telegram-dialog .nt-media-library,#npcore-telegram-dialog .nt-photo-editor{position:absolute;inset:0;z-index:20;background:var(--nt-surface);color:var(--nt-ink);display:flex;flex-direction:column;gap:8px;padding:12px;overflow:auto;overscroll-behavior:contain}
#npcore-telegram-dialog .nt-media-tabs{display:flex;flex-wrap:wrap;gap:5px}
#npcore-telegram-dialog .nt-media-tabs button[aria-pressed=true]{color:var(--nt-blue);border:1px solid var(--nt-blue)}
#npcore-telegram-dialog .nt-library-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr));gap:8px}
#npcore-telegram-dialog .nt-library-item{min-width:0;overflow-wrap:anywhere;display:flex;flex-direction:column;gap:4px;background:var(--nt-in);border-radius:8px;padding:8px}
#npcore-telegram-dialog .nt-library-item img,#npcore-telegram-dialog .nt-library-item video{max-width:100%;max-height:160px;object-fit:contain}
#npcore-telegram-dialog .nt-photo-editor canvas{width:auto;height:auto;max-width:100%;max-height:52dvh;object-fit:contain;align-self:center;touch-action:none;background:#fff}
#npcore-telegram-dialog .nt-photo-tools{display:flex;flex-wrap:wrap;gap:6px}
#npcore-telegram-dialog .nt-photo-tools button{min-height:44px!important;white-space:normal!important}
#npcore-telegram-dialog .nt-photo-tools button[aria-pressed=true]{color:var(--nt-blue);border:1px solid var(--nt-blue)}
#npcore-telegram-dialog .nt-upload-progress{width:100%;height:8px;accent-color:var(--nt-blue)}
`;
  style.textContent+=`
#npcore-telegram-dialog .nt-folder-filters{display:flex;flex:none;gap:6px;overflow-x:auto;padding:5px 8px;overscroll-behavior-x:contain;scrollbar-width:thin}
#npcore-telegram-dialog .nt-folder-filters button{flex:none;min-height:44px!important;white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis}
#npcore-telegram-dialog .nt-folder-filters button[aria-pressed=true]{color:var(--nt-blue);border:1px solid var(--nt-blue)}
#npcore-telegram-dialog .nt-folder-member{display:flex;align-items:center;gap:10px;min-height:44px;overflow-wrap:anywhere}
#npcore-telegram-dialog .nt-folder-member input{flex:none;width:20px;height:20px}
#npcore-telegram-dialog .nt-advanced-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;min-width:0}
#npcore-telegram-dialog .nt-advanced-form label{display:flex;flex-direction:column;gap:4px;min-width:0}
#npcore-telegram-dialog .nt-advanced-form input,#npcore-telegram-dialog .nt-advanced-form select{min-width:0;width:100%;max-width:100%;min-height:44px}
#npcore-telegram-dialog .nt-advanced-wide{grid-column:1/-1}
#npcore-telegram-dialog .nt-advanced-result{display:flex;flex-direction:column;align-items:stretch;text-align:left;overflow-wrap:anywhere;white-space:normal!important;gap:4px}
#npcore-telegram-dialog .nt-advanced-result span{white-space:pre-wrap;overflow-wrap:anywhere}
`;
  style.textContent+=`
#npcore-telegram-dialog .nt-connection{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 10px;background:var(--nt-in);color:var(--nt-ink);font-size:12px}
#npcore-telegram-dialog .nt-connection[hidden]{display:none!important}
#npcore-telegram-dialog .nt-connection button{min-height:44px!important;white-space:normal!important;flex:none}
`;
  style.textContent+=`
#npcore-telegram-dialog .nt-presence{font-size:12px;line-height:1.3;color:var(--nt-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#npcore-telegram-dialog .nt-presence[hidden]{display:none!important}
#npcore-telegram-dialog .nt-subtitle[data-online="true"],#npcore-telegram-dialog .nt-presence[data-online="true"]{color:var(--nt-blue)}
`;
  style.textContent+=`
#npcore-telegram-dialog .nt-subtitle[data-activity="true"]{color:var(--nt-blue)}
#npcore-telegram-dialog .nt-unread-manual{width:12px;height:12px;min-width:12px;align-self:flex-end;padding:0}
#npcore-telegram-dialog .nt-chat8-card{display:flex;flex-direction:column;gap:6px;align-items:stretch;text-align:left;overflow-wrap:anywhere;white-space:normal!important}
`;
  document.head.append(style);
  const shapes={
    back:'M15 5l-7 7 7 7',close:'M6 6l12 12M18 6L6 18',search:'M21 21l-5-5M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0z',
    more:'M12 5h.01M12 12h.01M12 19h.01',settings:'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M8 16v4',
    attach:'M21 11.5l-9.2 9a5.5 5.5 0 0 1-7.8-7.8l10-10a3.6 3.6 0 0 1 5 5L8.7 18a1.8 1.8 0 1 1-2.5-2.5L15 6.7',
    camera:'M3 6h12v12H3zM15 10l6-4v12l-6-4',send:'M3 11l18-8-6 18-4-7-8-3zM11 14L21 3',mic:'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3M9 22h6',
    stop:'M7 7h10v10H7z',down:'M6 9l6 6 6-6',check:'M5 12l4 4L19 6'
  };
  function icon(name,label,fn){
    const b=action('',fn);b.classList.add('nt-icon');b.setAttribute('aria-label',label);b.title=label;
    setIcon(b,name);return b;
  }
  function setIcon(b,name){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',shapes[name]||'');if(name==='more')path.setAttribute('stroke-width','4');svg.append(path);b.replaceChildren(svg);
  }
  function avatar(label,id){
    const letters=String(label||'?').trim().split(/\s+/).slice(0,2).map(x=>Array.from(x)[0]||'').join('').toLocaleUpperCase();
    const a=el('div',letters||'?','nt-avatar');a.setAttribute('aria-hidden','true');
    a.dataset.color=String(Array.from(String(id||label||'')).reduce((n,c)=>(n+c.codePointAt(0))%6,0));
    if(String(id)===String(window.NPCoreAndroidUid)){
      a.dataset.saved='1';
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
      const path=document.createElementNS(svg.namespaceURI,'path');path.setAttribute('d','M6 4h12v17l-6-4.5L6 21z');svg.append(path);a.replaceChildren(svg);
    }
    return a;
  }
  function updateTheme(){
    dialog.classList.add('nt-dark');
  }
  const dialog=el('dialog',undefined,'nt-dialog nt-dark');dialog.id='npcore-telegram-dialog';
  const top=el('header',undefined,'nt-top'), title=el('div','Telegram','nt-title'), subtitle=el('div','','nt-subtitle'), heading=el('div',undefined,'nt-heading');
  heading.append(title,subtitle);
  const headerAvatar=avatar('Telegram','telegram');headerAvatar.hidden=true;
  const back=icon('back','Назад',()=>forumBack()), settings=icon('settings','Настройки',()=>showSettings()), close=icon('close','Закрыть',()=>{rememberPosition();dialog.close();});
  const findButton=icon('search','Поиск',()=>toggleSearch()), menuButton=icon('more','Меню чата',()=>chatMenu());
  top.append(back,headerAvatar,heading,findButton,menuButton,settings,close);
  const status=el('div','','nt-status');status.setAttribute('role','status');
  const connection=el('div',undefined,'nt-connection'),connectionText=el('span','');
  connection.setAttribute('role','status');connection.hidden=true;
  const reconnect=action('Повторить подключение',()=>recoverConnection(true));
  connection.append(connectionText,reconnect);
  const searchBar=el('div',undefined,'nt-search');searchBar.hidden=true;
  const body=el('div',undefined,'nt-list');
  const composer=el('div',undefined,'nt-composer');
  const down=icon('down','К последним сообщениям',()=>{if(mode!=='chat'||busy)return;if(windowed){delete comfort.positions[peer];saveComfort();windowed=false;search='';if(searchBox)searchBox.value='';searchBar.hidden=true;history({replace:true});}else{body.scrollTop=body.scrollHeight;rememberPosition();syncDown();}});down.classList.add('nt-down');down.hidden=true;
  dialog.append(top,searchBar,connection,status,body,composer,down);document.body.append(dialog);
  let mode='',peer=null,epoch=0,busy=false,timer=null,rows=new Map(),oldest=0,reply=null,editing=null,search='',recording=null,stopGlobalSearch=null;
  const drafts=new Map(),draftPending=new Map(),draftVersions=new Map();
  let draftTimer=null,draftChain=Promise.resolve(),draftsLoaded=false;
  function flushDrafts(){
    clearTimeout(draftTimer);draftTimer=null;
    if(offlineNow||window.NPCoreAndroidUid!==nativeOwner)return draftChain;
    const batch=[...draftPending].map(([id,value])=>[id,value,draftVersions.get(id)||0]);draftPending.clear();
    if(!batch.length)return draftChain;
    draftChain=draftChain.catch(()=>{}).then(async()=>{
      for(const [id,value,version] of batch){
        if(window.NPCoreAndroidUid!==nativeOwner)return;
        if((draftVersions.get(id)||0)!==version)continue;
        try{await rpc('save_draft',{peer:id,text:value});}
        catch(e){
          if(!draftPending.has(id)&&(draftVersions.get(id)||0)===version)draftPending.set(id,value);
          if(dialog.open&&window.NPCoreAndroidUid===nativeOwner)status.textContent='Черновик ожидает сохранения.';
        }
      }
    });
    return draftChain;
  }
  function rememberDraft(id,value,immediate=false){if(!id)return;draftVersions.set(id,(draftVersions.get(id)||0)+1);if(value)drafts.set(id,value);else drafts.delete(id);draftPending.set(id,value);clearTimeout(draftTimer);if(immediate)flushDrafts();else draftTimer=setTimeout(flushDrafts,600);}
  function clearSentDraft(id,version,value){if((draftVersions.get(id)||0)!==version)return;if(mode==='chat'&&peer===id&&input&&input.value===value&&!editing)input.value='';rememberDraft(id,'',true);}
  async function restoreDrafts(g){if(draftsLoaded)return;await flushDrafts();try{const r=await rpc('drafts');if(!active(g))return;if(r.drafts&&typeof r.drafts==='object')for(const [id,v] of Object.entries(r.drafts))if(typeof v==='string'&&!drafts.has(id)&&!draftPending.has(id))drafts.set(id,v);for(const [id,v] of draftPending){if(v)drafts.set(id,v);else drafts.delete(id);}draftsLoaded=true;}catch(e){if(active(g))status.textContent='Черновики временно недоступны.';}}

  const preferenceKey='personal_v2:'+window.NPCoreAndroidUid+':android-chat-layout-v2';
  let preferences={pins:[],filter:'all'},archived=new Set(),chats3=false;
  try{const x=JSON.parse(localStorage.getItem(preferenceKey)||'{}');if(Array.isArray(x.pins))preferences.pins=x.pins.filter(v=>typeof v==='string'&&/^-?[1-9][0-9]{0,18}$/.test(v)).slice(0,500);if(['all','unread','private','group','channel','saved','archive'].includes(x.filter))preferences.filter=x.filter;}catch(_){}
  const folderKey='personal_v2:'+window.NPCoreAndroidUid+':android-chat-folders-v1:'+(userChats?'user':'owner');
  let folderState={items:[],active:null},folderBar=null;
  const validPeer=id=>typeof id==='string'&&/^-?[1-9][0-9]{0,18}$/.test(id);
  function cleanFolderName(v){return typeof v==='string'?v.trim().replace(/\s+/g,' ').slice(0,40):'';}
  try{
    const x=JSON.parse(localStorage.getItem(folderKey)||'{}'),ids=new Set(),names=new Set();
    if(Array.isArray(x.items))for(const item of x.items.slice(0,20)){
      const name=cleanFolderName(item?.name);
      if(!name||typeof item.id!=='string'||!/^f[0-9a-f]{24}$/.test(item.id)||ids.has(item.id)||names.has(name.toLocaleLowerCase('ru'))||!Array.isArray(item.peers))continue;
      ids.add(item.id);names.add(name.toLocaleLowerCase('ru'));folderState.items.push({id:item.id,name,peers:[...new Set(item.peers.filter(validPeer))].slice(0,500)});
    }
    if(ids.has(x.active))folderState.active=x.active;
  }catch(_){}
  function saveFolders(){
    if(window.NPCoreAndroidUid!==nativeOwner)return false;
    try{localStorage.setItem(folderKey,JSON.stringify(folderState));return true;}catch(_){return false;}
  }
  function forgetFolderPeer(id){
    if(window.NPCoreAndroidUid!==nativeOwner)return;
    for(const f of folderState.items)f.peers=f.peers.filter(p=>p!==id);saveFolders();
  }
  function drawFolders(){
    if(mode!=='list'||!folderBar)return;
    const sig=JSON.stringify(folderState.items.map(f=>[f.id,f.name,[...chatRows.values()].filter(v=>f.peers.includes(v.chat.peer_id)&&!archived.has(v.chat.peer_id)).length]));
    if(folderBar.dataset.signature===sig){syncFolderFilters();return;}
    const scroll=folderBar.scrollLeft;folderBar.dataset.signature=sig;folderBar.replaceChildren();
    for(const f of folderState.items){
      const count=[...chatRows.values()].filter(v=>f.peers.includes(v.chat.peer_id)&&!archived.has(v.chat.peer_id)).length;
      const b=action(f.name+' · '+count,()=>{if(window.NPCoreAndroidUid!==nativeOwner)return;folderState.active=f.id;preferences.filter='all';saveFolders();savePreferences();syncFolderFilters();drawChatRows();});
      b.dataset.folder=f.id;folderBar.append(b);
    }
    folderBar.append(action('Папки чатов',()=>openFolderManager()),action('Расширенный поиск',openAdvancedSearch));
    folderBar.scrollLeft=scroll;syncFolderFilters();
  }
  function syncFolderFilters(){
    if(folderBar)for(const b of folderBar.children)b.setAttribute('aria-pressed',String(Boolean(b.dataset.folder&&b.dataset.folder===folderState.active)));
    if(filterBar)for(const b of filterBar.children)if(b.dataset.filter)b.setAttribute('aria-pressed',String(!folderState.active&&b.dataset.filter===preferences.filter));
  }
  function openChatNotifications(chat){
    if(!chat||!validPeer(chat.peer_id)||!['chat','list'].includes(mode)||busy||preparingUpload||recording||recordRequest||window.NPCoreAndroidUid!==nativeOwner)return;
    const g=epoch,p=chat.peer_id;closeViewer();
    const overlay=el('div',undefined,'nt-media-library nt-chat-notifications'),head=el('div',undefined,'nt-row'),notice=el('div','Загрузка настроек…','nt-meta'),panel=el('div',undefined,'nt-item');
    const live=()=>active(g)&&viewer===overlay;
    head.append(el('strong','Уведомления чата'),action('Закрыть уведомления',closeViewer));
    overlay.append(head,el('div',chat.title),notice,panel);viewer=overlay;dialog.append(overlay);
    async function read(){
      const r=await rpc('list');if(!live())return;
      const chosen=r.selected?.find(v=>v.peer_id===p);
      if(!chosen||typeof chosen.notifications!=='boolean'){notice.textContent='Чат больше не выбран.';return;}
      const label=el('label','Уведомления NPCore','nt-folder-member'),cb=el('input');cb.type='checkbox';cb.checked=chosen.notifications;label.prepend(cb);
      let value=chosen.notifications;
      panel.replaceChildren(label,el('div','Настройка действует на уведомления этого чата в NPCore. Настройки официального Telegram не меняются.','nt-meta'));
      if(r.privacy?.notifications==='none')panel.append(el('div','Общие уведомления NPCore отключены. Настройка чата начнёт действовать после их включения.','nt-meta'));
      notice.textContent=value?'Уведомления разрешены':'Уведомления отключены';
      cb.addEventListener('change',async()=>{
        if(!live()||cb.disabled)return;
        const wanted=cb.checked;cb.disabled=true;
        try{
          await rpc('notifications',{peer:p,enabled:wanted});
          if(!live())return;
          value=wanted;notice.textContent=wanted?'Уведомления разрешены':'Уведомления отключены';
          if(mode==='list')dirty=true;
          if(mode==='chat'&&currentChat?.peer_id===p)currentChat.notifications=wanted;
        }catch(e){if(live())notice.textContent=e.message;}
        finally{if(live()){cb.checked=value;cb.disabled=false;}}
      });
    }
    void read().catch(e=>{if(live())notice.textContent=e.message;});
  }
  function openFolderManager(focusPeer=null){
    if(!['list','chat'].includes(mode)||busy||preparingUpload||recording||recordRequest||window.NPCoreAndroidUid!==nativeOwner)return;
    const g=epoch;closeViewer();
    const overlay=el('div',undefined,'nt-media-library nt-folder-manager'),head=el('div',undefined,'nt-row'),panel=el('div'),notice=el('div','','nt-meta');
    const live=()=>active(g)&&viewer===overlay;
    let available=[],draft=null;
    head.append(el('strong','Папки чатов'),action('Закрыть папки',closeViewer));
    overlay.append(head,el('div','Локальные папки NPCore. Один чат может входить в несколько папок. Архив остаётся отдельным.','nt-meta'),notice,panel);
    viewer=overlay;dialog.append(overlay);
    function changed(){
      if(!saveFolders())notice.textContent='Не удалось сохранить папки в памяти устройства.';
      if(mode==='list'){drawFolders();drawChatRows();}
    }
    function listing(){
      if(!live())return;draft=null;panel.replaceChildren();
      if(focusPeer){
        for(const f of folderState.items){
          const label=el('label',f.name,'nt-folder-member'),cb=el('input');cb.type='checkbox';cb.checked=f.peers.includes(focusPeer);label.prepend(cb);
          cb.addEventListener('change',()=>{if(!live()||!available.some(c=>c.peer_id===focusPeer)){cb.checked=f.peers.includes(focusPeer);return;}f.peers=cb.checked?[...new Set([...f.peers,focusPeer])].slice(0,500):f.peers.filter(p=>p!==focusPeer);cb.checked=f.peers.includes(focusPeer);changed();});panel.append(label);
        }
      }else for(const f of folderState.items){
        const row=el('div',undefined,'nt-item'),buttons=el('div',undefined,'nt-row');
        row.append(el('strong',f.name),el('div','Чатов: '+f.peers.filter(id=>available.some(c=>c.peer_id===id)).length,'nt-meta'));
        buttons.append(action('Изменить папку '+f.name,()=>edit(f)),action('Удалить папку '+f.name,()=>{
          if(!live()||!confirm('Удалить папку «'+f.name+'»? Переписки сохранятся.'))return;
          folderState.items=folderState.items.filter(v=>v.id!==f.id);
          if(folderState.active===f.id)folderState.active=null;changed();listing();
        }));row.append(buttons);panel.append(row);
      }
      const add=action('Создать папку',()=>edit(null));add.disabled=folderState.items.length>=20;panel.append(add);
    }
    function edit(existing){
      if(!live())return;
      draft={existing,peers:new Set(existing?.peers.filter(id=>available.some(c=>c.peer_id===id))||(focusPeer?[focusPeer]:[]))};
      panel.replaceChildren();
      const name=el('input');name.className='nt-input';name.maxLength=40;name.placeholder='Название папки';name.value=existing?.name||'';name.setAttribute('aria-label','Название папки');
      const find=el('input');find.type='search';find.className='nt-input';find.placeholder='Найти чат для папки';
      const list=el('div'),count=el('div','','nt-meta');
      function draw(){
        list.replaceChildren();const q=find.value.trim().toLocaleLowerCase('ru');
        for(const c of available.filter(c=>String(c.title).toLocaleLowerCase('ru').includes(q))){
          const label=el('label',c.title,'nt-folder-member'),cb=el('input');cb.type='checkbox';cb.checked=draft.peers.has(c.peer_id);label.prepend(cb);
          cb.addEventListener('change',()=>{if(!live()||!draft)return;if(cb.checked&&draft.peers.size<500)draft.peers.add(c.peer_id);else if(!cb.checked)draft.peers.delete(c.peer_id);cb.checked=draft.peers.has(c.peer_id);count.textContent='Выбрано: '+draft.peers.size;});list.append(label);
        }count.textContent='Выбрано: '+draft.peers.size;
      }
      find.addEventListener('input',draw);
      const save=action('Сохранить папку',()=>{
        if(!live()||!draft)return;const value=cleanFolderName(name.value);
        if(!value){notice.textContent='Введи название папки.';return;}
        if(folderState.items.some(f=>f.id!==existing?.id&&f.name.toLocaleLowerCase('ru')===value.toLocaleLowerCase('ru'))){notice.textContent='Папка с таким названием уже существует.';return;}
        const peers=[...draft.peers].filter(id=>available.some(c=>c.peer_id===id));
        if(existing){existing.name=value;existing.peers=peers;}else{
          if(folderState.items.length>=20)return;
          if(!window.crypto?.getRandomValues){notice.textContent='Не удалось создать идентификатор папки.';return;}
          const id='f'+Array.from(window.crypto.getRandomValues(new Uint8Array(12)),x=>x.toString(16).padStart(2,'0')).join('');
          folderState.items.push({id,name:value,peers});
        }notice.textContent='Папка сохранена.';changed();listing();
      });
      const controls=el('div',undefined,'nt-row');controls.append(save,action('Отмена изменений',listing));
      panel.append(name,controls,find,count,list);draw();
    }
    notice.textContent='Загрузка выбранных чатов…';
    void lists().then(([selected,catalog])=>{
      if(!live())return;const chosen=new Set(selected.map(v=>v.peer_id).filter(validPeer));
      available=catalog.filter(c=>chosen.has(c.peer_id));
      if(focusPeer&&!chosen.has(focusPeer)){notice.textContent='Чат больше не выбран.';return;}
      notice.textContent='';listing();
    }).catch(e=>{if(live())notice.textContent=e.message;});
  }
  const reactions4=['👍','❤️','🔥','😂','😢','👏','🎉','👎','🥰','🤔','🤩','😱','🙏','💯','🤝','😍','😎','💔','😡','👀','😁','🤗','⚡','👌'];
  const comfortKey='personal_v2:'+window.NPCoreAndroidUid+':android-chat-comfort-v1:'+(userChats?'user':'owner');
  let comfort={favorite:'👍',recent:[],positions:{}},positionTimer=null,restoringPosition=false,deliveryPanel=null;
  try{
    const raw=JSON.parse(localStorage.getItem(comfortKey)||'{}');
    if(reactions4.includes(raw.favorite))comfort.favorite=raw.favorite;
    if(Array.isArray(raw.recent))comfort.recent=[...new Set(raw.recent.filter(x=>reactions4.includes(x)))].slice(0,6);
    if(raw.positions&&typeof raw.positions==='object')for(const [p,v] of Object.entries(raw.positions).slice(0,100)){
      if(/^-?[1-9][0-9]{0,18}$/.test(p)&&v&&Number.isSafeInteger(v.id)&&v.id>0&&v.id<2147483647&&Number.isSafeInteger(v.last)&&v.last>=v.id&&v.last<2147483647&&Number.isFinite(v.offset)&&Math.abs(v.offset)<=2000&&Number.isFinite(v.at)&&Date.now()-v.at<30*86400000)comfort.positions[p]=v;
    }
  }catch(_){}
  function saveComfort(){
    if(window.NPCoreAndroidUid!==nativeOwner)return;
    try{localStorage.setItem(comfortKey,JSON.stringify(comfort));}catch(_){}
  }
  function rememberPosition(){
    if(window.NPCoreAndroidUid!==nativeOwner||mode!=='chat'||!peer||search||restoringPosition||!rows.size||body.clientHeight<=0)return;
    if(!windowed&&nearBottom()){if(comfort.positions[peer]){delete comfort.positions[peer];saveComfort();}return;}
    const b=body.getBoundingClientRect();
    const visible=[...rows.values()].filter(v=>v.node.isConnected&&v.node.getBoundingClientRect().bottom>b.top&&v.node.getBoundingClientRect().top<b.bottom).sort((a,b)=>a.message.id-b.message.id);
    if(!visible.length)return;
    const first=visible[0],last=visible[visible.length-1],offset=Math.round(first.node.getBoundingClientRect().top-b.top);
    if(Math.abs(offset)>2000||first.message.id>=2147483647||last.message.id>=2147483647)return;
    comfort.positions[peer]={id:first.message.id,last:last.message.id,offset,at:Date.now()};
    comfort.positions=Object.fromEntries(Object.entries(comfort.positions).sort((a,b)=>b[1].at-a[1].at).slice(0,100));
    saveComfort();
  }
  function queuePosition(){
    clearTimeout(positionTimer);const g=epoch;
    if(mode==='chat'&&!restoringPosition&&!search)positionTimer=setTimeout(()=>{if(active(g))rememberPosition();},250);
  }
  function placeSaved(v){
    const target=rows.get(v.id)?.node;if(!target)return false;
    body.scrollTop=Math.max(0,body.scrollTop+target.getBoundingClientRect().top-body.getBoundingClientRect().top-v.offset);
    syncDown();return true;
  }
  async function restorePosition(g,p,v){
    if(!active(g)||!v||peer!==p)return;
    if(placeSaved(v))return;
    if(busy||preparingUpload)return;
    busy=true;resizeComposer();
    try{
      const r=await rpc('history',{peer:p,limit:30,offset:v.last+1});
      if(!active(g)||peer!==p)return;
      if(!r.messages.some(m=>m.id===v.id)){delete comfort.positions[p];saveComfort();return;}
      windowed=true;oldest=Math.min(...r.messages.map(m=>m.id));more.hidden=r.messages.length<30;
      if(Number.isSafeInteger(r.read_outbox_max_id))readOutbox=r.read_outbox_max_id;
      if(Number.isSafeInteger(r.read_inbox_max_id))readInbox=r.read_inbox_max_id;
      applyChatPresence(r);
      mergeMessages(r.messages,true);placeSaved(v);
    }catch(_){if(active(g))status.textContent='Не удалось восстановить позицию. Открыта последняя история.';}
    finally{busy=false;if(mode==='chat')resizeComposer();}
  }
  function savePreferences(){try{if(window.NPCoreAndroidUid===nativeOwner)localStorage.setItem(preferenceKey,JSON.stringify(preferences));}catch(_){}}
  let filterBar=null,readInbox=null,selection=new Set(),albumFiles=[],forceDocument=false,searchIndex=-1,markdown=false;
  function setPin(id){preferences.pins=preferences.pins.includes(id)?preferences.pins.filter(x=>x!==id):[id,...preferences.pins].slice(0,500);savePreferences();refreshList();}
  function chatCategory(c){return c.is_saved?'saved':c.kind||(String(c.peer_id).startsWith('-')?'group':'private');}
  function visibleChat(c){const q=listQuery.trim().toLocaleLowerCase('ru'),f=preferences.filter,folder=folderState.items.find(v=>v.id===folderState.active);
    if(folder)return !archived.has(c.peer_id)&&folder.peers.includes(c.peer_id)&&(!q||String(c.title||'Недоступный чат').toLocaleLowerCase('ru').includes(q));
    return (!q||String(c.title||'Недоступный чат').toLocaleLowerCase('ru').includes(q))&&(f==='archive'?archived.has(c.peer_id):!archived.has(c.peer_id)&&(f==='all'||(f==='unread'?(c.unread>0||c.unread_mark===true):chatCategory(c)===f)));}
  function orderChats(a,b){const rank=c=>{const i=preferences.pins.indexOf(c.peer_id);return i<0?10000:i;};const pa=rank(a)-rank(b);if(pa)return pa;const time=c=>Date.parse(c.last_date||'')||0;return time(b)-time(a);}

  let currentChat=null,menu=null,searchBox=null,selectedFile=null,readOutbox=null,listQuery='',chatRows=new Map(),listRequest=null,sendButton=null,recordButton=null,fileChip=null,attachButton=null,recordRequest=null,recordedKind=null,videoButton=null,recordPanel=null,preparingUpload=false,windowed=false,pendingSearch=false,localPreviewUrl=null,recordedTrim=null;
  let olderTimer=null,highlightTimer=null;
  const avatarCache=new Map(),avatarJobs=new Map(),avatarObserved=new Map();
  let avatarSession=0,avatarRunning=false;
  const AVATAR_MAX=256*1024;
  function paintAvatar(node,key,src){
    if(!src||!node.isConnected||node.dataset.avatarKey!==key||!dialog.open||(avatarObserver&&node.dataset.avatarVisible!=='1'))return;
    const img=el('img');img.alt='';img.decoding='async';img.src=src;img.onerror=()=>img.remove();node.querySelector('img')?.remove();node.append(img);
  }
  function avatarSource(data){
    if(!data||!['image/jpeg','image/png','image/webp'].includes(data.mime)||typeof data.base64!=='string'||data.base64.length>Math.ceil(AVATAR_MAX/3)*4||!data.base64.length||!/^[A-Za-z0-9+/]+={0,2}$/.test(data.base64))return '';
    try{
      const head=atob(data.base64.slice(0,16));
      if(data.mime==='image/jpeg'&&!(head.charCodeAt(0)===255&&head.charCodeAt(1)===216&&head.charCodeAt(2)===255))return '';
      if(data.mime==='image/png'&&head.slice(0,8)!=='\x89PNG\r\n\x1a\n')return '';
      if(data.mime==='image/webp'&&!(head.startsWith('RIFF')&&head.slice(8,12)==='WEBP'))return '';
    }catch(_){return '';}
    return 'data:'+data.mime+';base64,'+data.base64;
  }
  async function drainAvatars(){
    if(avatarRunning)return;avatarRunning=true;
    try{
      while(avatarJobs.size){
        const [key,job]=avatarJobs.entries().next().value;
        const live=()=>[...job.nodes].filter(n=>n.isConnected&&n.dataset.avatarKey===key&&dialog.contains(n)&&(!avatarObserver||n.dataset.avatarVisible==='1'));
        if(!dialog.open||document.hidden||job.session!==avatarSession||!live().length){avatarJobs.delete(key);continue;}
        let src='';
        try{src=avatarSource(await rpc('avatar',{peer:job.peer}));}catch(_){}
        if(job.session===avatarSession&&dialog.open){
          avatarCache.delete(key);avatarCache.set(key,src);
          while(avatarCache.size>24)avatarCache.delete(avatarCache.keys().next().value);
          for(const node of live())paintAvatar(node,key,src);
        }
        if(avatarJobs.get(key)===job)avatarJobs.delete(key);
      }
    }finally{avatarRunning=false;}
  }
  function queueAvatar(node,chat){
    const key=node.dataset.avatarKey;
    if(!key||!dialog.open||!node.isConnected||!dialog.contains(node)||document.hidden)return;
    if(avatarCache.has(key)){paintAvatar(node,key,avatarCache.get(key));return;}
    let job=avatarJobs.get(key);
    if(!job){if(avatarJobs.size>=32)return;job={peer:chat.peer_id,session:avatarSession,nodes:new Set()};avatarJobs.set(key,job);}
    job.nodes.add(node);void drainAvatars();
  }
  const avatarObserver=typeof IntersectionObserver==='function'?new IntersectionObserver(entries=>{
    for(const entry of entries){const node=entry.target,chat=avatarObserved.get(node);if(!chat)continue;node.dataset.avatarVisible=entry.isIntersecting?'1':'0';if(entry.isIntersecting)queueAvatar(node,chat);else node.querySelector('img')?.remove();}
  },{root:null,rootMargin:'64px'}):null;
  function loadAvatar(node,chat){
    if(!chat||chat.unavailable||chat.is_saved||String(chat.peer_id)===String(window.NPCoreAndroidUid)||typeof chat.avatar_key!=='string'||!chat.avatar_key)return;
    const key=String(chat.peer_id)+':'+chat.avatar_key;node.dataset.avatarKey=key;
    if(avatarObserver){delete node.dataset.avatarVisible;avatarObserved.set(node,chat);avatarObserver.observe(node);}
    else Promise.resolve().then(()=>queueAvatar(node,chat));
  }
  function clearAvatarTargets(){
    avatarObserver?.disconnect();avatarObserved.clear();
    for(const [key,job] of avatarJobs)if(![...job.nodes].some(n=>n.isConnected&&dialog.contains(n)))avatarJobs.delete(key);
  }
  function clearAvatars(){
    avatarSession++;avatarObserver?.disconnect();avatarObserved.clear();avatarJobs.clear();avatarCache.clear();headerAvatar.replaceChildren();delete headerAvatar.dataset.avatarKey;
  }
  const nearBottom=()=>body.scrollHeight-body.scrollTop-body.clientHeight<110;
  function syncDown(){down.hidden=mode!=='chat'||Boolean(recordedKind)||(!windowed&&nearBottom());const bottom=(composer.offsetHeight+12)+'px';if(down.style.bottom!==bottom)down.style.bottom=bottom;}
  body.addEventListener('scroll',()=>{syncDown();queuePosition();if(!restoringPosition&&mode==='chat'&&body.scrollTop<65&&oldest&&more&&!more.hidden&&!busy){clearTimeout(olderTimer);olderTimer=setTimeout(()=>{if(mode==='chat'&&body.scrollTop<65&&!busy)history({older:true});},180);}});
  function rpcError(code){
    const error=Error(code===409?'Статус отправки не подтверждён. Проверь историю; повтор с тем же идентификатором не отправит сообщение дважды.':code===401?'Подключи NPCore заново':code===403?'Доступ запрещён':code===413?'Файл слишком большой':code===428?'Подключи свой Telegram':code===429?'Сервис занят. Повтори позже.':code===422?'Некорректные данные или неподдерживаемый файл':'Telegram временно недоступен');error.status=code;return error;
  }
  function uploadRpc(op,args,progress){
    if(window.NPCoreAndroidUid!==nativeOwner||offlineNow)return Promise.reject(Error('Нет соединения или аккаунт изменился.'));
    if(typeof XMLHttpRequest!=='function')return rpc(op,args);
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();
      xhr.open('POST',chatEndpoint,true);xhr.withCredentials=true;
      xhr.setRequestHeader('Content-Type','application/json');xhr.timeout=120000;
      xhr.upload.onprogress=e=>{if(e.lengthComputable&&e.total>0)progress(Math.max(0,Math.min(100,e.loaded/e.total*100)));};
      xhr.upload.onload=()=>progress(100);
      xhr.onload=()=>{if(xhr.status<200||xhr.status>=300){if(xhr.status>=500||xhr.status===429)networkFailure();reject(rpcError(xhr.status));return;}try{const data=JSON.parse(xhr.responseText);networkSuccess();resolve(data);}catch(_){networkFailure();reject(Error('Ответ сервера не подтверждён'));}};
      xhr.onerror=xhr.ontimeout=xhr.onabort=()=>{networkFailure();reject(Error('Статус отправки не подтверждён'));};
      xhr.send(JSON.stringify({op,...args}));
    });
  }
  const scopedReads=new Set(['history','search','catalog','list','first_unread','avatar','preview','download','search_selected','drafts','activity','pinned_messages','peer_profile']);
  const scopedControllers=new Set();
  let failures=0,retryAfter=0,connectionLost=false,offlineNow=navigator.onLine===false;
  function showConnection(){
    connection.hidden=!(offlineNow||connectionLost);
    connectionText.textContent=offlineNow?'Нет соединения. Черновики сохранены в текущем сеансе.':'Связь с сервером нестабильна. Повтор подключения…';
    reconnect.disabled=offlineNow||document.hidden||!dialog.open;
  }
  function networkFailure(){
    if(!dialog.open||window.NPCoreAndroidUid!==nativeOwner)return;
    connectionLost=true;failures=Math.min(6,failures+1);
    retryAfter=Date.now()+Math.min(30000,1000*2**(failures-1));dirty=true;showConnection();paintSelfPresence();
  }
  function networkSuccess(){
    if(!dialog.open||window.NPCoreAndroidUid!==nativeOwner||offlineNow)return;
    const was=connectionLost;connectionLost=false;failures=0;retryAfter=0;showConnection();
    if(was){dirty=true;if(draftPending.size)void flushDrafts();}
  }
  function cancelScopedReads(){for(const c of scopedControllers)c.abort();scopedControllers.clear();}
  async function rpc(op,args={},signal=undefined){
    if(window.NPCoreAndroidUid!==nativeOwner)throw Error('Аккаунт изменился.');
    if(offlineNow&&op!=='link_cancel')throw Error('Нет соединения.');
    const g=epoch,scoped=scopedReads.has(op),controller=new AbortController();
    if(scoped)scopedControllers.add(controller);
    const relay=()=>controller.abort();
    if(signal?.aborted)controller.abort();else signal?.addEventListener('abort',relay,{once:true});
    const limit=op==='watch'?45000:op==='transcribe'||op==='upload'||op==='album'||op==='forum'&&args.action==='upload'?120000:op==='forum'&&args.action==='read_all'?90000:35000;
    let timedOut=false,timeout,abortListener;
    try{
      const interrupted=new Promise((_,reject)=>{
        abortListener=()=>{const e=Error(timedOut?'Время ожидания ответа истекло.':'Запрос отменён.');e.cancelled=!timedOut;reject(e);};
        controller.signal.addEventListener('abort',abortListener,{once:true});
        if(controller.signal.aborted)abortListener();
        timeout=setTimeout(()=>{timedOut=true;controller.abort();},limit);
      });
      const request=async()=>{
        if(controller.signal.aborted)throw Error('Запрос отменён.');
        const res=await fetch(chatEndpoint,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({op,...args}),signal:controller.signal});
        if(!res.ok)throw rpcError(res.status);
        return await res.json();
      };
      const data=await Promise.race([interrupted,request()]);
      if(scoped&&!active(g)){const e=Error('Запрос отменён.');e.cancelled=true;throw e;}
      if(active(g)&&op!=='save_draft')networkSuccess();return data;
    }catch(e){
      if(active(g)&&!e.cancelled&&(!e.status||e.status>=500||e.status===429))networkFailure();
      throw e;
    }finally{
      clearTimeout(timeout);controller.signal.removeEventListener('abort',abortListener);signal?.removeEventListener('abort',relay);scopedControllers.delete(controller);
    }
  }
  let probingConnection=false;
  async function probeConnection(){
    if(probingConnection)return;probingConnection=true;
    try{await rpc('list');}catch(_){}finally{probingConnection=false;}
  }
  function recoverConnection(manual=false){
    if(!dialog.open||document.hidden||window.NPCoreAndroidUid!==nativeOwner||offlineNow)return;
    if(manual){retryAfter=0;dirty=true;stopWatch();}
    if(Date.now()<retryAfter)return;
    if(draftPending.size)void flushDrafts();
    if(mode==='chat'&&!busy&&!preparingUpload&&!recording&&!recordRequest&&(search||windowed||selectedFile||editing||viewer)){
      if(manual||connectionLost)void probeConnection();
    }else if(mode==='link'){if(manual)void showUserLink();}
    else if(mode==='settings'||viewer){if(manual||connectionLost)void probeConnection();}
    else refreshLive(true);
    startWatch();
  }
  window.addEventListener('offline',()=>{offlineNow=true;dirty=true;cancelScopedReads();stopWatch();showConnection();repaintPresence();if(mode==='chat')resizeComposer();});
  window.addEventListener('online',()=>{offlineNow=false;retryAfter=0;connectionLost=true;showConnection();repaintPresence();if(mode==='chat')resizeComposer();recoverConnection();});
  function report(error){if(error?.cancelled)return;if(userChats&&error?.status===428&&dialog.open&&mode!=='link'){void showUserLink();return;}status.textContent=error?.message||'Ошибка Telegram';}
  function renderQR(matrix){
    if(!Array.isArray(matrix)||matrix.length<21||matrix.length>177||!matrix.every(row=>typeof row==='string'&&row.length===matrix.length&&/^[01]+$/.test(row)))throw Error('Некорректный QR');
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),bg=document.createElementNS(ns,'rect'),path=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 '+matrix.length+' '+matrix.length);
    svg.setAttribute('role','img');svg.setAttribute('aria-label','QR-код авторизации Telegram');
    svg.style.cssText='display:block;width:min(280px,100%);height:auto;margin:12px auto;shape-rendering:crispEdges';
    bg.setAttribute('width',String(matrix.length));bg.setAttribute('height',String(matrix.length));bg.setAttribute('fill','#fff');
    const runs=[];matrix.forEach((row,y)=>{for(let x=0;x<row.length;){if(row[x]!=='1'){x++;continue;}const start=x;while(x<row.length&&row[x]==='1')x++;runs.push('M'+start+' '+y+'h'+(x-start)+'v1h-'+(x-start)+'z');}});
    path.setAttribute('d',runs.join(''));path.setAttribute('fill','#000');svg.append(bg,path);return svg;
  }
  async function showUserLink(){
    if(!userChats||!dialog.open)return;
    const g=change('link');stopWatch();title.textContent='Подключение Telegram';subtitle.textContent='Только твой аккаунт';back.hidden=true;settings.hidden=true;findButton.hidden=true;
    const panel=el('div',undefined,'nt-item');body.append(panel);
    let running=false,last='',qrNode=null,qrNotice=null,qrDeadline=0;
    const hideQR=()=>{clearTimeout(linkExpiryTimer);linkExpiryTimer=null;if(qrNode){qrNode.hidden=true;qrNode.style.display='none';}if(qrNotice)qrNotice.textContent='Обновляем QR-код…';};
    function schedule(){clearTimeout(linkTimer);if(active(g)&&mode==='link'&&!document.hidden)linkTimer=setTimeout(()=>void run('link_status'),1000);}
    function updateQR(remaining){
      clearTimeout(linkExpiryTimer);linkExpiryTimer=null;
      qrDeadline=performance.now()+Math.max(0,remaining);
      if(!qrNode||!qrNotice)return;
      function tick(){
        if(!active(g)||mode!=='link')return;
        const ms=qrDeadline-performance.now();
        if(document.hidden||ms<=0){hideQR();return;}
        qrNode.hidden=false;qrNode.style.display='block';qrNotice.textContent='QR действителен ещё '+Math.ceil(ms/1000)+' сек. При обновлении отсканируй новый код.';
        linkExpiryTimer=setTimeout(tick,Math.min(250,ms));
      }
      tick();
    }
    function draw(r,elapsed){
      if(r.state==='connected'){linkPending=false;hideQR();clearTimeout(linkTimer);void showList();return;}
      pendingNativePeer=null;
      window.NPMiniappNext?.updateChatUnread?.(nativeOwner,null);
      linkPending=r.state==='pending'||r.state==='refreshing';
      // Account for transport delay; never display a token near expiry.
      const ttl=r.state==='pending'&&Number.isFinite(r.ttl_ms)?Math.max(0,Math.min(300000,r.ttl_ms)-elapsed-3000):0;
      const state=r.state==='pending'&&ttl<=0?'refreshing':r.state;
      const signature=JSON.stringify([state,state==='pending'?r.qr:null]);
      if(signature===last){if(state==='pending')updateQR(ttl);if(linkPending||r.state==='pending_other_device')schedule();return;}
      last=signature;hideQR();panel.replaceChildren();qrNode=null;qrNotice=null;
      if(linkPending){
        panel.append(el('strong','Подтверди вход в официальном Telegram'),el('p','Открой Telegram на другом устройстве: Настройки → Устройства → Подключить устройство. Отсканируй QR-код только в своём аккаунте.'));
        if(state==='pending'){qrNode=renderQR(r.qr);panel.append(qrNode);}
        qrNotice=el('p','Обновляем QR-код…');panel.append(qrNotice,action('Обновить состояние',()=>run('link_status')),action('Отменить подключение',()=>run('link_cancel')));
        if(state==='pending')updateQR(ttl);
        schedule();return;
      }
      if(r.state==='pending_other_device'){panel.append(el('p','Подключение уже начато на другом твоём устройстве.'),action('Проверить состояние',()=>run('link_status')));schedule();return;}
      const reasons={two_factor:'Telegram требует дополнительный пароль двухэтапной проверки. Этот способ пока не поддерживается. Не отключай защиту.',wrong_account:'Подтверждён другой Telegram-аккаунт. Подключение отклонено.',expired:'Время подключения истекло. Начни подключение заново.',unavailable:'Не удалось завершить подключение к Telegram.',identity_unavailable:'Telegram принял QR, но не удалось проверить личность аккаунта. Повтори попытку.',session_storage_failed:'Telegram принял QR, но сервер не смог сохранить сессию.',session_attach_failed:'Telegram принял QR, но сервер не смог запустить сессию.'};
      if(reasons[r.state])panel.append(el('p',reasons[r.state]));
      panel.append(el('strong','Подключить личные чаты'),el('p','Для доступа к переписке создаётся отдельная Telegram-сессия на сервере NPCore. Другие пользователи не получат доступ к ней; администратор сервера с root-доступом технически может получить доступ к сессии. Не подключайся, если не доверяешь оператору сервера.'),el('p','Подключение можно отозвать здесь или в Telegram → Настройки → Устройства. SMS-код и пароль не запрашиваются.'));
      const consent=el('input');consent.type='checkbox';const label=el('label',' Я понимаю условия и разрешаю подключение моего аккаунта.');label.prepend(consent);
      const begin=action('Подключить Telegram',()=>run('link_begin',{confirm:true}));begin.disabled=true;consent.addEventListener('change',()=>{begin.disabled=!consent.checked;});
      panel.append(label,begin,action('Обновить состояние',()=>run('link_status')));
    }
    async function run(op,args={}){
      if(running||!active(g))return;
      running=true;clearTimeout(linkTimer);
      const controls=[...panel.querySelectorAll('button')];for(const b of controls)b.disabled=true;
      const started=performance.now();
      try{const r=await rpc(op,args);if(active(g)){status.textContent='';draw(r,performance.now()-started);}}
      catch(e){if(active(g)){hideQR();status.textContent=e.message;last='';panel.replaceChildren(action('Повторить проверку',()=>run('link_status')));}}
      finally{running=false;if(active(g)){for(const b of controls)if(b.isConnected)b.disabled=(b.textContent==='Подключить Telegram'&&!panel.querySelector('input')?.checked);if(last&&linkPending)schedule();}}
    }
    linkVisibility=()=>{if(!active(g))return;if(document.hidden){hideQR();clearTimeout(linkTimer);}else{hideQR();void run('link_status');}};
    status.textContent='Проверяем подключение…';await run('link_status');
  }
  const nativeRecording=/\bNPCoreAndroidNativeRecord\/1\b/.test(navigator.userAgent||'');
  function nativeRecordCommand(value){return prompt('NPCore:chat-record:v1',value);}
  function stopRecording(){
    const pending=recordRequest;recordRequest=null;
    if(pending?.nativeId)try{nativeRecordCommand('cancel:'+pending.nativeId);}catch(_){} 
    if(recording){const r=recording;recording=null;r.cancel=true;clearInterval(r.timer);try{if(r.rec.state!=='inactive')r.rec.stop();}catch(_){}r.stream.getTracks().forEach(t=>t.stop());}
    if(recordPanel){recordPanel.replaceChildren();recordPanel.hidden=true;}
    if(recordButton){setIcon(recordButton,'mic');recordButton.setAttribute('aria-label','Записать голосовое');recordButton.title='Записать голосовое';}
    if(videoButton){setIcon(videoButton,'camera');videoButton.setAttribute('aria-label','Записать видео');videoButton.title='Записать видео';}
    if(mode==='chat')resizeComposer();
  }
  function change(next){
    clearForumPreview();rememberPosition();clearTimeout(positionTimer);restoringPosition=false;cancelLocalUpload();clearDelivery();
    outgoingFailure=null;
    clearTimeout(linkTimer);linkTimer=null;clearTimeout(linkExpiryTimer);linkExpiryTimer=null;linkVisibility=null;
    stopGlobalSearch?.();stopGlobalSearch=null;cancelScopedReads();flushDrafts();epoch++;clearMedia();closeMenu();clearTimeout(olderTimer);clearTimeout(highlightTimer);mode=next;dialog.dataset.mode=next;peer=null;currentChat=null;
    body.replaceChildren();headerAvatar.replaceChildren();delete headerAvatar.dataset.avatarKey;delete headerAvatar.dataset.avatarVisible;clearAvatarTargets();body.className='nt-list nt-enter-'+(next==='chat'?'chat':'list');composer.replaceChildren();searchBar.replaceChildren();searchBar.hidden=true;status.textContent='';stopRecording();releaseLocalPreview();selectedFile=null;recordedKind=null;pendingSearch=false;windowed=false;
    back.hidden=next==='list';settings.hidden=next!=='list';findButton.hidden=next==='settings';menuButton.hidden=next!=='chat';close.hidden=next==='chat';
    headerAvatar.hidden=true;chatPresence=null;chatPresenceAt=0;chatActivity=null;activityUntil=0;subtitle.textContent='';delete subtitle.dataset.online;delete subtitle.dataset.activity;down.hidden=true;offlinePanel?.remove();offlinePanel=null;offlineButton=null;filterBar?.remove();filterBar=null;folderBar?.remove();folderBar=null;selection.clear();albumFiles=[];forceDocument=false;readInbox=null;searchIndex=-1;markdown=false;return epoch;
  }
  function closeMenu(){if(menu){menu.remove();menu=null;}}
  function openMenu(label,items){
    closeMenu();const overlay=el('div',undefined,'nt-overlay'),sheet=el('div',undefined,'nt-menu');sheet.setAttribute('role','dialog');sheet.setAttribute('aria-label',label);
    sheet.append(el('div',label,'nt-menu-head'));
    for(const item of items){const b=action(item.label,()=>{closeMenu();item.run();});if(item.danger)b.classList.add('nt-danger');sheet.append(b);}
    sheet.append(action('Отмена',closeMenu));overlay.append(sheet);overlay.addEventListener('click',e=>{if(e.target===overlay)closeMenu();});menu=overlay;dialog.append(overlay);
  }
  function toggleSearch(){
    if(!searchBox||mode==='settings')return;
    if(searchBar.hidden){searchBar.hidden=false;searchBox.focus();}
    else{searchBar.hidden=true;searchBox.value='';if(mode==='list'){listQuery='';drawChatRows();}else if(search||windowed){setChatSearch('');}}
  }
  function chatMenu(){
    if(mode!=='chat')return;
    openMenu(currentChat?.title||'Чат',[
      {label:'Поиск в переписке',run:()=>{searchBar.hidden=true;toggleSearch();}},
      {label:'Расширенный поиск',run:openAdvancedSearch},
      {label:'К первому непрочитанному',run:firstUnread},
      ...(chats8?[{label:'Закреплённые сообщения',run:openPinnedMessages},{label:'Информация о чате',run:openPeerProfile},...(!currentChat?.is_saved?[{label:'Пометить как непрочитанное',run:()=>markUnread(epoch,peer)}]:[])]:[]),
      {label:'Медиа, файлы и ссылки',run:openMediaLibrary},
      {label:'Добавить в папки',run:()=>openFolderManager(peer)},
      {label:'Уведомления чата',run:()=>openChatNotifications(currentChat)},
      {label:'Любимая реакция: '+comfort.favorite,run:favoriteMenu},
      {label:'Выделить сообщения',run:()=>{selection.clear();status.textContent='Выбери сообщения через меню каждого сообщения.';}},
      ...(selection.size?[{label:'Переслать выбранные ('+selection.size+')',run:()=>forwardMessage(null,[...selection])},{label:'Снять выделение',run:()=>{selection.clear();syncSelection();}}]:[]),
      {label:'Отложить отправку текста',run:scheduleText},
      {label:'Форматирование текста',run:formatMenu},
      {label:'Пометить как прочитанное',run:markOpenChatRead},
      {label:'Настройки Telegram',run:showSettings},
      {label:'Закрыть Telegram',run:()=>{rememberPosition();dialog.close();}}
    ]);
  }
  function active(gen){return dialog.open&&epoch===gen&&window.NPCoreAndroidUid===nativeOwner;}
  let chats8=false,activityTimer=null,activityRequest=null,chatActivity=null,activityUntil=0;
  let privacyAvailable=false,privacy={read_lock:false,hide_previews:false,notifications:'hidden'},outgoingIds=false;
  let outgoingFailure=null;
  const retryKeys=new Map(),retryCreated=new Map(),outgoingOps=new Set(['send','upload','album','schedule','forward','forward_many']);
  async function outgoingKey(op,p,args){
    if(!outgoingIds||!outgoingOps.has(op))return null;
    if(!window.crypto?.getRandomValues)throw Error('Для безопасной отправки обнови Android WebView.');
    const signature=JSON.stringify(args);
    // Exact, bounded, in-memory keys for text and metadata; no dependency on
    // SubtleCrypto/TextEncoder for ordinary sends. Large media retain SHA-256.
    let fingerprint;
    if(signature.length<=32768)fingerprint='text:'+signature;
    else{
      if(!window.crypto?.subtle||!window.TextEncoder)throw Error('Для безопасной отправки большого вложения обнови Android WebView.');
      const digest=await window.crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature));
      fingerprint='sha256:'+Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
    }
    const key=p+':'+op+':'+fingerprint;
    let id=retryKeys.get(key);
    if(id&&Date.now()-(retryCreated.get(key)||0)>=24*3600000)throw Error('Срок безопасного повтора истёк. Проверь историю; не отправляй дубликат.');
    if(!id){if(retryKeys.size>=32)throw Error('Слишком много неподтверждённых отправок. Проверь историю и перезапусти приложение.');id=Array.from(window.crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');retryKeys.set(key,id);retryCreated.set(key,Date.now());}
    return {key,id,created:retryCreated.get(key)};
  }
  let watchAvailable=false,watchController=null,watchRevision=null,watchGeneration=0,watchTimer=null,watchBackoff=1000,dirty=false,lastRefresh=0;
  function refreshLive(force=false){
    if(!dialog.open||document.hidden||window.NPCoreAndroidUid!==nativeOwner||offlineNow||Date.now()<retryAfter)return;
    if(viewer)return;
    if(force||Date.now()-lastRefresh>=60000)dirty=true;
    if(!dirty)return;
    if(mode==='list'&&listRequest===null){dirty=false;lastRefresh=Date.now();void refreshList();}
    else if((mode==='forum'||mode==='topic')&&forumState?.refresh){dirty=false;lastRefresh=Date.now();forumState.refresh();}
    else if(mode==='chat'&&!search&&!windowed&&!busy&&!editing&&!recording&&!selectedFile&&!preparingUpload){
      dirty=false;lastRefresh=Date.now();void history({replace:rows.size===0});
    }
  }
  function stopWatch(){watchGeneration++;clearTimeout(watchTimer);watchTimer=null;watchController?.abort();watchController=null;watchRevision=null;watchBackoff=1000;}
  function startWatch(){
    if(!watchAvailable||watchController||watchTimer!==null||!dialog.open||document.hidden||window.NPCoreAndroidUid!==nativeOwner||offlineNow)return;
    const g=watchGeneration;
    const run=async()=>{
      watchTimer=null;
      if(g!==watchGeneration||!dialog.open||document.hidden||window.NPCoreAndroidUid!==nativeOwner||offlineNow)return;
      const remaining=retryAfter-Date.now();if(remaining>0){watchTimer=setTimeout(run,remaining);return;}
      const controller=new AbortController();watchController=controller;
      let delay=750;
      try{
        const r=await rpc('watch',{since:watchRevision},controller.signal);
        if(g!==watchGeneration)return;
        if(typeof r.revision!=='string'||!/^[a-f0-9]{32}$/.test(r.revision))throw Error('Invalid revision');
        if(r.revision!==watchRevision){watchRevision=r.revision;dirty=true;}
        watchBackoff=1000;
        refreshLive();
      }catch(e){
        if(g!==watchGeneration)return;
        if(e.status===401||e.status===403){dialog.close();return;}
        dirty=true;
        delay=Math.max(watchBackoff,retryAfter-Date.now());watchBackoff=Math.min(30000,watchBackoff*2);
      }finally{
        if(watchController===controller)watchController=null;
        if(g===watchGeneration&&dialog.open&&!document.hidden)watchTimer=setTimeout(run,delay);
      }
    };
    void run();
  }
  let manualOfflineAvailable=false,offlinePending=false,offlinePanel=null,offlineButton=null,forumAvailable=false;
  async function lists(){const g=epoch,s=await rpc('list');if(active(g)){manualOfflineAvailable=s.manual_offline===true;forumAvailable=s.forum_topics===true;chats3=s.chats3===true;chats8=s.chats8===true;archived=new Set(chats3&&Array.isArray(s.archived)?s.archived:[]);watchAvailable=s.watch===true;outgoingIds=s.outgoing_ids===true;privacyAvailable=!!s.privacy;if(privacyAvailable)privacy=s.privacy;if(watchAvailable)startWatch();}const c=await rpc('catalog');return [s.selected,c.dialogs,c.owner===nativeOwner&&Object.prototype.hasOwnProperty.call(c,'self_presence')?c.self_presence:undefined];}
  function timeLabel(value,short=false){
    if(!value)return '';const d=new Date(value);if(!Number.isFinite(d.getTime()))return '';
    if(short&&d.toDateString()!==new Date().toDateString())return d.toLocaleDateString('ru-RU',{day:'numeric',month:'short'});
    return d.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
  }
  function presenceLabel(p,checkedAt){
    if(!p||typeof p!=='object')return '';
    if(offlineNow||connectionLost||Date.now()-checkedAt>90000)return 'Статус недоступен';
    if(p.kind==='online')return Number.isSafeInteger(p.expires_at)&&p.expires_at*1000>Date.now()?'в сети':'Статус обновляется';
    if(p.kind==='offline'&&Number.isSafeInteger(p.last_seen)&&p.last_seen>0&&p.last_seen*1000<=Date.now()){
      const d=new Date(p.last_seen*1000),now=new Date(),yesterday=new Date(now);
      yesterday.setDate(now.getDate()-1);
      const day=d.toDateString()===now.toDateString()?'сегодня':d.toDateString()===yesterday.toDateString()?'вчера':
        d.toLocaleDateString('ru-RU',{day:'numeric',month:'short',...(d.getFullYear()!==now.getFullYear()?{year:'numeric'}:{})});
      return 'был(а) '+day+' в '+timeLabel(d);
    }
    return ({recently:'был(а) недавно',last_week:'был(а) на этой неделе',last_month:'был(а) в этом месяце'})[p.kind]||'Статус недоступен';
  }
  function paintPresence(node,p,checkedAt,fallback=''){
    if(!node)return;
    const label=presenceLabel(p,checkedAt);
    const value=label||fallback;
    if(node.textContent!==value)node.textContent=value;
    node.dataset.online=String(label==='в сети');
    if(node.classList.contains('nt-presence'))node.hidden=!label;
  }
  let chatPresence=null,chatPresenceAt=0,selfPresence=undefined,selfPresenceAt=0;
  function paintSelfPresence(){
    if(mode!=='list')return;
    if(!active(epoch)||selfPresence===undefined){subtitle.textContent='Telegram';delete subtitle.dataset.online;return;}
    const label=presenceLabel(selfPresence,selfPresenceAt);
    const value=label==='в сети'?'Вы в сети':label.startsWith('был(а) ')?'Вы '+label.replace('был(а) ','были '):label==='Статус обновляется'?'Ваш статус обновляется':'Ваш статус недоступен';
    if(subtitle.textContent!==value)subtitle.textContent=value;
    subtitle.dataset.online=String(label==='в сети');
  }
  function applyChatPresence(r){
    if(Object.prototype.hasOwnProperty.call(r,'presence')){
      chatPresence=r.presence;chatPresenceAt=Date.now();
      paintChatHeader();
    }
  }
  function paintChatHeader(){
    if(!active(epoch)||mode!=='chat')return;
    const label=!offlineNow&&!connectionLost&&!document.hidden&&Date.now()<activityUntil?({typing:'печатает…',recording_audio:'записывает голосовое…',recording_video:'записывает видео…'})[chatActivity]:null;
    subtitle.dataset.activity=String(Boolean(label));
    if(label){if(subtitle.textContent!==label)subtitle.textContent=label;subtitle.dataset.online='false';}
    else paintPresence(subtitle,chatPresence,chatPresenceAt,'Telegram');
  }
  async function pollActivity(){
    paintChatHeader();
    if(!chats8||mode!=='chat'||!active(epoch)||document.hidden||offlineNow||connectionLost||currentChat?.is_saved||!/^\d+$/.test(peer||'')||activityRequest!==null)return;
    const g=epoch,p=peer,request={},started=Date.now();activityRequest=request;
    try{
      const r=await rpc('activity',{peer:p});
      if(!active(g)||mode!=='chat'||peer!==p||document.hidden)return;
      const a=r.activity;
      chatActivity=a&&['typing','recording_audio','recording_video'].includes(a.kind)?a.kind:null;
      activityUntil=chatActivity&&Number.isFinite(a.ttl_ms)?Date.now()+Math.max(0,Math.min(6000,a.ttl_ms)-(Date.now()-started)):0;
      paintChatHeader();
    }catch(_){if(active(g)&&peer===p){chatActivity=null;activityUntil=0;paintChatHeader();}}
    finally{if(activityRequest===request)activityRequest=null;}
  }
  function repaintPresence(){
    if(mode==='chat')paintChatHeader();
    if(mode==='list'){paintSelfPresence();for(const row of chatRows.values())paintPresence(row.node.querySelector('.nt-presence'),row.chat.presence,row.presenceAt);}
  }
  function drawChatRows(){
    for(const {node,chat} of chatRows.values())node.hidden=!visibleChat(chat);
  }
  function explainReadLock(){
    openMenu('Отметка прочтения отключена',[
      {label:'Открыть настройки конфиденциальности',run:()=>showSettings(true)}
    ]);
  }
  async function markOpenChatRead(){
    const g=epoch,p=peer;
    if(!active(g)||mode!=='chat'||listReadPending.has(p))return;
    if(privacy.read_lock){explainReadLock();return;}
    if(offlineNow){showConnection();status.textContent='Нет соединения. Чат не отмечен как прочитанный.';return;}
    listReadPending.add(p);
    status.textContent='Отмечаем чат как прочитанный…';
    try{
      const data=await rpc('catalog');
      if(!active(g)||peer!==p)return;
      const chat=(data.dialogs||[]).find(c=>c.peer_id===p);
      if(!chat)throw Error('Не удалось получить состояние чата.');
      if(!canMarkListRead(chat)){
        if(chat.unread===0){status.textContent='Непрочитанных сообщений нет.';return;}
        throw Error('Не удалось определить последнее сообщение.');
      }
      const result=await rpc('read',{peer:p,message_id:chat.last_id});
      if(result?.ok!==true)throw Error('Не удалось подтвердить отметку прочтения.');
      if(window.NPCoreAndroidUid!==nativeOwner)return;
      dirty=true;
      if(active(g)&&peer===p){
        if(!windowed&&!search&&!busy)await history();
        if(active(g)&&peer===p)status.textContent='Чат отмечен как прочитанный.';
      }
    }catch(e){if(active(g)&&peer===p)report(e);}
    finally{listReadPending.delete(p);}
  }
  const listReadPending=new Set();
  let listReadRefresh=null;
  function canMarkListRead(chat){
    return Boolean(chat&&!chat.unavailable&&!chat.is_saved&&validPeer(chat.peer_id)&&(chat.forum?forumAvailable:Number.isSafeInteger(chat.last_id)&&chat.last_id>0&&chat.last_id<=2147483647)&&((Number.isSafeInteger(chat.unread)&&chat.unread>0)||chat.unread_mark===true));
  }
  async function markUnread(g,p){
    if(!chats8||!active(g)||document.hidden||offlineNow||!validPeer(p)||listReadPending.has(p))return;
    if((mode==='chat'&&currentChat?.is_saved)||(mode==='list'&&chatRows.get(p)?.chat.is_saved))return;
    const wasChat=mode==='chat';
    listReadPending.add(p);status.textContent='Отмечаем чат как непрочитанный…';
    try{
      const r=await rpc('mark_unread',{peer:p,confirm:true});
      if(r?.ok!==true)throw Error('Не удалось подтвердить отметку.');
      if(!active(g))return;
      dirty=true;
      if(wasChat){if(peer!==p)return;await showList();}
      else if(mode==='list'){if(listRequest===g)listReadRefresh=g;else await refreshList(g);}
      if(dialog.open&&mode==='list'&&window.NPCoreAndroidUid===nativeOwner)status.textContent='Чат отмечен как непрочитанный.';
    }catch(e){if(active(g))report(e);}
    finally{listReadPending.delete(p);}
  }
  async function markListRead(g,p){
    if(!active(g)||mode!=='list'||document.hidden||listReadPending.has(p))return;
    if(privacy.read_lock){explainReadLock();return;}
    if(offlineNow){showConnection();status.textContent='Нет соединения. Чат не отмечен как прочитанный.';return;}
    const chat=chatRows.get(p)?.chat;
    if(!canMarkListRead(chat))return;
    const id=chat.last_id;
    if(chat.forum&&!confirm('Пометить прочитанными все темы этой группы в Telegram?'))return;
    listReadPending.add(p);status.textContent='Отмечаем чат как прочитанный…';
    try{
      const r=chat.forum?await forumCall(chat,'read_all',{confirm:true}):await rpc('read',{peer:p,message_id:id});
      if(r?.ok!==true&&!(chat.forum&&r?.partial===true))throw Error('Не удалось подтвердить отметку прочтения.');
      if(window.NPCoreAndroidUid!==nativeOwner)return;
      dirty=true;
      if(active(g)&&mode==='list'){
        if(listRequest===g)listReadRefresh=g;
        else await refreshList(g);
        if(active(g)&&mode==='list')status.textContent=chat.forum?(r.ok===true?'Темы отмечены прочитанными.':'Не все темы подтверждены. Проверь счётчики и повтори при необходимости.'):'Чат отмечен как прочитанный.';
      }else if(dialog.open&&mode==='list')refreshLive(true);
    }catch(e){if(active(g)&&mode==='list')report(e);}
    finally{listReadPending.delete(p);}
  }
  async function refreshList(gen=epoch){
    if(listRequest===gen||mode!=='list')return;listRequest=gen;
    try{
      if(!draftsLoaded)await restoreDrafts(gen);
      if(!active(gen)||mode!=='list')return;
      const started=Date.now();const [selected,catalog,own]=await lists();if(!active(gen)||mode!=='list')return;
      selfPresence=own;selfPresenceAt=started;paintSelfPresence();syncOfflineControl(gen);
      const chosen=new Set(selected.map(x=>x.peer_id));
      const unread=catalog.filter(c=>chosen.has(c.peer_id)&&!c.is_saved&&Number.isSafeInteger(c.unread)&&c.unread>0).reduce((sum,c)=>Math.min(Number.MAX_SAFE_INTEGER,sum+c.unread),0);
      window.NPMiniappNext?.updateChatUnread?.(nativeOwner,unread);
      const notify=new Map(selected.map(x=>[x.peer_id,x.notifications]));
      const ordered=[...catalog.filter(c=>chosen.has(c.peer_id)),...selected.filter(x=>!catalog.some(c=>c.peer_id===x.peer_id)).map(x=>({peer_id:x.peer_id,title:'Чат недоступен',unavailable:true}))].map(c=>({...c,notifications:notify.get(c.peer_id)})).sort(orderChats);
      const ids=new Set(ordered.map(c=>c.peer_id));
      for(const [id,v] of chatRows)if(!ids.has(id)){v.node.remove();chatRows.delete(id);for(const key of avatarCache.keys())if(key.startsWith(id+':'))avatarCache.delete(key);}
      let cursor=body.firstChild;
      for(const chat of ordered){
        const pinned=preferences.pins.includes(chat.peer_id);const {presence:ignoredPresence,...stableChat}=chat;const sig=JSON.stringify([stableChat,pinned,chats3,archived.has(chat.peer_id),privacy.hide_previews,privacy.hide_previews?'':drafts.get(chat.peer_id)||'']);let row=chatRows.get(chat.peer_id);
        if(!row||row.signature!==sig){
          const button=el('button',undefined,'nt-chat-row');button.type='button';button.disabled=Boolean(chat.unavailable);
          button.setAttribute('aria-label',chat.title+' · '+(chat.unread||0)+' непрочитанных'+(chat.unread_mark===true&&!(chat.unread>0)?' · отмечен непрочитанным':''));
          const main=el('div',undefined,'nt-chat-main'),preview=el('div',undefined,'nt-chat-preview');main.append(el('div',(pinned?'📌 ':'')+chat.title+(chat.notifications===false?' 🔕':''),'nt-chat-name'),el('div','','nt-presence'),preview);
          if(privacy.hide_previews)preview.textContent='Содержимое скрыто';
          else if(chat.forum)preview.textContent='Группа с топиками · открыть темы';
          else if(drafts.get(chat.peer_id)?.trim())preview.textContent='Черновик: '+drafts.get(chat.peer_id);
          else{if(chat.last_out){const check=el('span',undefined,'nt-check');drawReceipt(check,chat.last_read===true);check.style.verticalAlign='middle';preview.append(check,document.createTextNode(' Вы: '));}preview.append(document.createTextNode(chat.last_text||'Открыть переписку'));}
          const side=el('div',undefined,'nt-chat-side');side.append(el('div',timeLabel(chat.last_date,true),'nt-chat-time'));if(chat.unread>0)side.append(el('div',String(Math.min(chat.unread,999))+(chat.unread>999?'+':''),'nt-unread'));else if(chat.unread_mark===true){const dot=el('div','','nt-unread nt-unread-manual');dot.setAttribute('aria-label','Отмечен непрочитанным');side.append(dot);}
          const face=avatar(chat.title,chat.peer_id);button.append(face,main,side);let hold=null,suppress=false;
          const showActions=()=>{if(!active(gen)||mode!=='list'||!button.isConnected||chatRows.get(chat.peer_id)?.node!==button)return;suppress=true;openMenu(chat.title,[{label:pinned?'Открепить чат':'Закрепить чат',run:()=>setPin(chat.peer_id)},{label:'Открыть чат',run:()=>showChat(chatRows.get(chat.peer_id)?.chat||chat)},{label:'К непрочитанным',run:()=>showChat(chatRows.get(chat.peer_id)?.chat||chat,true)},...(canMarkListRead(chat)&&!listReadPending.has(chat.peer_id)?[{label:'Пометить как прочитанное',run:()=>markListRead(gen,chat.peer_id)}]:[]),...(chats8&&!chat.forum&&!chat.is_saved&&!chat.unavailable&&!chat.unread&&!chat.unread_mark&&!listReadPending.has(chat.peer_id)?[{label:'Пометить как непрочитанное',run:()=>markUnread(gen,chat.peer_id)}]:[]),{label:'Добавить в папки',run:()=>openFolderManager(chat.peer_id)},{label:'Уведомления чата',run:()=>openChatNotifications(chat)},...(chats3?[{label:archived.has(chat.peer_id)?'Вернуть из архива':'В архив NPCore',run:async()=>{try{await rpc('archive',{peer:chat.peer_id,enabled:!archived.has(chat.peer_id)});if(active(gen))await refreshList(gen);}catch(e){if(active(gen))report(e);}}}]:[])]);};
          button.oncontextmenu=e=>{e.preventDefault();clearTimeout(hold);showActions();};
          let holdX=0,holdY=0;
          button.addEventListener('pointerdown',e=>{if(e.button===0){suppress=false;holdX=e.clientX;holdY=e.clientY;clearTimeout(hold);hold=setTimeout(showActions,500);}});
          button.addEventListener('pointermove',e=>{if(Math.hypot(e.clientX-holdX,e.clientY-holdY)>12)clearTimeout(hold);});
          for(const event of ['pointerup','pointercancel','pointerleave'])button.addEventListener(event,()=>clearTimeout(hold));
          button.onclick=()=>{if(suppress){suppress=false;return;}showChat(chatRows.get(chat.peer_id)?.chat||chat);};
          if(row){if(cursor===row.node)cursor=button;row.node.replaceWith(button);}
          row={node:button,signature:sig,chat};chatRows.set(chat.peer_id,row);
          loadAvatar(face,chat);
        }
        row.chat=chat;row.presenceAt=Date.now();
        paintPresence(row.node.querySelector('.nt-presence'),chat.presence,row.presenceAt);
        if(row.node!==cursor)body.insertBefore(row.node,cursor);cursor=row.node.nextSibling;
      }
      body.querySelector('.nt-empty')?.remove();
      if(!ordered.length)body.append(el('p','Добавь нужные диалоги через настройки.','nt-empty nt-item'));
      for(const node of avatarObserved.keys())if(!node.isConnected){avatarObserver?.unobserve(node);avatarObserved.delete(node);}
      drawFolders();drawChatRows();status.textContent='';
    }catch(e){if(active(gen))report(e);}finally{
      if(listRequest===gen)listRequest=null;
      if(active(gen)&&mode==='list'&&pendingNativePeer)queueMicrotask(()=>void consumeNativePeer());
      if(listReadRefresh===gen){listReadRefresh=null;if(active(gen)&&mode==='list')void refreshList(gen);}
    }
  }
  function syncOfflineControl(gen){
    if(!active(gen)||mode!=='list')return;
    if(!manualOfflineAvailable){offlinePanel?.remove();offlinePanel=null;offlineButton=null;return;}
    if(offlinePanel){offlineButton.disabled=offlinePending;return;}
    const panel=el('div',undefined,'nt-row nt-offline-control'),note=el('span','','nt-meta');
    note.setAttribute('role','status');
    const button=action('Стать офлайн',async()=>{
      if(!active(gen)||mode!=='list'||offlinePending)return;
      if(!confirm('Перевести текущий аккаунт Telegram в офлайн? Другие активные сессии могут снова изменить статус.'))return;
      offlinePending=true;button.disabled=true;note.textContent='Отправляю команду…';
      try{
        const r=await rpc('set_offline',{confirm:true});
        if(!active(gen)||mode!=='list')return;
        if(r.ok!==true||r.owner!==nativeOwner)throw Error('Telegram не подтвердил команду.');
        note.textContent='Telegram подтвердил команду офлайн.';
        selfPresence=undefined;selfPresenceAt=0;paintSelfPresence();
        void refreshList(gen);
      }catch(e){if(active(gen))note.textContent='Не удалось подтвердить переход в офлайн. '+e.message;}
      finally{offlinePending=false;if(active(epoch)&&mode==='list')syncOfflineControl(epoch);}
    });
    button.disabled=offlinePending;panel.append(button,note);offlinePanel=panel;offlineButton=button;body.before(panel);
  }
  async function showList(){
    const gen=change('list');title.textContent='Чаты';manualOfflineAvailable=false;selfPresence=undefined;selfPresenceAt=0;subtitle.textContent='Telegram';listQuery='';chatRows=new Map();status.textContent='Загрузка…';
    searchBox=el('input');searchBox.className='nt-input';searchBox.type='search';searchBox.placeholder='Поиск чатов';
    searchBox.addEventListener('input',()=>{listQuery=searchBox.value;drawChatRows();});
    searchBar.append(searchBox,icon('close','Закрыть поиск',toggleSearch));
    filterBar=el('div',undefined,'nt-filters');
    const filters=[['all','Все'],['unread','Непрочитанные'],['private','Личные'],['group','Группы'],['channel','Каналы'],['saved','Избранное'],['archive','Архив']];
    for(const [key,label] of filters){const b=action(label,()=>{folderState.active=null;saveFolders();preferences.filter=key;savePreferences();syncFolderFilters();drawChatRows();});b.dataset.filter=key;b.setAttribute('aria-pressed',String(preferences.filter===key));filterBar.append(b);}
    folderBar=el('div',undefined,'nt-folder-filters');body.before(filterBar,folderBar);drawFolders();
    await restoreDrafts(gen);if(active(gen))await refreshList(gen);
    if(active(gen)&&chats3)filterBar.append(action('Поиск сообщений',showGlobalSearch));
    if(active(gen))void consumeNativePeer();

  }
  async function showGlobalSearch(){
    if(!chats3)return;
    const gen=change('global');title.textContent='Поиск по чатам';subtitle.textContent='Все выбранные чаты, включая архив';
    findButton.hidden=true;
    const field=el('input');field.type='search';field.className='nt-input';field.maxLength=256;field.placeholder='Текст сообщения';
    const resultBox=el('div'), controls=el('div',undefined,'nt-item'),resultNodes=new Map();
    let candidates=[],cursor=0,query='',running=false,paused=false,results=[],failed=0,capped=0,missing=0,visible=100,controller=null;
    stopGlobalSearch=()=>{paused=true;controller?.abort();};
    const start=action('Найти',()=>run(true)),pause=action('Остановить',()=>{paused=true;controller?.abort();});
    const moreSearch=action('Продолжить поиск',()=>run(false)),moreResults=action('Показать ещё результаты',()=>{visible+=100;draw();});
    pause.hidden=true;moreSearch.hidden=true;moreResults.hidden=true;
    controls.append(field,start,pause,moreSearch);body.append(controls,resultBox,moreResults);
    field.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();run(true);}});
    function draw(){
      const wanted=new Set(),shown=results.slice(0,visible);
      let cursorNode=resultBox.firstChild;
      for(const row of shown){
        const chat=candidates.find(c=>c.peer_id===row.peer_id);
        if(!chat)continue;
        const key=row.peer_id+':'+row.id;wanted.add(key);
        let b=resultNodes.get(key);
        if(!b){b=action('',()=>showChat(chat,false,row.id));b.classList.add('nt-item');
          b.append(el('strong',chat.title),el('span',row.text||'Вложение'),el('span',timeLabel(row.date,true),'nt-meta'));resultNodes.set(key,b);}
        if(b!==cursorNode)resultBox.insertBefore(b,cursorNode);cursorNode=b.nextSibling;
      }
      for(const [key,node] of resultNodes)if(!wanted.has(key)){node.remove();resultNodes.delete(key);}
      moreResults.hidden=visible>=results.length;
    }
    function summary(){
      status.textContent='Проверено '+cursor+' / '+candidates.length+' · найдено '+results.length+(failed+missing?' · недоступно чатов: '+(failed+missing):'')+(capped?' · в '+capped+' чатах показано до 10 последних совпадений':'');
    }
    async function run(reset){
      if(running||!active(gen)||document.hidden)return;
      if(reset){query=field.value.trim();if(!query)return;cursor=0;results=[];failed=0;capped=0;missing=0;visible=100;resultNodes.clear();resultBox.replaceChildren();}
      running=true;paused=false;start.disabled=true;moreSearch.hidden=true;pause.hidden=false;field.disabled=true;
      try{
        if(reset){const [chosen,catalog]=await lists();if(!active(gen))return;const ids=new Set(chosen.map(x=>x.peer_id));candidates=catalog.filter(c=>ids.has(c.peer_id));missing=ids.size-candidates.length;}
        while(cursor<candidates.length&&!paused&&active(gen)&&!document.hidden){
          const batch=candidates.slice(cursor,cursor+5);
          controller=new AbortController();
          const r=await rpc('search_selected',{query,peers:batch.map(c=>c.peer_id)},controller.signal);
          if(!active(gen)||paused||document.hidden)return;
          cursor+=batch.length;failed+=(r.failed||[]).length;capped+=(r.capped||[]).length;
          const allowed=new Set(batch.map(c=>c.peer_id));
          results.push(...(r.matches||[]).filter(m=>allowed.has(m.peer_id)&&Number.isSafeInteger(m.id)));
          results.sort((a,b)=>(Date.parse(b.date)||0)-(Date.parse(a.date)||0));draw();summary();
          if(cursor<candidates.length)await new Promise(resolve=>setTimeout(resolve,300));
        }
        summary();
      }catch(e){if(active(gen)&&!paused)report(e);}
      finally{controller=null;running=false;if(active(gen)){start.disabled=false;pause.hidden=true;moreSearch.hidden=cursor>=candidates.length;field.disabled=false;if(paused)summary();}}
    }
    field.focus();
  }
  function privacyPanel(gen){
    const panel=el('div',undefined,'nt-item');panel.append(el('strong','Конфиденциальность NPCore'));
    const controls=[];
    const toggle=(label,key)=>{
      const lab=el('label',label),cb=el('input');cb.type='checkbox';cb.checked=privacy[key];lab.prepend(cb);panel.append(lab);controls.push(cb);
      cb.addEventListener('change',()=>save({...privacy,[key]:cb.checked}));
      return cb;
    };
    const read=toggle(' Не отправлять отметки о прочтении','read_lock'),preview=toggle(' Скрывать текст сообщений в списке чатов','hide_previews');
    panel.append(el('div','Открытие переписки не отправляет отметок. Этот переключатель дополнительно запрещает ручное прочтение.','nt-meta'),el('div','Статус «печатает…» не передаётся NPCore.','nt-meta'));
    read.dataset.readLock='true';
    const lab=el('label','Уведомления Telegram на всех устройствах NPCore'),select=el('select');select.className='nt-input';
    for(const [key,label] of [['hidden','Разрешить (по умолчанию без текста)'],['none','Отключить']]){const opt=el('option',label);opt.value=key;select.append(opt);}
    select.value=privacy.notifications;select.addEventListener('change',()=>save({...privacy,notifications:select.value}));lab.append(select);if(!userChats||userNotify){panel.append(lab);controls.push(select);}
    async function save(next){
      for(const control of controls)control.disabled=true;
      try{const r=await rpc('set_privacy',next);if(!active(gen))return;privacy=r;status.textContent='Настройки конфиденциальности сохранены.';}
      catch(e){if(active(gen))report(e);}
      finally{if(active(gen)){read.checked=privacy.read_lock;preview.checked=privacy.hide_previews;select.value=privacy.notifications;for(const control of controls)control.disabled=false;}}
    }
    if(/\bNPCoreAndroidPrivacy\/1\b/.test(navigator.userAgent||''))panel.append(action('Блокировка приложения и защита экрана',()=>{try{if(prompt('NPCore:privacy:v1','settings')!=='ok')status.textContent='Не удалось открыть настройки устройства.';}catch(_){status.textContent='Настройки устройства недоступны.';}}));
    else if(!userChats)panel.append(el('div','Блокировка приложения и настройки превью уведомлений доступны начиная с NPCore 0.2.16.','nt-meta'));
    return panel;
  }
  async function showSettings(focusReadLock=false){
    const gen=change('settings');title.textContent='Настройки Telegram';status.textContent='Загрузка…';
    try{const [selected,catalog]=await lists();if(!active(gen))return;
      const map=new Map(selected.map(x=>[x.peer_id,x]));
      const find=el('input');find.className='nt-input';find.placeholder='Найти чат';find.type='search';
      const list=el('div');
      function draw(){
        list.replaceChildren();const q=find.value.toLocaleLowerCase();
        const all=[...catalog,...selected.filter(s=>!catalog.some(c=>c.peer_id===s.peer_id)).map(s=>({peer_id:s.peer_id,title:'Недоступный чат '+s.peer_id}))];
        for(const c of all.filter(x=>x.title.toLocaleLowerCase().includes(q))){
          const row=el('div',undefined,'nt-item'), chosen=map.get(c.peer_id);row.append(el('strong',c.title));
          const controls=el('div',undefined,'nt-row');
          controls.append(action(chosen?'Убрать':'Добавить',async ev=>{
            const b=ev.currentTarget;b.disabled=true;
            try{await rpc(chosen?'remove':'add',{peer:c.peer_id});if(!active(gen))return;
              if(chosen){map.delete(c.peer_id);forgetFolderPeer(c.peer_id);delete comfort.positions[c.peer_id];saveComfort();drafts.delete(c.peer_id);draftPending.delete(c.peer_id);preferences.pins=preferences.pins.filter(x=>x!==c.peer_id);savePreferences();}else map.set(c.peer_id,{peer_id:c.peer_id,notifications:true});draw();
            }catch(e){if(active(gen)){report(e);b.disabled=false;}}
          }));
          if(chosen&&(!userChats||userNotify)){const lab=el('label',' Уведомления');const cb=el('input');cb.type='checkbox';cb.checked=chosen.notifications;lab.prepend(cb);controls.append(lab);
            cb.addEventListener('change',async()=>{cb.disabled=true;const wanted=cb.checked;try{await rpc('notifications',{peer:c.peer_id,enabled:wanted});chosen.notifications=wanted;}catch(e){cb.checked=!wanted;report(e);}finally{cb.disabled=false;}});
          }
          row.append(controls);list.append(row);
        }
      }
      find.addEventListener('input',draw);
      const native=el('div',undefined,'nt-row');
      if(userNotify||/\bNPCoreAndroidTelegram\/1\b/.test(navigator.userAgent)){
        native.append(action('Включить фоновые уведомления',()=>{const result=prompt('NPCore:telegram-notify:v1','on');status.textContent=result==='ok'?'Фоновая проверка включена (обычно от 15 минут).':result==='permission'?'Подтверди разрешение Android.':'Разреши уведомления в настройках Android.';}),
        action('Выключить фоновые уведомления',()=>{prompt('NPCore:telegram-notify:v1','off');status.textContent='Фоновые уведомления выключены.';}));
      }else if(!userChats)native.append(el('p','Для фоновых уведомлений требуется новая версия APK.'));
      if(userChats)native.append(el('p',userNotify?'Фоновые уведомления не содержат имён или текста; Android проверяет их периодически.':'Для фоновых уведомлений требуется NPCore User 1.0.4.'),action('Отключить Telegram',async()=>{if(!confirm('Отозвать серверную Telegram-сессию NPCore на всех своих устройствах?'))return;try{await rpc('link_disconnect',{confirm:true});if(active(gen)){if(userNotify)try{prompt('NPCore:telegram-notify:v1','off');}catch(_){}drafts.clear();draftPending.clear();retryKeys.clear();retryCreated.clear();comfort.positions={};saveComfort();folderState={items:[],active:null};saveFolders();void showUserLink();}}catch(e){if(active(gen))report(e);}}));
      if(privacyAvailable)body.append(privacyPanel(gen));body.append(native,find,list);draw();status.textContent='Убрать чат из NPCore — не значит удалить его в Telegram.';
      if(focusReadLock===true){const read=body.querySelector('[data-read-lock]');if(read){read.focus();read.scrollIntoView?.({block:'center'});status.textContent='Чтобы разрешить ручное прочтение, отключи запрет отметок.';}else{status.textContent='Настройки отметок недоступны. Проверь подключение Telegram.';}}
    }catch(e){if(active(gen))report(e);}
  }
  let input, context, messages, more, file;
  function snippet(m){return String(m?.text||m?.attachment?.name||(m?.media?'Вложение':'Сообщение')).slice(0,240);}
  function author(m){return m?.out?'Вы':m?.sender_name||currentChat?.title||'Собеседник';}
  function quoteView(m,label,fn){
    const q=el('button',undefined,'nt-quote');q.type='button';q.append(el('b',label||author(m)),el('span',snippet(m)));if(fn)q.onclick=fn;return q;
  }
  function clearContext(){
    markdown=false;if(editing)input.value=drafts.get(peer)||'';reply=null;editing=null;refreshContext();resizeComposer();
  }
  function refreshContext(){
    if(!context)return;context.replaceChildren();context.hidden=!editing&&!reply;
    if(context.hidden)return;
    const m=rows.get(editing||reply)?.message;context.append(quoteView(m,editing?'Редактирование':author(m),()=>jumpTo(editing||reply)),icon('close','Отменить ответ или правку',clearContext));
  }
  function highlight(n){
    n.scrollIntoView?.({block:'center',behavior:'smooth'});n.classList.add('nt-highlight');
    clearTimeout(highlightTimer);highlightTimer=setTimeout(()=>n.classList.remove('nt-highlight'),1600);
  }
  async function jumpTo(id){
    if(mode!=='chat'||!Number.isSafeInteger(id)||id<1||id>2147483647)return;
    const n=rows.get(id)?.node;if(n){highlight(n);return;}
    if(busy||preparingUpload){status.textContent='Дождись завершения текущего запроса.';return;}
    const g=epoch,p=peer;busy=true;resizeComposer();
    try{
      const r=await rpc('history',{peer:p,limit:30,offset:id===2147483647?0:id+1});
      if(!active(g))return;
      if(!r.messages.some(m=>m.id===id)){status.textContent='Сообщение удалено или недоступно.';return;}
      windowed=true;search='';searchBar.hidden=true;if(searchBox)searchBox.value='';
      oldest=Math.min(...r.messages.map(m=>m.id));more.hidden=r.messages.length<30;
      if(Number.isSafeInteger(r.read_outbox_max_id))readOutbox=r.read_outbox_max_id;
      if(Number.isSafeInteger(r.read_inbox_max_id))readInbox=r.read_inbox_max_id;
      applyChatPresence(r);
      mergeMessages(r.messages,true);const target=rows.get(id)?.node;if(target)highlight(target);syncDown();
    }catch(e){if(active(g))report(e);}finally{busy=false;if(mode==='chat'){resizeComposer();if(pendingSearch){pendingSearch=false;history({replace:true});}else if(epoch!==g&&!rows.size)history({replace:true});}}
  }
  function selectReply(m){
    if(editing)input.value=drafts.get(peer)||'';editing=null;reply=m.id;refreshContext();resizeComposer();input.focus();
  }
  function selectEdit(m){
    markdown=false;if(!editing)drafts.set(peer,input.value);editing=m.id;reply=null;clearFile();input.value=m.text||'';refreshContext();resizeComposer();input.focus();
  }
  function syncSelection(){for(const [id,v] of rows)v.node.classList.toggle('nt-selected',selection.has(id));status.textContent=selection.size?'Выбрано: '+selection.size:'';}
  async function firstUnread(){
    if(mode!=='chat'||busy||preparingUpload)return;
    const g=epoch,p=peer;let id=null;busy=true;resizeComposer();
    try{const r=await rpc('first_unread',{peer:p});if(active(g))id=r.message_id;}catch(e){if(active(g))report(e);return;}finally{busy=false;if(mode==='chat')resizeComposer();}
    if(!active(g))return;if(Number.isSafeInteger(id))await jumpTo(id);else status.textContent='Непрочитанные сообщения не найдены.';
  }
  function formatMenu(){if(mode!=='chat'||recording||busy||selectedFile)return;openMenu('Форматирование Markdown',[['Жирный','**'],['Курсив','__'],['Моноширинный','`']].map(([label,mark])=>({label,run:()=>{const a=input.selectionStart,b=input.selectionEnd;if(a===b){status.textContent='Сначала выдели текст в поле сообщения.';return;}input.setRangeText(mark+input.value.slice(a,b)+mark,a,b,'end');markdown=true;input.dispatchEvent(new Event('input'));input.focus();status.textContent='Markdown включён для следующей отправки.';}})).concat([{label:'Выключить Markdown',run:()=>{markdown=false;status.textContent='Обычный текст';}}]));}
  function scheduleText(){
    if(mode!=='chat'||busy||editing||selectedFile||markdown||reply||!input.value.trim()){status.textContent='Введи обычный текст без вложения, ответа и форматирования.';return;}
    const g=epoch,p=peer,value=input.value,version=draftVersions.get(p)||0;const field=el('input');field.type='datetime-local';field.className='nt-input';field.setAttribute('aria-label','Дата и время отправки');
    openMenu('Отложенная отправка',[{label:'Запланировать',run:async()=>{const at=Math.floor(new Date(field.value).getTime()/1000);if(!active(g)||!Number.isSafeInteger(at)||at<Date.now()/1000+60){status.textContent='Выбери время минимум через минуту.';return;}if(!confirm('Отправить текст в Telegram в '+new Date(at*1000).toLocaleString('ru-RU')+'?'))return;await mutate('schedule',{text:value,at,confirm:true},()=>{clearSentDraft(p,version,value);if(active(g)){resizeComposer();status.textContent='Сообщение запланировано в Telegram';}});}}]);menu.querySelector('.nt-menu').insertBefore(field,menu.querySelector('.nt-menu button'));
  }
  async function reactTo(m,emoji){
    if(mode!=='chat'||busy||preparingUpload||recording||recordRequest||!rows.has(m.id)||window.NPCoreAndroidUid!==nativeOwner)return;
    const g=epoch;const current=rows.get(m.id).message;
    const chosen=emoji&&current.reactions?.some(r=>r.chosen&&r.emoji===emoji)?'':emoji;
    const ok=await mutate('react',{message_id:m.id,emoji:chosen});
    if(ok&&active(g)&&emoji){comfort.recent=[emoji,...comfort.recent.filter(x=>x!==emoji)].slice(0,6);saveComfort();}
  }
  function favoriteMenu(){
    const g=epoch;openMenu('Любимая реакция',reactions4.map(emoji=>({label:emoji,run:()=>{if(active(g)){comfort.favorite=emoji;saveComfort();status.textContent='Любимая реакция: '+emoji;}}})));
    arrangeReactionGrid();
  }
  function arrangeReactionGrid(){
    const sheet=menu?.querySelector('.nt-menu');if(!sheet)return;
    const grid=el('div',undefined,'nt-reaction-grid');
    const choices=[...sheet.querySelectorAll('button')].filter(b=>reactions4.includes(b.textContent));
    if(choices.length){sheet.insertBefore(grid,choices[0]);grid.append(...choices);}
  }
  function emojiMenu(m){
    const ordered=[...new Set([comfort.favorite,...comfort.recent,...reactions4])];
    openMenu('Реакция',ordered.map(emoji=>({label:emoji,run:()=>reactTo(m,emoji)})).concat([{label:'Убрать реакцию',run:()=>reactTo(m,'')},{label:'Выбрать любимую реакцию',run:favoriteMenu}]));
    arrangeReactionGrid();
  }
  function userDraft(kind,source){
    if(!userChats||document.hidden||document.querySelector('.modal-overlay.show,.workspace-sheet,#workspace-sheet,#records-sheet,dialog[open],#attach-lightbox')||typeof showTab!=='function')return false;
    const tabs={todo:'todos',note:'notes',reminder:'reminders'};
    if(!tabs[kind])return false;
    showTab(tabs[kind]);if(document.body.dataset.npView!==tabs[kind])return false;
    if(kind==='reminder'){
      if(typeof openCreateModal!=='function')return false;
      openCreateModal();
      const f=document.getElementById('rem-text');
      if(!f||!document.getElementById('modal-overlay')?.classList.contains('show'))return false;
      f.value=f.value?f.value+'\n'+source:source;f.dispatchEvent(new Event('input',{bubbles:true}));return true;
    }
    if(typeof window.qcOpen!=='function')return false;
    window.qcOpen(kind);
    const f=document.getElementById('qc-text');
    if(!f||!document.getElementById('qc-overlay')?.classList.contains('show')||window._qcMode!==kind||window._qcEditNoteId||window._qcEditTodoId)return false;
    f.value=f.value?f.value+'\n'+source:source;f.dispatchEvent(new Event('input',{bubbles:true}));window._qcCaptureDraft?.();return true;
  }
  function createFromMessage(m,kind){
    if((!userChats&&!window.NPCoreNativeQuick)||!m.text||!currentChat)return;
    if(busy||editing||recording||selectedFile||preparingUpload||albumFiles.length){status.textContent='Заверши текущую отправку или редактирование.';return;}
    if(document.querySelector('.modal-overlay.show,.workspace-sheet,#workspace-sheet,#records-sheet,#attach-lightbox')){status.textContent='Сначала закрой открытую форму NPCore.';return;}
    const source=String(m.text).slice(0,15000)+'\n\nTelegram · '+String(currentChat.title).slice(0,256)+(m.date?' · '+new Date(m.date).toLocaleString('ru-RU'):'');
    dialog.addEventListener('close',()=>{try{const q=window.NPCoreNativeQuick;const ok=userChats?userDraft(kind,source):q.begin({mode:kind,text:source,files:[]})&&q.finish();if(!ok&&typeof toast==='function')toast('Не удалось открыть форму NPCore');}catch(_){}},{once:true});
    dialog.close();
  }
  async function transcribe(m){
    if(!confirm('Расшифровать голосовое средствами Telegram? Возможны ограничения тарифа Telegram.'))return;
    const g=epoch,p=peer;status.textContent='Расшифровка Telegram…';
    try{
      const r=await rpc('transcribe',{peer:p,message_id:m.id,confirm:true});
      if(!active(g))return;
      const node=rows.get(m.id)?.node;if(!node)return;
      node.querySelector('.nt-transcript')?.remove();
      const section=el('div',undefined,'nt-transcript nt-item');
      section.append(el('strong',r.pending?'Расшифровка ещё выполняется':'Расшифровка'),el('div',String(r.text||''),'nt-text'));
      if(r.pending)section.append(action('Проверить готовность',()=>transcribe(m)));
      else if(r.text)section.append(action('Копировать расшифровку',async()=>{try{await navigator.clipboard.writeText(r.text);status.textContent='Текст скопирован';}catch(_){status.textContent='Не удалось скопировать';}}));
      node.append(section);status.textContent=r.pending?'Telegram обрабатывает голосовое.':'Расшифровка получена.';
    }catch(e){if(active(g))status.textContent='Расшифровка недоступна: проверь ограничения Telegram и повтори позже.';}
  }
  function messageMenu(m){
    if(mode!=='chat')return;
    const items=[{label:'Ответить',run:()=>selectReply(m)},{label:'Реакция',run:()=>emojiMenu(m)},{label:m.pinned?'Открепить сообщение':'Закрепить сообщение',run:()=>{if(confirm((m.pinned?'Открепить':'Закрепить')+' сообщение в Telegram?'))mutate('pin',{message_id:m.id,enabled:!m.pinned,confirm:true});}},{label:selection.has(m.id)?'Снять выделение':'Выделить',run:()=>{if(selection.has(m.id))selection.delete(m.id);else if(selection.size<30)selection.add(m.id);syncSelection();}}];
    if(m.text)items.push({label:'Копировать текст',run:async()=>{try{await navigator.clipboard.writeText(m.text);status.textContent='Текст скопирован';}catch(_){status.textContent='Не удалось скопировать текст';}}});
    if(chats3&&m.voice)items.push({label:'Расшифровать голосовое',run:()=>transcribe(m)});
    if(chats3&&m.text&&(userChats||window.NPCoreNativeQuick))items.push(...[['todo','Создать задачу'],['note','Создать заметку'],['reminder','Создать напоминание']].map(([kind,label])=>({label,run:()=>createFromMessage(m,kind)})));
    items.push({label:'Переслать',run:()=>forwardMessage(m)});
    if(m.out&&m.text&&!m.media)items.push({label:'Изменить',run:()=>selectEdit(m)});
    if(m.out)items.push({label:'Удалить',danger:true,run:async()=>{if(confirm('Удалить это сообщение в Telegram у всех?'))await mutate('delete',{message_id:m.id,confirm:true});}});
    openMenu(snippet(m),items);
  }
  async function forwardMessage(m,ids=null){
    if(mode!=='chat'||busy)return;
    const g=epoch,p=peer;
    try{
      const [selected,catalog]=await lists();if(!active(g)||mode!=='chat'||peer!==p)return;
      const chosen=new Set(selected.map(x=>x.peer_id));
      const targets=catalog.filter(x=>chosen.has(x.peer_id));
      if(!targets.length){status.textContent='Нет выбранных чатов для пересылки.';return;}
      openMenu('Переслать в выбранный чат',targets.map(chat=>({label:chat.title,run:async()=>{
        if(!active(g)||peer!==p||!confirm('Переслать сообщение в «'+chat.title+'»?'))return;
        if(await mutate(ids?'forward_many':'forward',{...(ids?{message_ids:ids}:{message_id:m.id}),target_peer:chat.peer_id,confirm:true})&&active(g)){selection.clear();syncSelection();status.textContent=ids?'Сообщения пересланы':'Сообщение переслано';}
      }})));
    }catch(e){if(active(g))report(e);}
  }
  function bindMessageActions(n,m){
    const g=epoch;let start=null,longTimer=null,tapTimer=null,suppress=0,lastTap=null,hint=null;
    const valid=()=>active(g)&&mode==='chat'&&n.isConnected&&rows.get(m.id)?.node===n&&!selection.size&&!recording&&!recordRequest;
    const interactive=e=>Boolean(e.target.closest('button,a,img,video,audio,input,textarea'));
    const clear=()=>{clearTimeout(longTimer);longTimer=null;};
    const clearTap=()=>{clearTimeout(tapTimer);tapTimer=null;lastTap=null;};
    const resetSwipe=()=>{n.classList.remove('nt-swiping');n.style.transform='';hint?.remove();hint=null;};
    n.addEventListener('pointerdown',e=>{
      if(interactive(e)||e.button!==0||!valid())return;
      start={x:e.clientX,y:e.clientY,id:e.pointerId,touch:e.pointerType==='touch'||e.pointerType==='pen',axis:null};
      clear();longTimer=setTimeout(()=>{if(start&&valid()){clearTap();suppress=Date.now()+700;resetSwipe();messageMenu(m);start=null;}},480);
    });
    n.addEventListener('pointermove',e=>{
      if(!start||e.pointerId!==start.id)return;
      const dx=e.clientX-start.x,dy=e.clientY-start.y;
      if(Math.abs(dx)>9||Math.abs(dy)>9)clear();
      if(!start.axis&&(Math.abs(dx)>12||Math.abs(dy)>12))start.axis=dx>0&&Math.abs(dx)>Math.abs(dy)*1.5?'right':'other';
      if(start.axis==='right'){
        if(!hint){hint=el('span','↩','nt-swipe-hint');n.append(hint);}
        n.classList.add('nt-swiping');n.style.transform='translateX('+Math.min(76,Math.max(0,dx))+'px)';
        hint.style.opacity=String(Math.min(1,dx/64));
      }
    });
    n.addEventListener('pointerup',e=>{
      if(start&&e.pointerId===start.id){
        const dx=e.clientX-start.x,dy=e.clientY-start.y,touch=start.touch;
        if(valid()&&dx>=64&&Math.abs(dy)<35&&dx>Math.abs(dy)*1.5){
          clearTap();suppress=Date.now()+700;selectReply(m);
        }else if(Math.abs(dx)>12||Math.abs(dy)>12){clearTap();suppress=Date.now()+400;}
        else if(touch&&valid()){
          suppress=Date.now()+700;
          if(lastTap&&Date.now()-lastTap.at<=320&&Math.abs(e.clientX-lastTap.x)<28&&Math.abs(e.clientY-lastTap.y)<28){
            clearTap();void reactTo(m,comfort.favorite);
          }else{
            clearTap();lastTap={at:Date.now(),x:e.clientX,y:e.clientY};
            tapTimer=setTimeout(()=>{clearTap();if(valid()&&!String(window.getSelection?.()||''))messageMenu(m);},330);
          }
        }
      }
      start=null;clear();resetSwipe();
    });
    n.addEventListener('pointercancel',()=>{start=null;clear();clearTap();resetSwipe();suppress=Date.now()+400;});
    n.addEventListener('pointerleave',()=>{start=null;clear();resetSwipe();});
    n.addEventListener('contextmenu',e=>{if(interactive(e)||!valid())return;e.preventDefault();clear();clearTap();start=null;resetSwipe();suppress=Date.now()+700;messageMenu(m);});
    n.addEventListener('click',e=>{if(interactive(e)||Date.now()<suppress||String(window.getSelection?.()||'')||!active(g))return;messageMenu(m);});
    n.tabIndex=0;n.setAttribute('aria-label','Сообщение: '+snippet(m));
    n.addEventListener('keydown',e=>{if(e.target===n&&active(g)&&(e.key==='Enter'||e.key==='ContextMenu'||(e.shiftKey&&e.key==='F10'))){e.preventDefault();messageMenu(m);}});
  }
  const mediaEntries=new Map();
  let mediaQueue=Promise.resolve(),viewer=null,mediaBytes=0;
  let viewerCleanup=null;
  function closeViewer(){if(!viewer)return;const cleanup=viewerCleanup;viewerCleanup=null;const old=viewer;viewer=null;cleanup?.();old.remove();if(old.classList.contains('nt-chat-notifications')&&mode==='list'&&dialog.open&&window.NPCoreAndroidUid===nativeOwner){dirty=true;queueMicrotask(()=>refreshLive());}}
  function openViewer(url,name,state){closeViewer();if(state.dead||!url)return;state.used=++mediaSequence;const overlay=el('div',undefined,'nt-viewer');overlay.setAttribute('role','dialog');overlay.setAttribute('aria-label','Просмотр изображения');const img=el('img');img.src=url;img.alt=name;const nav=el('div',undefined,'nt-row');const gallery=[...rows.values()].sort((a,b)=>a.message.id-b.message.id).map(v=>({node:v.node,state:mediaEntries.get(v.node)})).filter(({node,state:x})=>x&&!x.dead&&(x.url||x.thumb)&&node.querySelector('.nt-attachment img')).map(x=>x.state);const index=gallery.indexOf(state);const step=d=>{const v=gallery[index+d];if(v)openViewer(v.url||v.thumb,v.name,v);};if(index>0)nav.append(action('←',()=>step(-1)));nav.append(action('Закрыть фото',closeViewer));if(index>=0&&index<gallery.length-1)nav.append(action('→',()=>step(1)));overlay.append(nav,img);viewer=overlay;dialog.append(overlay);}
  function releaseSlot(state,key){if(state[key]){URL.revokeObjectURL(state[key]);mediaBytes-=state[key+'Bytes']||0;state[key]=null;state[key+'Bytes']=0;}}
  let mediaSequence=0;
  function allocate(state,key,data,type){
    if(mediaBytes+data.byteLength>MEDIA_BUDGET){
      const bounds=body.getBoundingClientRect();
      const candidates=[...mediaEntries.entries()].filter(([node,v])=>{
        if(v===state||v.dead||v.loading||v.thumbLoading||(!v.url&&!v.thumb)||!v.evict)return false;
        if(viewer&&[v.url,v.thumb].includes(viewer.querySelector('img')?.src))return false;
        if([...node.querySelectorAll('audio,video')].some(m=>!m.paused&&!m.ended))return false;
        const rect=node.getBoundingClientRect();
        return bounds.height>0&&(rect.bottom<=bounds.top-100||rect.top>=bounds.bottom+100);
      }).sort((a,b)=>(a[1].used||0)-(b[1].used||0));
      for(const [,v] of candidates){if(mediaBytes+data.byteLength<=MEDIA_BUDGET)break;v.evict();}
    }
    if(mediaBytes+data.byteLength>MEDIA_BUDGET)throw Error('Лимит просмотра достигнут. Останови воспроизведение или прокрути историю.');
    const url=URL.createObjectURL(new Blob([data],{type}));state[key]=url;state[key+'Bytes']=data.byteLength;mediaBytes+=data.byteLength;state.used=++mediaSequence;return url;
  }
  const downloadUrls=new Map();let downloadBytes=0;
  function releaseDownload(url){const v=downloadUrls.get(url);if(!v)return;clearTimeout(v.timer);URL.revokeObjectURL(url);downloadUrls.delete(url);downloadBytes-=v.bytes;}
  function saveBytes(data,name){
    if(downloadUrls.size>=4||downloadBytes+data.byteLength>MEDIA_BUDGET)throw Error('Слишком много одновременных загрузок. Повтори позже.');
    const url=URL.createObjectURL(new Blob([data],{type:'application/octet-stream'}));
    downloadBytes+=data.byteLength;downloadUrls.set(url,{bytes:data.byteLength,timer:setTimeout(()=>releaseDownload(url),60000)});
    try{const link=el('a');link.href=url;link.download=name;dialog.append(link);link.click();link.remove();}catch(e){releaseDownload(url);throw e;}
  }
  const safeMime=new Set(['image/jpeg','image/png','image/gif','image/webp','video/mp4','video/webm','audio/ogg','audio/mpeg','audio/mp4','audio/wav','audio/webm']);
  function mediaType(bytes, declared){
    const type=String(declared||'').toLowerCase().split(';')[0].trim();
    if(!safeMime.has(type))return '';
    const starts=(...xs)=>xs.every((v,i)=>bytes[i]===v);
    const ascii=(offset,value)=>[...value].every((v,i)=>bytes[offset+i]===v.charCodeAt(0));
    if(type==='image/jpeg'&&starts(255,216,255))return type;
    if(type==='image/png'&&starts(137,80,78,71,13,10,26,10))return type;
    if(type==='image/gif'&&(ascii(0,'GIF87a')||ascii(0,'GIF89a')))return type;
    if(type==='image/webp'&&ascii(0,'RIFF')&&ascii(8,'WEBP'))return type;
    if((type==='video/mp4'||type==='audio/mp4')&&ascii(4,'ftyp'))return type;
    if((type==='video/webm'||type==='audio/webm')&&starts(26,69,223,163))return type;
    if(type==='audio/ogg'&&ascii(0,'OggS'))return type;
    if(type==='audio/wav'&&ascii(0,'RIFF')&&ascii(8,'WAVE'))return type;
    if(type==='audio/mpeg'&&(ascii(0,'ID3')||(bytes[0]===255&&(bytes[1]&224)===224)))return type;
    return '';
  }
  function dropMedia(node){
    const state=mediaEntries.get(node);
    if(!state)return;
    state.dead=true;state.observer?.disconnect();for(const media of node.querySelectorAll('audio,video')){try{if(!media.paused)media.pause();media.removeAttribute('src');}catch(_){}if(playingAudio===media)playingAudio=null;}
    if(viewer&&viewer.querySelector('img')?.src===state.url)closeViewer();
    if(viewer&&viewer.querySelector('img')?.src===state.thumb)closeViewer();
    releaseSlot(state,'url');releaseSlot(state,'thumb');
    mediaEntries.delete(node);
  }
  function clearMedia(){closeViewer();for(const node of [...mediaEntries.keys()])dropMedia(node);for(const ctx of waveformContexts){try{ctx.close()?.catch(()=>{});}catch(_){}}waveformContexts.clear();}
  function mediaClock(value){const n=Math.max(0,Math.floor(Number(value)||0));return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');}
  const waveformContexts=new Set();
  async function realWaveform(bytes,live){
    const Audio=window.AudioContext||window.webkitAudioContext;if(!Audio||!live()||bytes.byteLength>MAX_FILE)return null;
    if(waveformContexts.size>=2)return null;
    let ctx;
    try{
      ctx=new Audio();waveformContexts.add(ctx);
      const decoded=await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
      if(!live()||!decoded.length||!Number.isFinite(decoded.duration)||decoded.duration>600)return null;
      const peaks=Array(64).fill(0),stride=Math.max(1,Math.floor(decoded.length/64000));
      for(let c=0;c<Math.min(decoded.numberOfChannels,2);c++){const data=decoded.getChannelData(c);for(let i=0;i<data.length;i+=stride){const b=Math.min(63,Math.floor(i/data.length*64));peaks[b]=Math.max(peaks[b],Math.abs(data[i]));}}
      const max=Math.max(...peaks,0.00001);
      return peaks.map(x=>Math.max(3,Math.round(x/max*100)));
    }catch(_){return null;}finally{if(ctx){waveformContexts.delete(ctx);try{await ctx.close();}catch(_){}}}
  }
  function drawWave(target,peaks){
    target.replaceChildren();for(const peak of peaks){const bar=el('i');bar.style.height=peak+'%';target.append(bar);}
  }
  let playingAudio=null;
  function installWavePlayer(media,place,data,live){
    const panel=el('div',undefined,'nt-wave'),center=el('div',undefined,'nt-wave-center');
    const play=action('▶',()=>{if(!live())return;if(media.paused){media.play()?.catch(()=>{});}else media.pause();});play.setAttribute('aria-label','Воспроизвести голосовое');
    const bars=el('div',undefined,'nt-wave-bars'),clock=el('div','0:00','nt-wave-time');
    const seek=el('input');seek.type='range';seek.min='0';seek.max='1000';seek.value='0';seek.setAttribute('aria-label','Перемотка голосового');seek.style.width='100%';
    bars.hidden=true;center.append(bars,seek,clock);
    const speed=action('1×',()=>{media.playbackRate=media.playbackRate===1?1.5:media.playbackRate===1.5?2:1;speed.textContent=media.playbackRate+'×';});
    const paint=()=>{const d=media.duration,t=media.currentTime,f=Number.isFinite(d)&&d>0?t/d:0;clock.textContent=mediaClock(t)+' / '+mediaClock(d);seek.value=String(Math.round(f*1000));[...bars.children].forEach((b,i)=>b.classList.toggle('nt-wave-played',i/64<f));};
    const set=f=>{if(live()&&Number.isFinite(media.duration)&&media.duration>0)media.currentTime=Math.max(0,Math.min(1,f))*media.duration;paint();};
    seek.addEventListener('input',()=>set(Number(seek.value)/1000));
    bars.addEventListener('click',e=>{const b=bars.getBoundingClientRect();if(b.width)set((e.clientX-b.left)/b.width);});
    media.addEventListener('play',()=>{if(!live())return;if(playingAudio&&playingAudio!==media)try{playingAudio.pause();}catch(_){}playingAudio=media;play.textContent='Ⅱ';play.setAttribute('aria-label','Пауза голосового');});
    for(const type of ['pause','ended'])media.addEventListener(type,()=>{play.textContent='▶';play.setAttribute('aria-label','Воспроизвести голосовое');paint();});
    for(const type of ['timeupdate','loadedmetadata','durationchange'])media.addEventListener(type,paint);
    panel.append(play,center,speed);place.append(panel);
    void realWaveform(data,live).then(peaks=>{if(!peaks||!live()||!panel.isConnected)return;drawWave(bars,peaks);bars.hidden=false;seek.style.height='18px';media.controls=false;media.hidden=true;paint();});
  }
  function attachmentView(m,node){
    const a=m.attachment||{name:m.file_name,size:m.file_size,mime:''};
    const name=a.name||'Вложение';
    const panel=el('div',undefined,'nt-attachment');
    const mime=String(a.mime||'').toLowerCase().split(';')[0].trim();
    const isImage=mime.startsWith('image/')&&safeMime.has(mime);
    const playable=(mime.startsWith('audio/')||mime.startsWith('video/'))&&safeMime.has(mime);
    const allowed=!(Number.isFinite(a.size)&&a.size>MAX_FILE);
    const note=el('div',name+(Number.isFinite(a.size)&&a.size>0?' · '+Math.ceil(a.size/1024)+' КиБ':''),'nt-meta');
    const place=el('div');
    const state={dead:false,url:null,thumb:null,observer:null,loading:false,thumbLoading:false,name};
    mediaEntries.set(node,state);
    const g=epoch,p=peer;
    const live=()=>active(g)&&!state.dead&&node.isConnected;
    async function bytes(preview=false){
      const limit=preview?MAX_PREVIEW:MAX_FILE;
      const r=await rpc(preview?'preview':'download',{peer:p,message_id:m.id});
      if(!live())return null;
      if(typeof r.base64!=='string'||r.base64.length>Math.ceil(limit/3)*4)throw Error('Размер вложения превышает 8 МиБ.');
      const raw=atob(r.base64);
      if(!raw.length||raw.length>limit)throw Error('Вложение недоступно.');
      return {data:Uint8Array.from(raw,c=>c.charCodeAt(0)),name:r.name||name,mime:r.mime||mime};
    }
    const show=action(isImage?'Показать фото':'Воспроизвести',()=>{
      if(state.loading||state.url||!allowed||!live())return;
      state.loading=true;show.disabled=true;show.textContent='Загрузка…';
      mediaQueue=mediaQueue.catch(()=>{}).then(async()=>{
        if(!live())return;
        try{
          const r=await bytes();if(!r||!live())return;
          const type=mediaType(r.data,r.mime);
          if(!type)throw Error('Предпросмотр недоступен. Можно сохранить файл.');
          allocate(state,'url',r.data,type);
          const media=el(type.startsWith('image/')?'img':type.startsWith('video/')?'video':'audio');
          if(media.tagName==='IMG'){media.alt=name;media.addEventListener('click',()=>openViewer(state.url,name,state));media.tabIndex=0;media.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openViewer(state.url,name,state);}});}else{media.controls=true;media.preload='metadata';media.playsInline=true;}
          const assignedUrl=state.url;media.addEventListener('play',()=>{state.used=++mediaSequence;});
          media.addEventListener('error',()=>{if(live()&&state.url===assignedUrl){releaseSlot(state,'url');place.replaceChildren();show.hidden=false;show.textContent='Повторить просмотр';show.disabled=false;}});
          media.src=state.url;place.replaceChildren(media);if(media.tagName==='AUDIO')installWavePlayer(media,place,r.data,live);releaseSlot(state,'thumb');thumb.hidden=true;show.hidden=true;
        }catch(e){if(live()){show.textContent='Повторить просмотр';report(e);}}
        finally{state.loading=false;if(live())show.disabled=false;}
      });
    });
    const save=action('Сохранить '+name,async()=>{
      if(!allowed||!live())return;save.disabled=true;
      try{
        const r=await bytes();if(!r||!live())return;
        saveBytes(r.data,r.name);
      }catch(e){if(live())report(e);}finally{if(live())save.disabled=false;}
    });
    const thumb=action('Показать миниатюру',()=>{
      if(state.thumbLoading||state.thumb||state.url||!live())return;
      state.thumbLoading=true;thumb.disabled=true;
      mediaQueue=mediaQueue.catch(()=>{}).then(async()=>{
        if(!live()||state.url)return;
        try{
          const r=await bytes(true);if(!r||!live()||state.url)return;
          const type=mediaType(r.data,r.mime);
          if(!type.startsWith('image/'))throw Error('Миниатюра недоступна');
          allocate(state,'thumb',r.data,type);
          const img=el('img',undefined,'nt-thumb');img.alt='Миниатюра '+name;
          img.addEventListener('click',()=>openViewer(state.thumb,img.alt,state));
          const assignedThumb=state.thumb;img.addEventListener('error',()=>{if(live()&&state.thumb===assignedThumb){releaseSlot(state,'thumb');place.replaceChildren();thumb.hidden=false;}});
          img.src=state.thumb;place.replaceChildren(img);thumb.hidden=true;
        }catch(e){if(live())thumb.textContent='Миниатюра недоступна — повторить';}
        finally{state.thumbLoading=false;if(live())thumb.disabled=false;}
      });
    });
    const supportsThumb=isImage||mime.startsWith('video/')||mime==='application/x-tgsticker';
    state.evict=()=>{
      state.observer?.disconnect();
      for(const m of place.querySelectorAll('audio,video')){try{if(!m.paused)m.pause();m.removeAttribute('src');}catch(_){}if(playingAudio===m)playingAudio=null;}
      place.replaceChildren();releaseSlot(state,'url');releaseSlot(state,'thumb');
      show.hidden=false;show.textContent=isImage?'Показать фото':'Воспроизвести';show.disabled=false;
      thumb.hidden=false;thumb.textContent='Показать миниатюру';thumb.disabled=false;
    };
    panel.append(note,place);
    if(isImage&&allowed||playable&&allowed)panel.append(show);
    if(supportsThumb&&(a.size===null||a.size>MAX_PREVIEW||!isImage))panel.append(thumb);
    if(allowed)panel.append(save);
    else panel.append(el('div','Файл превышает лимит 8 МиБ. Оригинал можно открыть в Telegram.','nt-meta'));
    if(supportsThumb&&typeof IntersectionObserver==='function'){
      state.observer=new IntersectionObserver(entries=>{
        if(entries.some(entry=>entry.isIntersecting)&&live()){
          state.observer.disconnect();
          if(isImage&&allowed&&Number.isFinite(a.size)&&a.size<=MAX_PREVIEW)show.click();
          else thumb.click();
        }
      },{root:body,rootMargin:'100px'});
      state.observer.observe(panel);
    }
    return panel;
  }
  function advancedDate(value,end=false){
    if(!value)return null;
    if(!/^\d{4}-\d{2}-\d{2}$/.test(value))throw Error('Неверная дата.');
    const iso=value+'T00:00:00+03:00',ms=Date.parse(iso);
    if(!Number.isFinite(ms)||new Date(ms+3*3600000).toISOString().slice(0,10)!==value)throw Error('Неверная дата.');
    return ms+(end?86400000:0);
  }
  function matchesAdvanced(m,criteria){
    if(criteria.from!==null||criteria.to!==null){
      const d=Date.parse(m.date||'');
      if(!Number.isFinite(d)||(criteria.from!==null&&d<criteria.from)||(criteria.to!==null&&d>=criteria.to))return false;
    }
    if(criteria.type==='all')return true;
    const kinds=mediaKinds(m);
    if(criteria.type==='text')return Boolean(String(m.text||'').trim())&&!m.media;
    if(criteria.type==='voice')return Boolean(m.voice||m.attachment?.voice);
    return kinds.includes(criteria.type);
  }
  function openAdvancedSearch(){
    if(!['list','chat'].includes(mode)||busy||preparingUpload||recording||recordRequest||window.NPCoreAndroidUid!==nativeOwner)return;
    const g=epoch,chatAtStart=mode==='chat'?currentChat:null;closeViewer();
    const overlay=el('div',undefined,'nt-media-library nt-advanced-search'),head=el('div',undefined,'nt-row'),form=el('div',undefined,'nt-advanced-form'),notice=el('div','','nt-meta'),result=el('div');
    let dead=false,controller=null,running=false,paused=false,criteria=null,queue=[],scanned=0,found=0,errors=0,items=[],available=[];
    const live=()=>!dead&&active(g)&&viewer===overlay&&!document.hidden;
    function cleanup(){dead=true;controller?.abort();queue=[];items=[];available=[];}
    head.append(el('strong','Расширенный поиск'),action('Закрыть расширенный поиск',closeViewer));
    const query=el('input');query.type='search';query.maxLength=256;query.className='nt-input';query.placeholder='Текст (необязательно)';query.setAttribute('aria-label','Текст расширенного поиска');
    const scope=el('select');scope.setAttribute('aria-label','Область поиска');
    const type=el('select');type.setAttribute('aria-label','Тип сообщения');
    const from=el('input'),to=el('input');from.type=to.type='date';from.setAttribute('aria-label','Дата с');to.setAttribute('aria-label','Дата по');
    const option=(select,value,label)=>{const o=el('option',label);o.value=value;select.append(o);};
    if(chatAtStart)option(scope,'current','Текущая переписка');
    option(scope,'all','Все выбранные чаты');
    for(const f of folderState.items)option(scope,f.id,'Папка: '+f.name);
    if(!chatAtStart&&folderState.active)scope.value=folderState.active;
    for(const [k,v] of [['all','Все сообщения'],['text','Текст'],['photo','Фото'],['video','Видео'],['file','Файлы'],['audio','Аудио'],['voice','Голосовые'],['link','Ссылки']])option(type,k,v);
    function field(label,control,wide=false){const l=el('label',label,wide?'nt-advanced-wide':undefined);l.append(control);form.append(l);}
    field('Область поиска',scope,true);field('Текст',query,true);field('Тип сообщения',type,true);field('Дата с',from);field('Дата по',to);
    const start=action('Найти сообщения',()=>run(true)),next=action('Продолжить поиск',()=>run(false)),stop=action('Остановить поиск',()=>{paused=true;controller?.abort();});
    start.disabled=true;next.hidden=true;stop.hidden=true;
    const controls=el('div',undefined,'nt-row');controls.append(start,next,stop);
    overlay.append(head,form,el('div','Даты — по московскому времени. История проверяется порциями, без отметки прочтения.','nt-meta'),controls,notice,result);
    viewer=overlay;viewerCleanup=cleanup;dialog.append(overlay);
    function summary(){notice.textContent='Проверено сообщений: '+scanned+' · найдено: '+found+(errors?' · недоступно чатов: '+errors:'')+(queue.length?' · поиск не завершён':' · поиск завершён');}
    function draw(){
      result.replaceChildren();
      for(const row of items){
        const b=action('',()=>{if(!live())return;closeViewer();if(mode==='chat'&&peer===row.chat.peer_id)void jumpTo(row.m.id);else showChat(row.chat,false,row.m.id);});
        b.classList.add('nt-item','nt-advanced-result');
        b.append(el('strong',row.chat.title),el('span',snippet(row.m)),el('span',row.m.date?new Date(row.m.date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow'}):'','nt-meta'));result.append(b);
      }
      if(!items.length)result.append(el('div','В проверенной части истории совпадений нет.','nt-meta'));
    }
    function makeCriteria(){
      const text=query.value.trim(),startDate=advancedDate(from.value),endDate=advancedDate(to.value,true);
      if(startDate!==null&&endDate!==null&&startDate>=endDate)throw Error('Дата начала позже даты окончания.');
      if(!text&&type.value==='all'&&startDate===null&&endDate===null)throw Error('Укажи текст, тип сообщения или даты.');
      return {query:text,type:type.value,from:startDate,to:endDate,scope:scope.value};
    }
    async function run(reset){
      if(running||!live())return;
      if(reset){
        try{criteria=makeCriteria();}catch(e){notice.textContent=e.message;return;}
        const filter=folderState.items.find(f=>f.id===criteria.scope);
        queue=available.filter(c=>criteria.scope==='all'||(criteria.scope==='current'?c.peer_id===chatAtStart?.peer_id:filter?.peers.includes(c.peer_id))).map(chat=>({chat,offset:0}));
        items=[];scanned=found=errors=0;result.replaceChildren();
      }else if(!criteria||!queue.length)return;
      if(items.length>=150){items=[];draw();}
      running=true;paused=false;start.disabled=true;next.hidden=true;stop.hidden=false;for(const c of [scope,type,query,from,to])c.disabled=true;
      try{
        for(let i=0;i<5&&queue.length&&!paused&&live();i++){
          const job=queue[0],args={peer:job.chat.peer_id,limit:30,offset:job.offset,...(criteria.query?{query:criteria.query}:{})};
          controller=new AbortController();notice.textContent='Проверка: '+job.chat.title+'…';
          try{
            const r=await rpc(criteria.query?'search':'history',args,controller.signal);
            if(!live()||paused)return;
            queue.shift();
            const page=(Array.isArray(r.messages)?r.messages:[]).filter(m=>Number.isSafeInteger(m.id)&&m.id>0&&(!job.offset||m.id<job.offset));
            const unique=[...new Map(page.map(m=>[m.id,m])).values()].slice(0,30);
            scanned+=unique.length;
            for(const m of unique)if(matchesAdvanced(m,criteria)){items.push({chat:job.chat,m});found++;}
            const offset=unique.length?Math.min(...unique.map(m=>m.id)):0;
            if(unique.length===30&&offset>0)queue.push({chat:job.chat,offset});
            items.sort((a,b)=>(Date.parse(b.m.date)||0)-(Date.parse(a.m.date)||0)||b.m.id-a.m.id);
            draw();summary();
            if(items.length>=150)break;
          }catch(e){if(!live()||paused)return;queue.shift();errors++;summary();if(!e.status||e.status>=500||e.status===429){queue.unshift(job);paused=true;return;}}
          finally{controller=null;}
        }
      }finally{running=false;if(live()){start.disabled=false;stop.hidden=true;next.hidden=!queue.length;next.textContent=items.length>=150?'Следующая часть результатов':'Продолжить поиск';for(const c of [scope,type,query,from,to])c.disabled=false;summary();}}
    }
    for(const c of [scope,type,query,from,to])c.addEventListener('change',()=>{next.hidden=true;notice.textContent='Условия изменены. Нажми «Найти сообщения».';});
    notice.textContent='Загрузка выбранных чатов…';
    void lists().then(([selected,catalog])=>{if(!live())return;const ids=new Set(selected.map(v=>v.peer_id));available=catalog.filter(c=>ids.has(c.peer_id));start.disabled=false;notice.textContent='Укажи условия поиска.';}).catch(e=>{if(live())notice.textContent=e.message;});
  }
  function mediaKinds(m){
    const a=m.attachment||{},mime=String(a.mime||'').toLowerCase();
    const kinds=[];
    if(m.media&&(a.name||m.file_name||m.file_size)){
      if(m.voice||mime.startsWith('audio/'))kinds.push('audio');
      else if(mime.startsWith('image/'))kinds.push('photo');
      else if(mime.startsWith('video/')||m.video_note)kinds.push('video');
      else kinds.push('file');
    }
    if(/https?:\/\/[^\s<>]+/i.test(String(m.text||'')))kinds.push('link');
    return kinds;
  }
  function openPinnedMessages(){
    if(!chats8||mode!=='chat'||!peer||busy||recording||recordRequest||preparingUpload)return;
    const g=epoch,p=peer;closeViewer();
    const overlay=el('div',undefined,'nt-media-library'),head=el('div',undefined,'nt-row'),notice=el('div','Загрузка…','nt-meta'),list=el('div',undefined,'nt-library-list');
    let offset=0,loading=false,done=false;const seen=new Set();
    const live=()=>active(g)&&peer===p&&viewer===overlay;
    const more=action('Загрузить ещё',()=>load());
    head.append(el('strong','Закреплённые сообщения'),action('Закрыть',closeViewer));
    overlay.append(head,notice,list,more);viewer=overlay;dialog.append(overlay);
    async function load(){
      if(loading||done||!live())return;loading=true;more.disabled=true;
      try{
        const r=await rpc('pinned_messages',{peer:p,offset});
        if(!live())return;
        if(!Array.isArray(r.messages))throw Error('Некорректный ответ Telegram.');
        const items=r.messages.filter(m=>Number.isSafeInteger(m.id)&&m.id>0&&(!offset||m.id<offset));
        for(const m of items){if(seen.has(m.id))continue;seen.add(m.id);
          const b=action('',()=>{if(live()){closeViewer();void jumpTo(m.id);}});b.classList.add('nt-chat8-card','nt-item');b.append(el('span',String(m.text||'Вложение')),el('span',timeLabel(m.date),'nt-meta'));list.append(b);}
        const next=items.length?Math.min(...items.map(m=>m.id)):0;
        done=r.more!==true||!next||(offset>0&&next>=offset);offset=next;
        notice.textContent=seen.size?'Закреплённых показано: '+seen.size:'Закреплённых сообщений нет.';more.hidden=done;
      }catch(e){if(live())notice.textContent=e.message||'Не удалось загрузить закреплённые сообщения.';}
      finally{loading=false;if(live())more.disabled=false;}
    }
    void load();
  }
  async function openPeerProfile(){
    if(!chats8||mode!=='chat'||!peer)return;
    const g=epoch,p=peer;closeViewer();
    const overlay=el('div',undefined,'nt-media-library'),head=el('div',undefined,'nt-row'),panel=el('div','Загрузка…','nt-chat8-card nt-item');
    head.append(el('strong','Информация о чате'),action('Закрыть',closeViewer));overlay.append(head,panel);viewer=overlay;dialog.append(overlay);
    try{
      const r=await rpc('peer_profile',{peer:p});
      if(!active(g)||peer!==p||viewer!==overlay)return;
      panel.replaceChildren(el('strong',r.title||currentChat?.title||'Чат'),el('span',({private:'Личный чат',group:'Группа',channel:'Канал',bot:'Бот',saved:'Избранное'})[r.kind]||'Telegram','nt-meta'));
      if(typeof r.username==='string'&&r.username)panel.append(el('span','@'+r.username));
      const presence=presenceLabel(r.presence,Date.now());if(presence)panel.append(el('span',presence,'nt-meta'));
      if(r.verified===true)panel.append(el('span','Подтверждённый аккаунт','nt-meta'));
    }catch(e){if(active(g)&&viewer===overlay)panel.textContent=e.message||'Не удалось получить профиль.';}
  }
  function openMediaLibrary(){
    if(mode!=='chat'||busy||preparingUpload||recording||recordRequest||!peer)return;
    const g=epoch,p=peer;closeViewer();
    const overlay=el('div',undefined,'nt-media-library'),head=el('div',undefined,'nt-row'),tabs=el('div',undefined,'nt-media-tabs'),list=el('div',undefined,'nt-library-list'),notice=el('div','','nt-meta');
    const loaded=new Map(),urls=new Set();let category='photo',offset=0,done=false,loading=false,renderVersion=0,dead=false,bytesUsed=0,scanned=0;
    const live=()=>!dead&&active(g)&&peer===p&&viewer===overlay;
    function cleanup(){dead=true;for(const m of overlay.querySelectorAll('audio,video'))try{m.pause();m.removeAttribute('src');}catch(_){}for(const url of urls)URL.revokeObjectURL(url);urls.clear();loaded.clear();}
    function clearPreviews(){for(const m of list.querySelectorAll('audio,video'))try{m.pause();m.removeAttribute('src');}catch(_){}for(const url of urls)URL.revokeObjectURL(url);urls.clear();bytesUsed=0;}
    const more=action('Загрузить ещё сообщения',()=>load());
    function render(){
      const v=++renderVersion;clearPreviews();list.replaceChildren();
      for(const m of [...loaded.values()].sort((a,b)=>b.id-a.id)){
        if(!mediaKinds(m).includes(category))continue;
        const item=el('div',undefined,'nt-library-item'),name=m.attachment?.name||m.file_name||'Вложение';
        item.append(el('div',category==='link'?String(m.text||'').slice(0,500):name),el('div',timeLabel(m.date),'nt-meta'));
        const jump=action('К сообщению',()=>{if(!live())return;closeViewer();void jumpTo(m.id);});
        if(category!=='link'){
          const preview=action(category==='file'?'Сохранить файл':'Открыть',async()=>{
            if(!live()||v!==renderVersion||preview.disabled)return;preview.disabled=true;
            try{
              const response=await rpc('download',{peer:p,message_id:m.id});
              if(!live()||v!==renderVersion)return;
              if(typeof response.base64!=='string'||response.base64.length>Math.ceil(MAX_FILE/3)*4)throw Error('Файл превышает лимит 8 МиБ.');
              const raw=atob(response.base64),data=Uint8Array.from(raw,c=>c.charCodeAt(0));
              if(!data.length||data.length>MAX_FILE||bytesUsed+data.length>MEDIA_BUDGET)throw Error('Лимит просмотра. Переключи вкладку.');
              const type=mediaType(data,response.mime),download=category==='file'||!type;
              const url=URL.createObjectURL(new Blob([data],{type:download?'application/octet-stream':type}));urls.add(url);bytesUsed+=data.length;
              if(download){const a=el('a');a.href=url;a.download=String(response.name||name);overlay.append(a);a.click();a.remove();URL.revokeObjectURL(url);urls.delete(url);bytesUsed-=data.length;preview.disabled=false;}
              else{const media=el(type.startsWith('image/')?'img':type.startsWith('video/')?'video':'audio');media.src=url;if(media.tagName==='IMG')media.alt=name;else{media.controls=true;media.playsInline=true;}item.insertBefore(media,preview);preview.remove();}
            }catch(e){if(live()&&v===renderVersion){notice.textContent=e.message;preview.disabled=false;}}
          });item.append(preview);
        }
        if(category==='link'){
          const links=[...new Set((String(m.text||'').match(/https?:\/\/[^\s<>]+/gi)||[]).slice(0,10))];
          for(const link of links){
            let parsed;try{parsed=new URL(link);}catch(_){continue;}
            if(!['http:','https:'].includes(parsed.protocol))continue;
            const copy=action('Копировать ссылку',async()=>{if(!live())return;try{await navigator.clipboard.writeText(link);if(live())notice.textContent='Ссылка скопирована';}catch(_){if(live())notice.textContent='Не удалось скопировать ссылку';}});copy.title=link;item.append(el('div',link,'nt-meta'),copy);
          }
        }
        item.append(jump);list.append(item);
      }
      if(!list.children.length)list.append(el('div','В загруженной истории ничего нет.','nt-meta'));
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.category===category));
    }
    async function load(){
      if(!live()||loading||done)return;loading=true;more.disabled=true;notice.textContent='Загрузка истории…';
      try{
        const r=await rpc('history',{peer:p,limit:30,offset});
        if(!live())return;
        const page=Array.isArray(r.messages)?r.messages.filter(m=>Number.isSafeInteger(m.id)&&m.id>0&&(!offset||m.id<offset)):[];
        if(loaded.size>=300&&page.length)loaded.clear();
        for(const m of page)loaded.set(m.id,m);
        const next=page.length?Math.min(...page.map(m=>m.id)):0;
        done=page.length<30||!next;offset=next;scanned+=page.length;
        render();notice.textContent='Просмотрено сообщений: '+scanned+' · в текущей части: '+loaded.size;
        more.textContent=loaded.size>=300?'Следующая часть истории':'Загрузить ещё сообщения';
      }catch(e){if(live())notice.textContent=e.message;}
      finally{loading=false;if(live()){more.disabled=false;more.hidden=done;}}
    }
    for(const [key,label] of [['photo','Фото'],['video','Видео'],['file','Файлы'],['audio','Голосовые и аудио'],['link','Ссылки']]){
      const b=action(label,()=>{if(!live())return;category=key;render();});b.dataset.category=key;tabs.append(b);
    }
    head.append(el('strong','Медиа переписки'),action('Закрыть галерею',closeViewer));overlay.append(head,tabs,notice,list,more);
    viewer=overlay;viewerCleanup=cleanup;dialog.append(overlay);render();void load();
  }
  function formattedText(m){const node=el('div',undefined,'nt-text'),text=String(m.text||'');const tags={bold:'strong',italic:'em',code:'code',pre:'code',strike:'s',underline:'u'};const ranges=Array.isArray(m.formats)?m.formats.filter(r=>Object.prototype.hasOwnProperty.call(tags,r.kind)&&Number.isSafeInteger(r.offset)&&Number.isSafeInteger(r.length)&&r.offset>=0&&r.length>0&&r.offset+r.length<=text.length).slice(0,100):[];const boundaries=[...new Set([0,text.length,...ranges.flatMap(r=>[r.offset,r.offset+r.length])])].sort((a,b)=>a-b);for(let i=0;i<boundaries.length-1;i++){const a=boundaries[i],b=boundaries[i+1];let part=document.createTextNode(text.slice(a,b));for(const r of ranges.filter(r=>r.offset<=a&&r.offset+r.length>=b)){const wrap=el(tags[r.kind]);wrap.append(part);part=wrap;}node.append(part);}return node;}
  function makeMessage(m){
    const n=el('div',undefined,'nt-message'+(m.out?' out':''));
    n.dataset.messageId=String(m.id);n.dataset.date=m.date||'';
    if(typeof m.group_id==='string'&&/^-?[0-9]{1,20}$/.test(m.group_id))n.dataset.album=m.group_id;
    if(!m.out&&String(peer).startsWith('-'))n.append(el('div',m.sender_name||'Участник','nt-sender'));
    if(m.forwarded)n.append(el('div','Пересланное сообщение','nt-sender'));
    if(m.pinned)n.append(el('div','📌 Закреплено','nt-pinned-mark'));
    if(selection.has(m.id))n.classList.add('nt-selected');
    if(m.reply_to){
      const original=m.reply_external?null:(m.reply_preview||rows.get(m.reply_to)?.message);
      n.append(quoteView(original,m.reply_external?'Ответ из другого чата':original?author(original):'Ответ на сообщение',m.reply_external?null:()=>jumpTo(m.reply_to)));
    }
    if(m.text)n.append(formattedText(m));
    else if(!m.media)n.append(el('div','Сообщение','nt-text'));
    if(m.media&&(m.attachment||m.file_name||m.file_size))n.append(attachmentView(m,n));
    else if(m.media)n.append(el('div','Вложение недоступно для просмотра в NPCore.','nt-meta'));
    if(Array.isArray(m.reactions)&&m.reactions.length){const rr=el('div',undefined,'nt-reactions');for(const r of m.reactions){if(typeof r.emoji==='string'&&Number.isSafeInteger(r.count))rr.append(el('span',r.emoji+' '+r.count+(r.chosen?' ✓':'')));}n.append(rr);}
    const footer=el('div',undefined,'nt-time');if(m.edited)footer.append(el('span','изм.'));
    footer.append(el('span',timeLabel(m.date)));
    if(m.out){const check=el('span',undefined,'nt-check');drawReceipt(check,false);footer.append(check);}
    n.append(footer);bindMessageActions(n,m);return n;
  }
  function drawReceipt(node,read){
    const value=read?'read':'sent';
    if(node.dataset.receipt===value&&node.childElementCount===1)return;
    const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
    svg.setAttribute('viewBox','0 0 20 14');svg.setAttribute('width','19');svg.setAttribute('height','13');svg.setAttribute('aria-hidden','true');
    path.setAttribute('d',read?'M2 7l4 4L15 2 M10 10l8-8':'M4 7l4 4L17 2');
    path.setAttribute('fill','none');path.setAttribute('stroke','currentColor');path.setAttribute('stroke-width','1.65');path.setAttribute('stroke-linecap','round');path.setAttribute('stroke-linejoin','round');
    svg.append(path);node.replaceChildren(svg);node.dataset.receipt=value;node.setAttribute('role','img');node.setAttribute('aria-label',read?'Прочитано':'Отправлено');node.title=read?'Прочитано':'Отправлено';node.style.display='inline-flex';node.style.alignItems='center';node.style.flexShrink='0';
  }
  function syncReadChecks(){
    for(const [id,v] of rows){const check=v.node.querySelector('.nt-check');if(!check)continue;
      const read=Number.isSafeInteger(readOutbox)&&readOutbox>=id;
      drawReceipt(check,read);
    }
  }
  function labelDates(){
    const labels=new Map();
    for(const node of messages.querySelectorAll('.nt-date')){
      const key=node.dataset.day;
      if(key&&!labels.has(key))labels.set(key,node);else node.remove();
    }
    const used=new Set(),now=new Date(),yesterday=new Date();yesterday.setDate(now.getDate()-1);
    let previous='';
    for(const node of [...messages.children]){
      if(!node.classList.contains('nt-message'))continue;
      const d=new Date(node.dataset.date),day=Number.isFinite(d.getTime())?d.toDateString():'';
      if(day&&day!==previous){
        const text=day===now.toDateString()?'Сегодня':day===yesterday.toDateString()?'Вчера':d.toLocaleDateString('ru-RU',{day:'numeric',month:'long',...(d.getFullYear()===now.getFullYear()?{}:{year:'numeric'})});
        const key=day+':'+node.dataset.messageId;
        let label=labels.get(key);
        if(label&&used.has(label))label=null;
        if(!label)label=[...labels.values()].find(n=>n.dataset.day?.startsWith(day+':')&&!used.has(n));
        if(!label)label=el('div',text,'nt-date');
        if(label.textContent!==text)label.textContent=text;
        label.dataset.day=key;used.add(label);
        if(label.nextSibling!==node)messages.insertBefore(label,node);
      }
      previous=day;
    }
    for(const label of labels.values())if(!used.has(label))label.remove();
  }
  function labelUnread(){
    const previous=messages.querySelector('.nt-unread-line');
    if(search||!Number.isSafeInteger(readInbox)||!currentChat||currentChat.is_saved){previous?.remove();return;}
    const ordered=[...rows.values()].map(v=>v.message).sort((a,b)=>a.id-b.id);
    const first=ordered.find(m=>!m.out&&m.id>readInbox);
    if(!first){previous?.remove();return;}const target=rows.get(first.id).node;const label='Непрочитанные сообщения';if(previous?.nextSibling===target&&previous.textContent===label)return;previous?.remove();messages.insertBefore(el('div',label,'nt-unread-line'),target);
  }
  function labelAlbums(){
    let previous='';
    for(const node of messages.children){
      if(!node.classList.contains('nt-message'))continue;
      const group=node.dataset.album||'';
      const part=Boolean(group&&group===previous);
      node.classList.toggle('nt-album-part',part);
      let label=node.querySelector('.nt-album-label');
      if(group&&!part){if(!label){label=el('div','Альбом','nt-album-label');node.prepend(label);}}
      else label?.remove();
      previous=group;
    }
  }
  function mergeMessages(items,replace=false,prepend=false){
    const before=body.scrollHeight,scroll=body.scrollTop,near=before-scroll-body.clientHeight<100;
    const top=body.getBoundingClientRect().top;
    const first=!replace&&(prepend||!near)?[...messages.querySelectorAll('.nt-message')].find(n=>n.getBoundingClientRect().bottom>top):null;
    const anchorId=first?Number(first.dataset.messageId):null,anchorTop=first?.getBoundingClientRect().top;
    let changed=replace;
    if(replace){clearMedia();rows.clear();messages.replaceChildren();}
    const unique=new Map();
    for(const m of items)if(Number.isSafeInteger(m.id)&&m.id>0)unique.set(m.id,m);
    const existing=[...rows.keys()].sort((a,b)=>a-b);
    let cursor=0;
    for(const m of [...unique.values()].sort((a,b)=>a.id-b.id)){
      const prior=rows.get(m.id),signature=JSON.stringify(m);
      if(prior?.signature===signature)continue;
      changed=true;
      const node=makeMessage(m);
      if(prior){dropMedia(prior.node);prior.node.replaceWith(node);}
      else{
        while(cursor<existing.length&&existing[cursor]<m.id)cursor++;
        const following=existing[cursor];
        messages.insertBefore(node,following?rows.get(following).node:null);
      }
      rows.set(m.id,{node,signature,message:m});
    }
    if(rows.size>300){
      const ids=[...rows.keys()].sort((a,b)=>a-b),keepOld=prepend||!near||windowed;
      if(keepOld&&!search)windowed=true;
      for(const id of (keepOld?ids.slice(300):ids.slice(0,-300))){const v=rows.get(id);dropMedia(v.node);v.node.remove();rows.delete(id);selection.delete(id);}
      oldest=Math.min(...rows.keys());if(!keepOld)more.hidden=false;changed=true;
    }
    if(changed){labelAlbums();labelDates();}syncReadChecks();labelUnread();
    const anchor=rows.get(anchorId)?.node;
    if(anchor&&Number.isFinite(anchorTop))body.scrollTop=scroll+anchor.getBoundingClientRect().top-anchorTop;
    else if(prepend)body.scrollTop=scroll+body.scrollHeight-before;
    else if(replace||near)body.scrollTop=body.scrollHeight;
    syncDown();
  }
  function setChatSearch(q){if(!search&&q)rememberPosition();searchIndex=-1;search=q;windowed=false;if(busy||preparingUpload){pendingSearch=true;return;}history({replace:true});}
  async function history({older=false,replace=false}={}){
    if(mode!=='chat'||busy||preparingUpload||document.hidden||offlineNow)return;
    const g=epoch,p=peer,q=search;busy=true;resizeComposer();
    try{const r=await rpc(q?'search':'history',{peer:p,limit:30,offset:older?oldest:0,...(q?{query:q}:{})});
      if(!active(g)||q!==search||pendingSearch)return;
      if(!Array.isArray(r.messages))throw Error('Некорректная история.');
      if(replace)oldest=0;
      if(older||!oldest){const ids=r.messages.map(m=>m.id);if(ids.length)oldest=Math.min(...ids);more.hidden=ids.length<30;}
      if(!older&&!replace&&!search&&!windowed&&!r.messages.length){clearMedia();rows.clear();messages.replaceChildren();oldest=0;more.hidden=true;}
      if(!older&&!replace&&!search&&!windowed&&r.messages.length){const min=Math.min(...r.messages.map(m=>m.id));const fresh=new Set(r.messages.map(m=>m.id));let removed=false;for(const [id,v] of rows){if(id>=min&&!fresh.has(id)){dropMedia(v.node);v.node.remove();rows.delete(id);selection.delete(id);removed=true;}}if(removed){labelAlbums();labelDates();}}
      if(Number.isSafeInteger(r.read_outbox_max_id))readOutbox=r.read_outbox_max_id;
      if(Number.isSafeInteger(r.read_inbox_max_id))readInbox=r.read_inbox_max_id;
      applyChatPresence(r);
      mergeMessages(r.messages,replace,older);status.textContent=outgoingFailure||'';
    }catch(e){if(active(g))report(e);}finally{busy=false;if(mode==='chat'){resizeComposer();if(pendingSearch){pendingSearch=false;history({replace:true});}else if(epoch!==g&&!rows.size)history({replace:true});}}
  }
  const failedDelivery=new Map();
  function clearDelivery(){failedDelivery.clear();deliveryPanel?.replaceChildren();deliveryPanel=null;}
  function deliveryDescription(op,args){
    if(op==='send'||op==='schedule')return String(args.text||'Сообщение');
    if(op==='upload')return (args.capture==='audio'?'Голосовое сообщение':args.capture==='video'?'Видеосообщение':String(args.name||'Вложение'))+(args.text?' · '+args.text:'');
    if(op==='album')return 'Альбом · '+(args.files?.length||0)+' фото'+(args.text?' · '+args.text:'');
    return 'Пересылка сообщения'+(op==='forward_many'?' ('+(args.message_ids?.length||0)+')':'');
  }
  function deliveryCard(op,args){
    const card=el('div',undefined,'nt-message out nt-delivery-card');
    card.append(el('div',deliveryDescription(op,args),'nt-text'),el('div','◷ Отправляется…','nt-delivery-state'));
    card.setAttribute('role','status');card.dataset.delivery='sending';
    if(['upload','album'].includes(op)){const bar=el('progress',undefined,'nt-upload-progress');bar.max=100;bar.value=0;bar.setAttribute('aria-label','Прогресс передачи файла');card.append(bar);}
    return card;
  }
  function forgetDelivery(key){
    const old=failedDelivery.get(key);if(old){old.card.remove();failedDelivery.delete(key);}
  }
  function markDeliveryFailure(card,op,args,key,onConfirmed,error,g,p){
    if(!card||!active(g)||!deliveryPanel)return;
    const uncertain=Boolean(key)&&(!error.status||error.status>=500||error.status===409);
    const retryable=Boolean(key)&&(uncertain||error.status===429);
    const failedAt=key?.created||Date.now();
    card.dataset.delivery=uncertain?'uncertain':'failed';
    const meta=card.querySelector('.nt-delivery-state');meta.classList.add('nt-delivery-error');card.querySelector('progress')?.remove();
    meta.textContent=uncertain?'Не подтверждено · проверь историю':'Ошибка отправки';
    const controls=el('div',undefined,'nt-delivery-actions');
    const discard=action('Скрыть',()=>{if(!active(g))return;if(key)forgetDelivery(key.key);else card.remove();});
    if(retryable){
      const fingerprint=key.key;
      const retry=action('Повторить безопасно',()=>{
        if(!active(g)||peer!==p||busy||preparingUpload||recording||recordRequest||retryKeys.get(fingerprint)!==key.id)return;
        if(Date.now()-failedAt>=24*3600000){status.textContent='Срок безопасного повтора истёк. Проверь историю.';return;}
        void mutate(op,args,onConfirmed);
      });
      controls.append(retry);
    }
    controls.append(discard);card.append(controls);
    if(key){
      const old=failedDelivery.get(key.key);if(old&&old.card!==card)old.card.remove();
      const weight=op==='upload'?String(args.base64||'').length:op==='album'?(args.files||[]).reduce((n,f)=>n+String(f.base64||'').length,0):String(args.text||'').length;
      failedDelivery.set(key.key,{card,weight});
      while(failedDelivery.size>6||[...failedDelivery.values()].reduce((n,v)=>n+v.weight,0)>16*1024*1024)forgetDelivery(failedDelivery.keys().next().value);
    }else{
      const noKey=[...deliveryPanel.querySelectorAll('[data-delivery=failed]')];
      if(noKey.length>6)noKey[0].remove();
    }
  }
  async function mutate(op,args,onConfirmed=null){
    if(busy||mode!=='chat'||window.NPCoreAndroidUid!==nativeOwner)return false;
    if(offlineNow){showConnection();status.textContent='Нет соединения. Сообщение не отправлено.';return false;}
    const g=epoch,p=peer;busy=true;outgoingFailure=null;resizeComposer();let ok=false,key=null,pending=null,confirmed=false,keepPending=false;
    try{
      key=await outgoingKey(op,p,args);
      if(!active(g))return false;
      if(outgoingOps.has(op)&&deliveryPanel){
        if(key)forgetDelivery(key.key);
        const near=nearBottom();pending=deliveryCard(op,args);deliveryPanel.append(pending);if(near)body.scrollTop=body.scrollHeight;
      }
      const payload={peer:p,...args,...(key?{request_id:key.id}:{})};
      const response=['upload','album'].includes(op)?await uploadRpc(op,payload,percent=>{
        if(!active(g)||!pending?.isConnected)return;
        const bar=pending.querySelector('progress'),meta=pending.querySelector('.nt-delivery-state');
        if(bar){bar.value=percent;bar.hidden=false;}
        if(meta)meta.textContent=percent>=100?'Файл загружен · обработка и доставка в Telegram…':'Загрузка · '+Math.floor(percent)+'%';
      }):await rpc(op,payload);
      ok=true;if(key){retryKeys.delete(key.key);retryCreated.delete(key.key);}
      pending?.remove();pending=null;
      if(active(g)){
        status.textContent='';
        if(!windowed&&!search&&response?.message&&Number.isSafeInteger(response.message.id)){mergeMessages([response.message]);confirmed=true;}
        if(!windowed&&!search&&Array.isArray(response?.messages)){mergeMessages(response.messages);confirmed=true;}
        if(op==='delete'){const v=rows.get(args.message_id);if(v){dropMedia(v.node);v.node.remove();}rows.delete(args.message_id);labelAlbums();labelDates();}
      }
    }catch(e){if(active(g)){
      if(key&&(!e.status||e.status>=500||e.status===409))status.textContent='Не удалось подтвердить отправку. Проверь историю; повтор той же операции использует прежний идентификатор.';else report(e);
      if(active(g)&&outgoingOps.has(op)){
        outgoingFailure=status.textContent;
        if(!pending&&deliveryPanel){pending=deliveryCard(op,args);deliveryPanel.append(pending);}
        markDeliveryFailure(pending,op,args,key,onConfirmed,e,g,p);keepPending=true;
      }
    }}
    finally{if(!keepPending)pending?.remove();busy=false;if(mode==='chat')resizeComposer();}
    // Apply acknowledged composer changes before any history fetch. A refresh
    // must not delay clearing a successfully sent draft or clear newer input.
    if(ok&&window.NPCoreAndroidUid===nativeOwner&&onConfirmed)onConfirmed();
    if(mode==='chat'&&pendingSearch){pendingSearch=false;await history({replace:true});}
    else if(ok&&active(g)&&!windowed){if(confirmed&&watchAvailable){dirty=true;}else await history();}
    else if(mode==='chat'&&epoch!==g&&!rows.size)history({replace:true});
    return ok;
  }

  let trimVisualCleanup=null;
  function releaseLocalPreview(){trimVisualCleanup?.();trimVisualCleanup=null;recordedTrim=null;fileChip?.classList.remove('nt-recording-draft');const media=fileChip?.querySelector('audio,video');if(media){try{if(!media.paused)media.pause();media.removeAttribute('src');}catch(_){}}if(localPreviewUrl){URL.revokeObjectURL(localPreviewUrl);localPreviewUrl=null;}}
  function clearFile(){if(viewer?.classList.contains('nt-photo-editor'))closeViewer();releaseLocalPreview();albumFiles=[];forceDocument=false;selectedFile=null;recordedKind=null;if(file)file.value='';if(fileChip){fileChip.replaceChildren();fileChip.hidden=true;fileChip.style.flexWrap='';}if(input)input.placeholder='Сообщение';resizeComposer();}
  function chooseFile(f){
    if(viewer?.classList.contains('nt-photo-editor'))closeViewer();if(!f)return;if(!f.size||f.size>MAX_FILE){status.textContent='Размер файла должен быть от 1 байта до 8 МиБ.';clearFile();return;}
    releaseLocalPreview();albumFiles=[];forceDocument=false;recordedKind=null;selectedFile=f;fileChip.replaceChildren();fileChip.style.flexWrap='';
    if(f.size<=MAX_PREVIEW&&['image/jpeg','image/png','image/gif','image/webp'].includes(f.type)){try{localPreviewUrl=URL.createObjectURL(f);const img=el('img');img.src=localPreviewUrl;img.alt='Предпросмотр';img.style.cssText='width:44px;height:44px;border-radius:6px;object-fit:cover';fileChip.append(img);}catch(_){releaseLocalPreview();}}
    fileChip.append(el('span',f.name+' · '+Math.ceil(f.size/1024)+' КиБ'),icon('close','Убрать вложение',clearFile));if(String(f.type).startsWith('image/')){const original=action('Как фото',()=>{forceDocument=!forceDocument;original.textContent=forceDocument?'Как файл':'Как фото';});fileChip.append(original);if(['image/jpeg','image/png','image/webp'].includes(f.type))fileChip.append(action('Редактировать фото',()=>openPhotoEditor(f)));}fileChip.hidden=false;input.placeholder='Подпись (необязательно)';status.textContent='';resizeComposer();
  }
  function openPhotoEditor(source){
    if(mode!=='chat'||busy||preparingUpload||recording||recordRequest||selectedFile!==source||albumFiles.length>1)return;
    const g=epoch,p=peer;closeViewer();
    const overlay=el('div',undefined,'nt-photo-editor'),head=el('div',undefined,'nt-row'),tools=el('div',undefined,'nt-photo-tools'),info=el('div','Загрузка фото…','nt-meta'),canvas=el('canvas');
    const text=el('input');text.type='text';text.maxLength=120;text.placeholder='Текст на фото';text.className='nt-input';text.hidden=true;
    const color=el('input');color.type='color';color.value='#ff3333';color.setAttribute('aria-label','Цвет рисования и текста');
    let ready=false,dead=false,modeTool='draw',drag=null,undo=[],changed=false,sourceUrl=null,applying=false;
    const live=()=>!dead&&active(g)&&peer===p&&selectedFile===source&&viewer===overlay;
    function cleanup(){dead=true;undo=[];drag=null;if(sourceUrl)URL.revokeObjectURL(sourceUrl);sourceUrl=null;canvas.width=canvas.height=1;}
    const cancel=action('Отмена',closeViewer),apply=action('Применить фото',()=>save());apply.disabled=true;
    head.append(el('strong','Редактор фотографии'),cancel,apply);
    const buttons=[];
    function modeSet(value){
      if(!live()||!ready||applying)return;modeTool=value;text.hidden=value!=='text';
      for(const b of buttons)b.setAttribute('aria-pressed',String(b.dataset.tool===value));
      info.textContent=value==='crop'?'Выдели прямоугольник, который нужно оставить.':value==='redact'?'Закрась область прямоугольником. Пиксели будут удалены из отправляемого файла.':value==='text'?'Введи текст и коснись нужного места.':'Рисуй пальцем или мышью.';
    }
    const ctx=()=>canvas.getContext('2d');
    function snapshot(){
      const c=ctx();if(!c)return false;
      try{undo.push({w:canvas.width,h:canvas.height,pixels:c.getImageData(0,0,canvas.width,canvas.height),changed});
        while(undo.length>3||undo.reduce((n,x)=>n+x.pixels.data.byteLength,0)>40*1024*1024)undo.shift();
        return true;
      }catch(_){info.textContent='Не удалось сохранить состояние изображения.';return false;}
    }
    function restore(value){canvas.width=value.w;canvas.height=value.h;ctx().putImageData(value.pixels,0,0);changed=value.changed;}
    const undoButton=action('Отменить действие',()=>{if(!live()||!ready||applying||!undo.length)return;restore(undo.pop());drag=null;});
    for(const [key,label] of [['draw','Рисовать'],['crop','Обрезать'],['redact','Скрыть область'],['text','Текст']]){
      const b=action(label,()=>modeSet(key));b.dataset.tool=key;buttons.push(b);tools.append(b);
    }
    const rotate=action('Повернуть 90°',()=>{
      if(!live()||!ready||applying||!snapshot())return;
      const copy=el('canvas');copy.width=canvas.width;copy.height=canvas.height;copy.getContext('2d').drawImage(canvas,0,0);
      canvas.width=copy.height;canvas.height=copy.width;const c=ctx();c.translate(canvas.width,0);c.rotate(Math.PI/2);c.drawImage(copy,0,0);c.setTransform(1,0,0,1,0,0);copy.width=copy.height=1;changed=true;
    });
    tools.append(color,rotate,undoButton);
    function point(e){const b=canvas.getBoundingClientRect();return b.width&&b.height?{x:Math.max(0,Math.min(canvas.width,(e.clientX-b.left)/b.width*canvas.width)),y:Math.max(0,Math.min(canvas.height,(e.clientY-b.top)/b.height*canvas.height))}:null;}
    function rectangle(a,b){return {x:Math.floor(Math.min(a.x,b.x)),y:Math.floor(Math.min(a.y,b.y)),w:Math.ceil(Math.abs(a.x-b.x)),h:Math.ceil(Math.abs(a.y-b.y))};}
    function stroke(a,b){const c=ctx();c.strokeStyle=color.value;c.fillStyle=color.value;c.lineWidth=Math.max(3,Math.max(canvas.width,canvas.height)*.008);c.lineCap='round';c.lineJoin='round';c.beginPath();c.moveTo(a.x,a.y);c.lineTo(b.x,b.y);c.stroke();}
    canvas.addEventListener('pointerdown',e=>{
      if(!live()||!ready||applying||drag||e.button!==0)return;const a=point(e);if(!a)return;
      if(modeTool==='text'&&!text.value.trim())return;
      if(!snapshot())return;
      if(modeTool==='text'){const c=ctx();c.font='bold '+Math.max(18,Math.round(canvas.width*.045))+'px sans-serif';c.fillStyle=color.value;c.textBaseline='top';c.fillText(text.value.trim(),a.x,a.y,Math.max(1,canvas.width-a.x));changed=true;return;}
      drag={id:e.pointerId,a,last:a,tool:modeTool,base:undo[undo.length-1]};try{canvas.setPointerCapture(e.pointerId);}catch(_){}e.preventDefault();
      if(modeTool==='draw'){stroke(a,{x:a.x+.1,y:a.y+.1});changed=true;}
    });
    canvas.addEventListener('pointermove',e=>{
      if(!live()||!drag||drag.id!==e.pointerId)return;const b=point(e);if(!b)return;
      if(drag.tool==='draw'){stroke(drag.last,b);drag.last=b;}
      else if(drag.base){const c=ctx(),r=rectangle(drag.a,b);c.putImageData(drag.base.pixels,0,0);if(drag.tool==='redact'){c.fillStyle='#000';c.fillRect(r.x,r.y,r.w,r.h);}else{c.strokeStyle='#3390ec';c.lineWidth=Math.max(3,canvas.width*.004);c.strokeRect(r.x,r.y,r.w,r.h);}}
      e.preventDefault();
    });
    function endDrag(e,cancelled){
      if(!drag||drag.id!==e.pointerId)return;const d=drag;drag=null;const b=point(e);
      if(cancelled||!live()||!b){if(d.base){restore(d.base);undo.pop();}return;}
      if(d.tool==='draw'){stroke(d.last,b);changed=true;return;}
      if(!d.base)return;restore(d.base);const r=rectangle(d.a,b);
      r.w=Math.min(r.w,canvas.width-r.x);r.h=Math.min(r.h,canvas.height-r.y);
      if(r.w<2||r.h<2){undo.pop();return;}
      if(d.tool==='redact'){const c=ctx();c.fillStyle='#000';c.fillRect(r.x,r.y,r.w,r.h);}
      else{const copy=el('canvas');copy.width=r.w;copy.height=r.h;copy.getContext('2d').drawImage(canvas,r.x,r.y,r.w,r.h,0,0,r.w,r.h);canvas.width=r.w;canvas.height=r.h;ctx().drawImage(copy,0,0);copy.width=copy.height=1;}
      changed=true;
    }
    canvas.addEventListener('pointerup',e=>endDrag(e,false));canvas.addEventListener('pointercancel',e=>endDrag(e,true));
    function save(){
      if(!live()||!ready||applying||drag)return;if(!changed){closeViewer();return;}
      applying=true;apply.disabled=true;info.textContent='Подготовка изменённого изображения…';
      try{canvas.toBlob(blob=>{
        if(!live())return;applying=false;apply.disabled=false;
        if(!blob||!blob.size||blob.size>MAX_FILE){info.textContent='Изображение не удалось сохранить или оно превышает 8 МиБ.';return;}
        const name=source.name.replace(/\.[^.]*$/,'')+'-edited.jpg';
        const updated=new File([blob],name,{type:'image/jpeg'});const asFile=forceDocument;
        closeViewer();chooseFile(updated);if(asFile){const original=[...fileChip.querySelectorAll('button')].find(b=>b.textContent==='Как фото');original?.click();}
        status.textContent='Фото изменено. Отправка только после подтверждения.';
      },'image/jpeg',.9);}catch(_){applying=false;apply.disabled=false;info.textContent='Не удалось сохранить фото.';}
    }
    overlay.append(head,info,canvas,text,tools);viewer=overlay;viewerCleanup=cleanup;dialog.append(overlay);
    try{
      sourceUrl=URL.createObjectURL(source);const image=new Image();
      image.onload=()=>{if(!live())return;try{
        const w=image.naturalWidth,h=image.naturalHeight;if(!w||!h||w*h>40000000)throw Error('Фото слишком большое.');
        const scale=Math.min(1,2048/Math.max(w,h));canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
        const c=ctx();if(!c)throw Error('Редактор недоступен.');c.fillStyle='#fff';c.fillRect(0,0,canvas.width,canvas.height);c.drawImage(image,0,0,canvas.width,canvas.height);ready=true;apply.disabled=false;modeSet('draw');
      }catch(e){info.textContent=e.message;}finally{if(sourceUrl){URL.revokeObjectURL(sourceUrl);sourceUrl=null;}}};
      image.onerror=()=>{if(live())info.textContent='Не удалось открыть фото.';};image.src=sourceUrl;
    }catch(_){info.textContent='Не удалось открыть фото.';}
  }
  function chooseFiles(files){const all=Array.from(files||[]);if(all.length<=1){chooseFile(all[0]);return;}if(all.length>10||all.some(f=>!f.size||!['image/jpeg','image/png'].includes(f.type))||all.reduce((n,f)=>n+f.size,0)>MAX_FILE){status.textContent='Альбом: 2–10 JPEG/PNG, суммарно до 8 МиБ.';clearFile();return;}clearFile();albumFiles=all;selectedFile=all[0];fileChip.append(el('span','Альбом: '+all.length+' фото'),icon('close','Убрать вложение',clearFile));fileChip.hidden=false;input.placeholder='Подпись (необязательно)';status.textContent='';resizeComposer();}
  let localUpload=null;
  function cancelLocalUpload(){
    const job=localUpload;if(!job)return;job.cancelled=true;try{job.reader?.abort();}catch(_){}job.panel.remove();localUpload=null;preparingUpload=false;
  }
  function beginLocalUpload(g){
    cancelLocalUpload();
    const panel=el('div',undefined,'nt-item'),label=el('div','Подготовка вложения…','nt-meta'),bar=el('progress',undefined,'nt-upload-progress');
    bar.max=100;bar.value=0;bar.setAttribute('aria-label','Подготовка вложения');
    const job={g,panel,label,bar,cancelled:false,reader:null};
    const cancel=action('Отменить подготовку',()=>{if(localUpload!==job||!active(g))return;cancelLocalUpload();status.textContent='Подготовка отменена. Вложение сохранено.';resizeComposer();});
    panel.append(label,bar,cancel);composer.prepend(panel);localUpload=job;preparingUpload=true;resizeComposer();return job;
  }
  function finishLocalUpload(job){if(localUpload!==job)return;localUpload=null;job.panel.remove();preparingUpload=false;if(mode==='chat')resizeComposer();}
  function readUploadBytes(f,job,base=0,total=f.size){
    return new Promise((resolve,reject)=>{
      if(job.cancelled||localUpload!==job){reject(Error('Отменено'));return;}
      const progress=n=>{if(localUpload!==job||job.cancelled)return;const percent=Math.min(100,Math.round((base+n)/Math.max(1,total)*100));job.bar.value=percent;job.label.textContent='Подготовка · '+percent+'%';};
      if(!(f instanceof Blob)&&typeof f.arrayBuffer==='function'){Promise.resolve().then(()=>f.arrayBuffer()).then(buf=>{progress(f.size);resolve(buf);},reject);return;}
      const reader=new FileReader();job.reader=reader;
      reader.onprogress=e=>progress(e.loaded);reader.onload=()=>{job.reader=null;progress(f.size);resolve(reader.result);};
      reader.onerror=()=>{job.reader=null;reject(Error('Не удалось прочитать файл.'));};reader.onabort=()=>{job.reader=null;reject(Error('Отменено'));};
      reader.readAsArrayBuffer(f);
    });
  }
  async function uploadAlbum(){
    if(busy||preparingUpload||mode!=='chat'||albumFiles.length<2)return;
    const g=epoch,p=peer,files=[...albumFiles],caption=input.value,target=reply,version=draftVersions.get(p)||0;
    if(caption.length>1024){status.textContent='Подпись — не более 1024 символов.';return;}
    const job=beginLocalUpload(g),payload=[],total=files.reduce((n,f)=>n+f.size,0);let processed=0;
    try{for(const f of files){
      if(!active(g)||job.cancelled||localUpload!==job)return;
      const bytes=new Uint8Array(await readUploadBytes(f,job,processed,total));if(bytes.length!==f.size)throw Error('Файл прочитан не полностью.');
      if(job.cancelled||localUpload!==job)return;
      let raw='';for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
      payload.push({name:f.name,base64:btoa(raw)});processed+=f.size;
    }}catch(e){if(active(g)&&!job.cancelled)report(e);return;}finally{finishLocalUpload(job);}
    if(!active(g)||job.cancelled||albumFiles.length!==files.length||!files.every((f,i)=>f===albumFiles[i]))return;
    await mutate('album',{files:payload,text:caption,...(target?{reply_to:target}:{})},()=>{clearSentDraft(p,version,caption);if(active(g)){if(reply===target)reply=null;if(albumFiles.length===files.length&&albumFiles.every((f,i)=>f===files[i]))clearFile();refreshContext();resizeComposer();}});
  }
  function resizeComposer(){
    if(mode!=='chat'||!input||!sendButton||!recordButton)return;
    const measureKey=input.value+'\u0000'+input.clientWidth;
    if(input._npMeasure!==measureKey){input._npMeasure=measureKey;input.style.height='auto';input.style.height=Math.min(120,Math.max(44,input.scrollHeight))+'px';}
    const hasAttachment=Boolean(selectedFile&&!editing);
    const has=hasAttachment||Boolean(input.value.trim());
    const canRecord=Boolean(recordButton.dataset.supported),capturing=Boolean(recording||recordRequest);
    sendButton.hidden=capturing||(!has&&!editing&&canRecord);
    recordButton.hidden=(!canRecord||has||editing||recording?.kind==='video')&&!recordRequest&&recording?.kind!=='audio';
    if(recording?.kind==='video'||recordRequest?.kind==='video')recordButton.hidden=true;
    if(videoButton){videoButton.hidden=(!videoButton.dataset.supported||!canRecord||has||editing||recording?.kind==='audio'||recordRequest?.kind==='audio')&&recording?.kind!=='video';videoButton.disabled=busy||preparingUpload||Boolean(recordRequest);}
    recordButton.disabled=busy||preparingUpload||Boolean(recordRequest);
    const sendLabel=recordedKind==='audio'?'Отправить голосовое':recordedKind==='video'?'Отправить видеосообщение':hasAttachment?'Отправить файл':'Отправить';
    sendButton.setAttribute('aria-label',sendLabel);
    sendButton.title=sendLabel;
    const cancel=composer.querySelector('.nt-record-cancel');if(cancel)cancel.hidden=!capturing;
    input.readOnly=capturing||Boolean(editing&&busy);
    sendButton.disabled=offlineNow||busy||preparingUpload||!has||capturing;
    if(attachButton)attachButton.disabled=Boolean(editing||capturing)||busy||preparingUpload;
    if(fileChip)for(const button of fileChip.querySelectorAll('button,input'))button.disabled=busy||preparingUpload;
    if(deliveryPanel)for(const button of deliveryPanel.querySelectorAll('button'))button.disabled=offlineNow||busy||preparingUpload||capturing;
    syncDown();
  }
  function readFileBytes(f){
    const fallback=()=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(Error('Не удалось прочитать файл. Выбери его повторно.'));reader.onabort=()=>reject(Error('Чтение файла отменено.'));reader.readAsArrayBuffer(f);});
    return typeof f.arrayBuffer==='function'?Promise.resolve().then(()=>f.arrayBuffer()).catch(fallback):fallback();
  }
  async function upload(f,voice=false,capture=null){
    if(busy||preparingUpload){status.textContent='Выполняется другой запрос, попробуй отправить ещё раз.';return;}
    if(mode!=='chat'||!f||f.size===0||f.size>MAX_FILE){status.textContent='Файл недоступен или превышает 8 МиБ.';return;}
    const g=epoch,p=peer,originalText=input.value,caption=originalText.trim()?originalText:'',target=reply,chosenAtStart=selectedFile===f,version=draftVersions.get(p)||0,trim=capture&&recordedTrim?{...recordedTrim}:null;
    if(capture==='video'&&caption){status.textContent='Круглое видеосообщение отправляется без подписи. Отправь текст отдельно.';return;}
    if(caption.length>1024){status.textContent='Подпись к файлу — не более 1024 символов.';return;}
    const job=beginLocalUpload(g);status.textContent='Подготовка вложения…';let buf;
    try{buf=new Uint8Array(await readUploadBytes(f,job));if(buf.length!==f.size||!buf.length||buf.length>MAX_FILE)throw Error('Не удалось прочитать вложение полностью.');}catch(e){if(active(g)&&!job.cancelled)report(e);return;}finally{finishLocalUpload(job);}
    if(!active(g)||job.cancelled||(chosenAtStart&&selectedFile!==f))return;
    if(busy){status.textContent='Выполняется другой запрос, попробуй отправить ещё раз.';return;}
    let binary='';for(let i=0;i<buf.length;i+=16384)binary+=String.fromCharCode(...buf.subarray(i,i+16384));
    status.textContent='Отправка вложения…';
    await mutate('upload',{name:f.name,base64:btoa(binary),text:caption,voice,...(capture?{capture}:{}),...(trim?{trim}:{}),...(!voice&&!capture&&forceDocument?{force_document:true}:{}),...(target?{reply_to:target}:{})},()=>{
      clearSentDraft(p,version,originalText);if(active(g)){if(reply===target)reply=null;if(selectedFile===f)clearFile();refreshContext();resizeComposer();body.scrollTop=body.scrollHeight;syncDown();}
    });
  }
  async function send(){
    if(busy||preparingUpload||recording||recordRequest||mode!=='chat')return;
    if(albumFiles.length>1&&!editing){await uploadAlbum();return;}
    if(selectedFile&&!editing){await upload(selectedFile,false,recordedKind);return;}
    const value=input.value;if(!value.trim())return;const was=editing,target=reply,g=epoch,p=peer,format=markdown,version=draftVersions.get(p)||0;
    await mutate(was?'edit':'send',{text:value,...(format?{format:'markdown'}:{}),...(was?{message_id:was}:target?{reply_to:target}:{})},()=>{
      const unchanged=(draftVersions.get(p)||0)===version;
      if(!was)clearSentDraft(p,version,value);if(active(g)){if(was)input.value=drafts.get(p)||'';if(unchanged||was){markdown=false;editing=null;if(reply===target)reply=null;refreshContext();}resizeComposer();body.scrollTop=body.scrollHeight;syncDown();}
    });
  }
  function recordingError(e,kind){
    const device=kind==='video'?'Камера или микрофон':'Микрофон';
    if(e?.name==='NotAllowedError'||e?.name==='SecurityError')return device+': доступ отклонён. Проверь разрешения NPCore и системный переключатель доступа в Android.';
    if(e?.name==='NotReadableError'||e?.name==='AbortError')return device+': устройство занято или недоступно. Закрой другие приложения записи.';
    if(e?.name==='NotFoundError'||e?.name==='OverconstrainedError')return device+': подходящее устройство не найдено.';
    return 'Не удалось начать запись. Проверь поддержку записи в Android System WebView.';
  }
  function installTrimEditor(media,source,kind){
    const g=epoch,panel=el('div',undefined,'nt-trim-editor');
    const header=el('div',undefined,'nt-trim-header'),summary=el('strong','','nt-trim-summary');
    header.append(el('span','Обрезка записи'),summary);
    const rail=el('div',undefined,'nt-trim-rail'),track=el('div',undefined,'nt-trim-track');
    const selection=el('div',undefined,'nt-trim-selection'),playhead=el('div',undefined,'nt-trim-playhead');
    const start=el('button',undefined,'nt-trim-handle nt-trim-start'),end=el('button',undefined,'nt-trim-handle nt-trim-end');
    const allowed=()=>active(g)&&selectedFile===source&&panel.isConnected&&duration>0&&!busy&&!preparingUpload&&!document.hidden;
    const time=ms=>{ms=Math.max(0,Math.floor(ms));const sec=Math.floor(ms/1000);return Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')+'.'+Math.floor(ms%1000/100);};
    let duration=0,from=0,to=0,segment=false,drag=null,chosen='start';
    for(const [handle,label] of [[start,'Начало обрезки'],[end,'Конец обрезки']]){
      handle.type='button';handle.setAttribute('role','slider');handle.setAttribute('aria-label',label);
      handle.setAttribute('aria-orientation','horizontal');handle.append(el('span','‖')); 
    }
    const startLabel=el('span','0:00.0'),endLabel=el('span','0:00.0'),total=el('span','0:00.0');
    const ruler=el('div',undefined,'nt-trim-ruler');ruler.append(el('span','0:00'),total);
    const visual=el('div',undefined,'nt-trim-visual');
    track.append(visual,selection,playhead,start,end);rail.append(track);
    let visualStarted=false;
    const visualLive=()=>active(g)&&selectedFile===source&&panel.isConnected;
    async function buildVisual(){
      if(visualStarted||!visualLive())return;visualStarted=true;
      if(kind==='audio'){
        try{const data=new Uint8Array(await readFileBytes(source)),peaks=await realWaveform(data,visualLive);
          if(peaks&&visualLive())drawWave(visual,peaks);
        }catch(_){}
      }else{
        const video=el('video');video.muted=true;video.preload='auto';video.playsInline=true;
        const url=URL.createObjectURL(source);let cancelled=false;
        const dispose=()=>{if(cancelled)return;cancelled=true;try{video.pause();video.removeAttribute('src');video.load();}catch(_){}URL.revokeObjectURL(url);};
        trimVisualCleanup=dispose;
        const wait=(event,apply)=>new Promise((resolve,reject)=>{
          let timer;
          const finish=ok=>{clearTimeout(timer);video.removeEventListener(event,on);video.removeEventListener('error',err);ok?resolve():reject(Error('Кадр недоступен'));};
          const on=()=>finish(true),err=()=>finish(false);
          video.addEventListener(event,on,{once:true});video.addEventListener('error',err,{once:true});
          timer=setTimeout(err,1800);try{apply();}catch(_){err();}
        });
        try{
          await wait('loadeddata',()=>{video.src=url;});
          if(!visualLive()||cancelled||!video.videoWidth||!video.videoHeight)return;
          for(let i=0;i<6;i++){
            if(!visualLive()||cancelled)break;
            const t=video.duration*(i+.5)/6;
            if(!Number.isFinite(t))break;
            if(Math.abs(video.currentTime-t)>.015)await wait('seeked',()=>{video.currentTime=t;});
            if(!visualLive()||cancelled)break;
            const c=el('canvas');c.width=80;c.height=64;const ctx=c.getContext('2d');if(!ctx)break;
            const scale=Math.max(c.width/video.videoWidth,c.height/video.videoHeight),w=video.videoWidth*scale,h=video.videoHeight*scale;
            ctx.drawImage(video,(c.width-w)/2,(c.height-h)/2,w,h);visual.append(c);
          }
        }catch(_){}finally{dispose();if(trimVisualCleanup===dispose)trimVisualCleanup=null;}
      }
    }
    const preview=action(kind==='video'?'Просмотреть фрагмент':'Прослушать фрагмент',()=>{
      if(!allowed())return;
      if(segment){stopPlayback();return;}
      try{
        segment=true;media.currentTime=from/1000;
        preview.textContent='Пауза';media.play()?.catch(()=>{segment=false;restorePreviewLabel();});
      }catch(_){segment=false;restorePreviewLabel();}
    });
    preview.classList.add('nt-trim-preview');
    const restorePreviewLabel=()=>{preview.textContent=kind==='video'?'Просмотреть фрагмент':'Прослушать фрагмент';};
    function stopPlayback(){
      segment=false;restorePreviewLabel();try{media.pause();}catch(_){}
    }
    const reset=action('Сбросить обрезку',()=>{if(!allowed())return;from=0;to=duration;update('start');});
    const retry=action('Записать заново',()=>{if(!allowed()||!confirm('Удалить эту запись и начать заново?'))return;clearFile();recordMedia(g,kind);});
    const buttons=el('div',undefined,'nt-trim-actions');buttons.append(preview,reset,retry);
    function fineGroup(which,label,value){
      const group=el('div',undefined,'nt-trim-fine'),caption=el('div',label,'nt-trim-caption'),row=el('div',undefined,'nt-trim-fine-row');
      const minus=action('−',()=>move(which,(which==='start'?from:to)-100)),plus=action('+',()=>move(which,(which==='start'?from:to)+100));
      minus.setAttribute('aria-label',label+' −0,1 с');plus.setAttribute('aria-label',label+' +0,1 с');
      row.append(minus,value,plus);group.append(caption,row);return group;
    }
    const fine=el('div',undefined,'nt-trim-fine-grid');
    fine.append(fineGroup('start','Начало',startLabel),fineGroup('end','Конец',endLabel));
    function paintPosition(){
      if(!duration)return;const pos=Math.max(0,Math.min(duration,(Number(media.currentTime)||0)*1000));
      playhead.style.left=(pos/duration*100)+'%';
    }
    function update(which,seek=true){
      const left=from/duration*100,right=to/duration*100;
      start.style.left=left+'%';end.style.left=right+'%';
      selection.style.left=left+'%';selection.style.width=(right-left)+'%';
      start.classList.toggle('nt-trim-chosen',which==='start');end.classList.toggle('nt-trim-chosen',which==='end');
      chosen=which;
      startLabel.textContent=time(from);endLabel.textContent=time(to);
      summary.textContent=time(to-from)+' / '+time(duration);
      for(const [handle,value,min,max] of [[start,from,0,to-500],[end,to,from+500,duration]]){
        handle.setAttribute('aria-valuemin',String(min));handle.setAttribute('aria-valuemax',String(max));
        handle.setAttribute('aria-valuenow',String(value));handle.setAttribute('aria-valuetext',time(value));
      }
      recordedTrim=from===0&&to===duration?null:{start_ms:from,end_ms:to};
      if(segment||!media.paused)stopPlayback();
      if(seek){try{media.currentTime=(which==='end'?Math.max(from,to-100):from)/1000;}catch(_){}paintPosition();}
    }
    function move(which,value,seek=true){
      if(!allowed()||!Number.isFinite(value))return;
      value=Math.round(value);
      if(which==='start')from=Math.max(0,Math.min(to-500,value));
      else to=Math.min(duration,Math.max(from+500,value));
      update(which,seek);
    }
    function position(event){
      const bounds=track.getBoundingClientRect();
      if(bounds.width<=0)return null;
      return Math.max(0,Math.min(duration,(event.clientX-bounds.left)/bounds.width*duration));
    }
    rail.addEventListener('pointerdown',event=>{
      if(!allowed()||drag||event.button!==0)return;
      const pos=position(event);if(pos===null)return;
      const target=event.target;
      const which=start.contains(target)?'start':end.contains(target)?'end':Math.abs(pos-from)===Math.abs(pos-to)?chosen:Math.abs(pos-from)<Math.abs(pos-to)?'start':'end';
      drag={id:event.pointerId,which,offset:start.contains(target)||end.contains(target)?pos-(which==='start'?from:to):0};
      try{rail.setPointerCapture(event.pointerId);}catch(_){}
      if(!start.contains(target)&&!end.contains(target))move(which,pos);
      else{chosen=which;start.classList.toggle('nt-trim-chosen',which==='start');end.classList.toggle('nt-trim-chosen',which==='end');}
      event.preventDefault();event.stopPropagation();
    });
    rail.addEventListener('pointermove',event=>{
      if(!drag||drag.id!==event.pointerId)return;const pos=position(event);if(pos!==null)move(drag.which,pos-drag.offset,false);
      event.preventDefault();event.stopPropagation();
    });
    const finishDrag=event=>{if(drag?.id===event.pointerId){const which=drag.which;drag=null;if(allowed())update(which);try{rail.releasePointerCapture(event.pointerId);}catch(_){}event.stopPropagation();}};
    for(const event of ['pointerup','pointercancel','lostpointercapture'])rail.addEventListener(event,finishDrag);
    for(const [handle,which] of [[start,'start'],[end,'end']]){
      handle.addEventListener('keydown',event=>{
        let val=which==='start'?from:to;
        if(event.key==='ArrowLeft'||event.key==='ArrowDown')val-=event.shiftKey?1000:100;
        else if(event.key==='ArrowRight'||event.key==='ArrowUp')val+=event.shiftKey?1000:100;
        else if(event.key==='Home')val=which==='start'?0:from+500;
        else if(event.key==='End')val=which==='end'?duration:to-500;
        else return;
        event.preventDefault();event.stopPropagation();move(which,val);
      });
    }
    function ready(){
      if(!active(g)||selectedFile!==source||!panel.isConnected||duration)return;
      const ms=Math.floor(media.duration*1000),limit=kind==='audio'?121000:46000;
      if(!Number.isFinite(ms)||ms<500||ms>limit)return;
      duration=ms;from=0;to=ms;total.textContent=time(ms);panel.hidden=false;update('start');void buildVisual();
    }
    media.addEventListener('timeupdate',()=>{if(!active(g)||selectedFile!==source)return;if(segment&&media.currentTime>=to/1000){stopPlayback();media.currentTime=from/1000;}paintPosition();});
    media.addEventListener('pause',()=>{if(media.paused&&segment){segment=false;restorePreviewLabel();}});
    media.addEventListener('ended',()=>{segment=false;restorePreviewLabel();paintPosition();});
    panel.append(header,rail,ruler,fine,buttons);panel.hidden=true;fileChip.append(panel);
    media.addEventListener('loadedmetadata',ready);media.addEventListener('durationchange',ready);ready();
  }
  function stageRecording(blob,kind){
    const type=blob.type.toLowerCase(),ext=type.includes('ogg')?'ogg':type.includes('mp4')?(kind==='audio'?'m4a':'mp4'):'webm';
    if(!blob.size||blob.size>MAX_FILE){status.textContent='Запись пустая или превышает 8 МиБ.';return;}
    chooseFile(new File([blob],(kind==='audio'?'voice.':'video.')+ext,{type:blob.type}));
    if(!selectedFile)return;
    recordedKind=kind;
    try{
      localPreviewUrl=URL.createObjectURL(selectedFile);
      const media=el(kind==='audio'?'audio':'video');media.src=localPreviewUrl;media.controls=true;media.preload='metadata';media.playsInline=true;
      const header=el('div',undefined,'nt-recording-header');
      header.append(...fileChip.childNodes);
      const mediaRow=el('div',undefined,'nt-recording-media');mediaRow.append(media);
      fileChip.classList.add('nt-recording-draft');
      fileChip.append(header,mediaRow);
      installTrimEditor(media,selectedFile,kind);
    }catch(_){releaseLocalPreview();}
    status.textContent='Запись готова. Выбери фрагмент и отправь.';
    resizeComposer();
  }
  async function recordNative(g,kind){
    const req={kind,nativeId:null};recordRequest=req;resizeComposer();
    const valid=()=>recordRequest===req&&active(g)&&!document.hidden;
    try{
      const answer=nativeRecordCommand('begin:'+kind);
      if(!/^ok:[a-f0-9-]{36}$/.test(answer||''))throw Error('Не удалось открыть нативную запись.');
      req.nativeId=answer.slice(3);
      status.textContent='Запись в окне Android. Отправка только после предпросмотра.';
      let result;
      while(valid()){
        result=nativeRecordCommand('state:'+req.nativeId);
        if(result!=='pending'&&result!=='recording')break;
        await new Promise(resolve=>setTimeout(resolve,150));
      }
      if(!valid())return;
      if(result==='cancelled'||result===null){status.textContent='Запись отменена';return;}
      if(!/^ready:\d+$/.test(result||'')){
        const reasons={permission:'Доступ Android отклонён',camera:'Не удалось открыть фронтальную камеру',microphone:'Не удалось открыть микрофон',prepare:'Не удалось подготовить нативный кодек',start:'Android не начал запись',stop:'Запись слишком короткая или не завершилась',surface:'Камера потеряла поверхность предпросмотра',recorder:'Ошибка нативного MediaRecorder'};
        throw Error((reasons[(result||'').split(':')[1]]||'Не удалось выполнить нативную запись')+'.');
      }
      const size=Number(result.slice(6)),chunk=48*1024;
      if(!Number.isSafeInteger(size)||size<1||size>MAX_FILE)throw Error('Неверный размер записи.');
      const bytes=new Uint8Array(size);
      for(let offset=0;offset<size;offset+=chunk){
        if(!valid())return;
        const data=atob(nativeRecordCommand('read:'+req.nativeId+':'+offset)||'');
        if(data.length!==Math.min(chunk,size-offset))throw Error('Не удалось полностью прочитать запись.');
        for(let i=0;i<data.length;i++)bytes[offset+i]=data.charCodeAt(i);
        if(offset&&offset%(chunk*8)===0)await new Promise(resolve=>setTimeout(resolve,0));
      }
      if(valid())stageRecording(new Blob([bytes],{type:kind==='audio'?'audio/mp4':'video/mp4'}),kind);
    }catch(e){if(valid())status.textContent=e.message||'Ошибка нативной записи.';}
    finally{
      if(req.nativeId)try{nativeRecordCommand('cancel:'+req.nativeId);}catch(_){}
      if(recordRequest===req)recordRequest=null;
      if(active(g))resizeComposer();
    }
  }
  async function recordMedia(g,kind){
    if(recording){if(recording.kind===kind)try{recording.rec.stop();}catch(_){}return;}
    if(recordRequest||!active(g)||document.hidden||busy||preparingUpload||editing||selectedFile)return;
    if(/\bNPCoreAndroidMedia\/1\b/.test(navigator.userAgent)){
      let permission;try{permission=prompt('NPCore:media-permissions:v1',kind);}catch(_){}
      if(permission!=='ok'){status.textContent=permission==='permission'?'Подтверди разрешения Android, затем нажми запись ещё раз.':permission==='busy'?'Дождись завершения запроса разрешения.':'Не удалось проверить разрешения. Открой настройки NPCore в Android.';return;}
    }
    if(nativeRecording){await recordNative(g,kind);return;}
    const request={kind};recordRequest=request;resizeComposer();status.textContent='Подключение '+(kind==='audio'?'микрофона':'камеры и микрофона')+'…';
    let stream=null;
    try{
      stream=await navigator.mediaDevices.getUserMedia({audio:true,video:kind==='video'?{facingMode:{ideal:'user'},width:{ideal:480,max:640},height:{ideal:480,max:640},frameRate:{ideal:20,max:24}}:false});
      if(recordRequest!==request||!active(g)||document.hidden){stream.getTracks().forEach(t=>t.stop());return;}
      const formats=kind==='audio'?['audio/ogg;codecs=opus','audio/webm;codecs=opus','audio/mp4']:['video/mp4','video/webm;codecs=vp8,opus','video/webm'];
      const mime=formats.find(x=>MediaRecorder.isTypeSupported(x));
      const opts={audioBitsPerSecond:64000,...(kind==='video'?{videoBitsPerSecond:650000}:{})};
      const rec=new MediaRecorder(stream,{...opts,...(mime?{mimeType:mime}:{})});
      const chunks=[],state={kind,stream,rec,cancel:false,timer:null};recording=state;recordRequest=null;
      let total=0;const start=Date.now(),limit=kind==='video'?45:120;
      const button=kind==='audio'?recordButton:videoButton;
      const label=el('span','Запись 0:00');recordPanel.replaceChildren(label);recordPanel.hidden=false;
      if(kind==='video'){const v=el('video');v.srcObject=stream;v.muted=true;v.autoplay=true;v.playsInline=true;v.style.cssText='width:144px;height:144px;object-fit:cover;border-radius:50%';recordPanel.prepend(v);v.play()?.catch(()=>{});}
      rec.ondataavailable=e=>{if(state.cancel)return;total+=e.data.size;if(total>MAX_FILE){state.cancel=true;if(rec.state!=='inactive')rec.stop();}else if(e.data.size)chunks.push(e.data);};
      rec.onstop=()=>{
        clearInterval(state.timer);stream.getTracks().forEach(t=>t.stop());
        if(recording!==state)return;
        recording=null;recordPanel.replaceChildren();recordPanel.hidden=true;
        setIcon(button,kind==='audio'?'mic':'camera');button.setAttribute('aria-label',kind==='audio'?'Записать голосовое':'Записать видео');button.title=button.getAttribute('aria-label');
        if(!active(g)||document.hidden)return;
        resizeComposer();
        if(state.cancel){status.textContent=total>MAX_FILE?'Запись превышает 8 МиБ.':'Запись отменена';return;}
        stageRecording(new Blob(chunks,{type:rec.mimeType||chunks[0]?.type||mime||''}),kind);
      };
      rec.onerror=()=>{if(recording===state){stopRecording();if(active(g))status.textContent='Ошибка записи. Попробуй ещё раз.';}};
      rec.start(500);setIcon(button,'stop');button.setAttribute('aria-label','Остановить запись');button.title='Остановить запись';
      state.timer=setInterval(()=>{const sec=Math.floor((Date.now()-start)/1000);label.textContent='Запись '+Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0')+' / '+limit+' с';if(sec>=limit&&rec.state!=='inactive')rec.stop();},250);
      status.textContent='Идёт запись. Нажми квадрат для остановки.';resizeComposer();
    }catch(e){if(stream)stream.getTracks().forEach(t=>t.stop());if(recording?.stream===stream)stopRecording();if(active(g)&&(recordRequest===request||recording===null&&stream!==null)&&!document.hidden)status.textContent=recordingError(e,kind);}
    finally{if(recordRequest===request)recordRequest=null;if(active(g))resizeComposer();}
  }
  function showChat(chat,jumpUnread=false,targetId=null){
    if(chat.forum){if(forumAvailable)void showForum(chat);else status.textContent='Топики пока недоступны.';return;}
    const g=change('chat');peer=chat.peer_id;currentChat=chat;title.textContent=chat.title;title.title=chat.title;chatPresence=chat.presence||null;chatPresenceAt=Date.now();paintPresence(subtitle,chatPresence,chatPresenceAt,'Telegram');rows=new Map();oldest=0;reply=null;editing=null;search='';readOutbox=null;
    const a=avatar(chat.title,chat.peer_id);headerAvatar.replaceChildren(...a.childNodes);headerAvatar.dataset.color=a.dataset.color;delete headerAvatar.dataset.avatarKey;if(a.dataset.saved)headerAvatar.dataset.saved=a.dataset.saved;else delete headerAvatar.dataset.saved;headerAvatar.hidden=false;loadAvatar(headerAvatar,chat);
    searchBox=el('input');searchBox.className='nt-input';searchBox.type='search';searchBox.placeholder='Поиск в переписке';
    const runSearch=()=>setChatSearch(searchBox.value.trim());
    searchBox.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();runSearch();}});
    const stepSearch=step=>{const matches=[...rows.keys()].sort((a,b)=>a-b);if(!search||!matches.length)return;searchIndex=searchIndex<0?(step>0?0:matches.length-1):(searchIndex+step+matches.length)%matches.length;highlight(rows.get(matches[searchIndex]).node);status.textContent=(searchIndex+1)+' / '+matches.length;};
    searchBar.append(searchBox,icon('search','Найти',runSearch),icon('back','Предыдущий результат',()=>stepSearch(-1)),icon('down','Следующий результат',()=>stepSearch(1)),icon('close','Закрыть поиск',toggleSearch));
    more=action('Загрузить предыдущие',()=>history({older:true}));more.classList.add('nt-history-more');more.hidden=true;
    messages=el('div',undefined,'nt-chat');deliveryPanel=el('div',undefined,'nt-delivery-panel');body.append(more,messages,deliveryPanel);
    context=el('div',undefined,'nt-compose-context');context.hidden=true;
    fileChip=el('div',undefined,'nt-file-chip');fileChip.hidden=true;
    input=el('textarea');input.className='nt-input';input.rows=1;input.maxLength=4096;input.placeholder='Сообщение';input.value=draftPending.has(peer)?draftPending.get(peer):drafts.get(peer)||'';
    input.setAttribute('aria-label','Сообщение');
    input.addEventListener('input',()=>{if(!editing)rememberDraft(peer,input.value);resizeComposer();});
    input.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();send();}});
    file=el('input');file.type='file';file.multiple=true;file.className='nt-file';file.setAttribute('aria-label','Выбрать вложение');
    file.addEventListener('change',()=>chooseFiles(file.files));
    attachButton=icon('attach','Прикрепить файл',()=>file.click());
    sendButton=icon('send','Отправить',send);sendButton.classList.add('nt-send');
    recordButton=icon('mic','Записать голосовое',()=>recordMedia(g,'audio'));recordButton.classList.add('nt-send');
    if(nativeRecording||window.MediaRecorder&&navigator.mediaDevices?.getUserMedia)recordButton.dataset.supported='1';
    videoButton=icon('camera','Записать видео',()=>recordMedia(g,'video'));videoButton.classList.add('nt-send');
    if(nativeRecording||/\bNPCoreAndroidMedia\/1\b/.test(navigator.userAgent)&&recordButton.dataset.supported)videoButton.dataset.supported='1';
    recordPanel=el('div',undefined,'nt-row');recordPanel.hidden=true;
    const cancelRecording=icon('close','Отменить запись',()=>{stopRecording();status.textContent='Запись отменена';});cancelRecording.classList.add('nt-record-cancel');cancelRecording.hidden=true;
    const composeRow=el('div',undefined,'nt-compose-row');const emojis=action('☺',()=>openMenu('Эмодзи',['😀','😂','❤️','👍','🔥','🎉','😊','😢','🙏','✅'].map(v=>({label:v,run:()=>{const a=input.selectionStart,b=input.selectionEnd;input.setRangeText(v,a,b,'end');input.dispatchEvent(new Event('input'));input.focus();}}))));emojis.setAttribute('aria-label','Эмодзи');emojis.classList.add('nt-icon');composeRow.append(attachButton,emojis,input,cancelRecording,recordButton,videoButton,sendButton);
    composer.append(context,recordPanel,fileChip,file,composeRow);resizeComposer();
    const saved=!targetId&&!jumpUnread?comfort.positions[peer]:null,p=peer;
    restoringPosition=Boolean(saved);
    void pollActivity();
    history({replace:true}).then(async()=>{if(!active(g))return;try{if(targetId)await jumpTo(targetId);else if(jumpUnread)await firstUnread();else if(saved)await restorePosition(g,p,saved);}finally{if(active(g))restoringPosition=false;}});
  }
  let forumGroup=null,forumState=null,forumDrafts=new Map(),forumPending=new Map(),forumPreviewUrl=null;
  function clearForumPreview(){if(forumPreviewUrl){URL.revokeObjectURL(forumPreviewUrl);forumPreviewUrl=null;}}
  function forumBack(){
    if(mode==='topic'&&forumGroup){if(forumState?.blocked?.()){status.textContent='Заверши отправку или убери вложение перед выходом.';return;}void showForum(forumGroup);return;}
    void showList();
  }
  function forumCall(group,action,args={}){
    return rpc('forum',{peer:group.peer_id,action,...args});
  }
  function forumField(placeholder){
    const field=el('input');field.className='nt-input';field.type='search';field.placeholder=placeholder;field.maxLength=256;return field;
  }
  function forumHeader(gen,group,topic){
    title.textContent=topic?topic.title:group.title;
    title.title=title.textContent;
    subtitle.textContent=topic?group.title:'Темы группы';
    findButton.hidden=true;menuButton.hidden=true;
    forumGroup=group;
    forumState={gen,group,topic};
  }
  function forumAlive(state){
    return active(state.gen)&&forumState===state&&!document.hidden;
  }
  async function showForum(group){
    const gen=change('forum');
    forumHeader(gen,group,null);
    const state=forumState,field=forumField('Поиск топиков'),tools=el('div',undefined,'nt-row nt-item'),list=el('div'),seen=new Set();
    let cursor=null,loading=false,query='',marking=false,knownUnread=0,unknownUnread=0;
    const more=action('Ещё топики',()=>load(false));more.hidden=true;
    const create=action('Создать топик',async()=>{
      const name=prompt('Название топика','');
      if(!name?.trim()||!forumAlive(state))return;
      if(!confirm('Создать топик в этой группе?'))return;
      create.disabled=true;
      try{const r=await forumCall(group,'create',{title:name.trim(),confirm:true});if(forumAlive(state)&&r.ok===true)await load(true);}
      catch(e){if(forumAlive(state))report(e);}finally{create.disabled=false;}
    });
    const readAll=action('Прочитать все темы',async()=>{
      if(marking||!forumAlive(state))return;
      if(privacy.read_lock){explainReadLock();return;}
      if(offlineNow){showConnection();return;}
      if(!confirm('Пометить прочитанными все темы этой группы в Telegram?'))return;
      marking=true;readAll.disabled=true;listReadPending.add(group.peer_id);
      try{
        status.textContent='Отмечаем темы прочитанными…';
        const r=await forumCall(group,'read_all',{confirm:true});
        if(!forumAlive(state))return;
        if(r?.ok!==true&&r?.partial!==true)throw Error('Telegram не подтвердил действие.');
        dirty=true;await load(true);
        if(forumAlive(state)&&r.partial===true)status.textContent='Не все темы подтверждены. Проверь счётчики и повтори при необходимости.';
      }catch(e){if(forumAlive(state))report(e);}
      finally{marking=false;readAll.disabled=false;listReadPending.delete(group.peer_id);}
    });
    tools.append(field,action('Найти',()=>load(true)),action('Обновить',()=>load(true)),readAll,create);
    body.append(tools,list,more);
    field.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();void load(true);}});
    async function load(reset){
      if(loading||!forumAlive(state))return;
      loading=true;more.disabled=true;status.textContent='Загрузка топиков…';
      try{
        if(reset){query=field.value.trim();cursor=null;}
        const r=await forumCall(group,'list',{query,...(cursor?{cursor}:{})});
        if(!forumAlive(state))return;
        if(!Array.isArray(r.topics))throw Error('Некорректный список топиков.');
        if(reset){list.replaceChildren();seen.clear();knownUnread=0;unknownUnread=0;}
        for(const topic of r.topics){
          if(!Number.isSafeInteger(topic.id)||topic.id<=0||typeof topic.title!=='string'||seen.has(topic.id))continue;
          seen.add(topic.id);
          const node=el('button',undefined,'nt-chat-row nt-topic-row');node.type='button';
          const main=el('div',undefined,'nt-chat-main');
          const count=Number.isSafeInteger(topic.unread)&&topic.unread>0?topic.unread:0;
          const unknown=!count&&topic.unread_unknown===true;
          knownUnread+=count;unknownUnread+=Number(unknown);
          const description=topic.hidden?'Скрытая тема':topic.closed?'Закрытый топик':'Открыть топик';
          main.append(el('div',(topic.pinned?'📌 ':'')+topic.title,'nt-chat-name'),
            el('div',description,'nt-chat-preview'));
          node.append(avatar(topic.title,String(topic.id)),main);
          const side=el('div',undefined,'nt-chat-side');
          if(count){
            const badge=el('span',String(Math.min(count,999))+(count>999?'+':''),'nt-unread');
            badge.setAttribute('aria-label',count+' непрочитанных сообщений');side.append(badge);
          }else if(unknown){
            const badge=el('span','•','nt-unread');badge.setAttribute('aria-label','Есть непрочитанные сообщения, точное число недоступно');side.append(badge);
          }
          if(count||unknown)node.append(side);
          node.setAttribute('aria-label',topic.title+(count?' · '+count+' непрочитанных':unknown?' · есть непрочитанные':''));
          node.onclick=()=>showTopic(group,topic,r.manage===true);
          list.append(node);
        }
        cursor=r.cursor||null;more.hidden=!cursor;
        const total=Number.isSafeInteger(r.group_unread)?r.group_unread:group.unread;
        status.textContent=!seen.size?'Топики не найдены.':!query&&!cursor&&total>knownUnread&&
          total>0?('Telegram сообщает '+total+' непрочитанных в группе; '+(knownUnread?knownUnread+' распределены по темам. ':'')+
          (unknownUnread?'Точки показывают темы с неизвестным точным числом.':'Остальные пока не распределены по темам.')):'';
      }catch(e){if(forumAlive(state))report(e);}finally{loading=false;more.disabled=false;}
    }
    state.refresh=()=>{if(!field.value.trim())void load(true);};
    await load(true);
  }
  function forumFileBase64(file){
    return new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>{const data=String(reader.result||''),pos=data.indexOf(',');if(pos<0)reject(Error('Некорректный файл.'));else resolve(data.slice(pos+1));};
      reader.onerror=()=>reject(Error('Не удалось прочитать файл.'));
      reader.readAsDataURL(file);
    });
  }
  async function showTopic(group,initial,manage,notice=null){
    const gen=change('topic');
    forumHeader(gen,group,initial);
    const state=forumState,key=group.peer_id+':'+initial.id;
    let topic=initial,cursor=0,query='',replyId=null,selectedFile=null,captureKind=null,loading=false,sending=false,editingSearch=false;
    const entries=new Map(),toolbar=el('div',undefined,'nt-row nt-item'),field=forumField('Поиск по топику'),
      list=el('div',undefined,'nt-chat'),more=action('Предыдущие сообщения',()=>load(false));
    const box=el('textarea');box.className='nt-input';box.rows=2;box.maxLength=4096;box.placeholder='Сообщение в топик';
    box.value=forumDrafts.get(key)||'';
    const attachment=el('input');attachment.type='file';attachment.setAttribute('aria-label','Вложение в топик');
    const note=el('div','','nt-meta'),replyNote=el('div','','nt-meta'),preview=el('div',undefined,'nt-attachment');
    const updateDraft=()=>{if(box.value)forumDrafts.set(key,box.value);else forumDrafts.delete(key);};
    box.addEventListener('input',updateDraft);
    const cancelReply=action('Отменить ответ',()=>{replyId=null;replyNote.textContent='';cancelReply.hidden=true;});
    cancelReply.hidden=true;
    attachment.onchange=()=>{
      const file=attachment.files?.[0];selectedFile=null;captureKind=null;preview.replaceChildren();clearForumPreview();
      if(file&&file.size>0&&file.size<=MAX_FILE){selectedFile=file;note.textContent=file.name;}
      else{attachment.value='';note.textContent=file?'Файл превышает 8 МБ или пуст.':'';}
    };
    const clearAttachment=action('Убрать вложение',()=>{selectedFile=null;captureKind=null;preview.replaceChildren();clearForumPreview();attachment.value='';note.textContent='';});
    const sendButton=action('Отправить в топик',sendTopic);
    const audio=action('Записать голосовое',()=>recordTopic('audio')),video=action('Записать видео',()=>recordTopic('video'));
    audio.hidden=video.hidden=!nativeRecording;
    async function recordTopic(kind){
      if(!forumAlive(state)||recordRequest||sending||selectedFile||topic.closed||topic.hidden)return;
      let permission;
      try{permission=prompt('NPCore:media-permissions:v1',kind);}catch(_){}
      if(permission!=='ok'){status.textContent='Разреши микрофон или камеру и повтори запись.';return;}
      const request={kind,nativeId:null};recordRequest=request;syncCompose();
      const valid=()=>forumAlive(state)&&recordRequest===request;
      try{
        const answer=nativeRecordCommand('begin:'+kind);
        if(!/^ok:[a-f0-9-]{36}$/.test(answer||''))throw Error('Не удалось начать запись.');
        request.nativeId=answer.slice(3);
        let result;
        while(valid()){
          result=nativeRecordCommand('state:'+request.nativeId);
          if(result!=='pending'&&result!=='recording')break;
          await new Promise(resolve=>setTimeout(resolve,150));
        }
        if(!valid()||result==='cancelled'||result===null)return;
        if(!/^ready:\d+$/.test(result||''))throw Error('Не удалось завершить запись.');
        const size=Number(result.slice(6)),chunk=48*1024;
        if(!Number.isSafeInteger(size)||size<=0||size>MAX_FILE)throw Error('Размер записи недопустим.');
        const bytes=new Uint8Array(size);
        for(let offset=0;offset<size;offset+=chunk){
          if(!valid())return;
          const data=atob(nativeRecordCommand('read:'+request.nativeId+':'+offset)||'');
          if(data.length!==Math.min(chunk,size-offset))throw Error('Не удалось прочитать запись.');
          for(let i=0;i<data.length;i++)bytes[offset+i]=data.charCodeAt(i);
          if(offset&&offset%(chunk*8)===0)await new Promise(resolve=>setTimeout(resolve,0));
        }
        if(!valid())return;
        selectedFile=new File([bytes],kind==='audio'?'voice.m4a':'video.mp4',{type:kind==='audio'?'audio/mp4':'video/mp4'});
        captureKind=kind;clearForumPreview();forumPreviewUrl=URL.createObjectURL(selectedFile);
        const media=el(kind==='audio'?'audio':'video');media.src=forumPreviewUrl;media.controls=true;media.preload='metadata';
        preview.replaceChildren(media);
        note.textContent='Запись готова. Проверь и нажми «Отправить в топик».';
      }catch(e){if(valid())status.textContent=e.message;}
      finally{if(request.nativeId)try{nativeRecordCommand('cancel:'+request.nativeId);}catch(_){}if(recordRequest===request)recordRequest=null;if(forumAlive(state))syncCompose();}
    }
    const readButton=action('Отметить топик прочитанным',async()=>{
      if(!forumAlive(state)||privacy.read_lock){status.textContent='Отметки прочтения отключены.';return;}
      if(!Number.isSafeInteger(topic.last_id)||topic.last_id<=0||!confirm('Отметить прочитанным только этот топик?'))return;
      await mutateTopic('read',{message_id:topic.last_id,confirm:true});
    });
    const menuAction=action('Настройки топика',()=>{
      const items=[
        {label:topic.pinned?'Открепить топик':'Закрепить топик',run:()=>mutateTopic('pin',{enabled:!topic.pinned,confirm:true})},
        {label:'Отключить уведомления Telegram',run:()=>mutateTopic('mute',{enabled:true,confirm:true})},
        {label:'Включить уведомления Telegram',run:()=>mutateTopic('mute',{enabled:false,confirm:true})}
      ];
      if(manage||topic.my){
        items.push({label:'Переименовать топик',run:()=>{const value=prompt('Название топика',topic.title);if(value?.trim())void mutateTopic('rename',{title:value.trim(),confirm:true});}});
        items.push({label:topic.closed?'Открыть топик':'Закрыть топик',run:()=>{if(confirm(topic.closed?'Открыть топик?':'Закрыть топик?'))void mutateTopic('close',{enabled:!topic.closed,confirm:true});}});
      }
      openMenu(topic.title,items);
    });
    toolbar.append(field,action('Найти',()=>{editingSearch=true;void load(true);}),action('Обновить',()=>load(true)),readButton,menuAction);
    field.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();editingSearch=true;void load(true);}};
    more.hidden=true;body.append(toolbar,more,list);
    composer.append(replyNote,cancelReply,box,attachment,note,preview,clearAttachment,audio,video,sendButton);
    function syncCompose(){
      const locked=topic.closed||topic.hidden||sending||Boolean(recordRequest);
      for(const node of [box,attachment,sendButton,clearAttachment,cancelReply,audio,video])node.disabled=locked;
      audio.disabled=video.disabled=locked||Boolean(selectedFile);
      if(topic.closed||topic.hidden)note.textContent='Топик закрыт или скрыт. Отправка отключена.';
    }
    function render(){
      const nodes=[];
      for(const m of [...entries.values()].sort((a,b)=>a.id-b.id)){
        const node=el('div',undefined,'nt-message'+(m.out?' out':''));
        node.dataset.messageId=String(m.id);
        if(!m.out&&m.sender_name)node.append(el('div',m.sender_name,'nt-sender'));
        if(m.reply_to&&m.reply_to!==topic.id)node.append(el('div','Ответ на сообщение #'+m.reply_to,'nt-meta'));
        node.append(el('div',String(m.text||''),'nt-text'));
        if(m.attachment){
          node.append(action('Скачать '+String(m.attachment.name||'файл'),async()=>{
            try{
              const r=await forumCall(group,'download',{topic_id:topic.id,message_id:m.id});
              if(!forumAlive(state))return;
              if(typeof r.base64!=='string'||r.base64.length>Math.ceil(MAX_FILE/3)*4)throw Error('Некорректное вложение.');
              const raw=atob(r.base64),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
              if(bytes.length>MAX_FILE)throw Error('Файл слишком большой.');
              saveBytes(bytes,String(r.name||'file'));
            }catch(e){if(forumAlive(state))report(e);}
          }));
        }
        if(m.reactions?.length)node.append(el('div',m.reactions.map(r=>r.emoji+' '+r.count).join('  '),'nt-meta'));
        const controls=el('div',undefined,'nt-row');
        if(!topic.closed&&!topic.hidden)controls.append(action('Ответить',()=>{replyId=m.id;replyNote.textContent='Ответ: '+String(m.text||m.attachment?.name||'Сообщение').slice(0,100);cancelReply.hidden=false;box.focus();}));
        controls.append(action('Реакция',()=>openMenu('Реакции',['👍','❤️','😂','🔥','👎',''].map(emoji=>({label:emoji||'Убрать реакцию',run:()=>mutateTopic('react',{message_id:m.id,emoji})})))));
        controls.append(action(m.pinned?'Открепить':'Закрепить',()=>{if(confirm(m.pinned?'Открепить сообщение?':'Закрепить сообщение?'))void mutateTopic('pin_message',{message_id:m.id,enabled:!m.pinned,confirm:true});}));
        node.append(controls,el('div',timeLabel(m.date),'nt-meta'));nodes.push(node);
      }
      list.replaceChildren(...nodes);
    }
    async function load(reset,merge=false){
      if(loading||!forumAlive(state))return;
      loading=true;more.disabled=true;
      try{
        if(reset){query=field.value.trim();if(!merge)cursor=0;}
        const r=await forumCall(group,'history',{topic_id:topic.id,offset:reset?0:cursor,query});
        if(!forumAlive(state))return;
        if(r.topic?.id!==topic.id||!Array.isArray(r.messages))throw Error('Топик не подтверждён.');
        topic=r.topic;title.textContent=topic.title;syncCompose();
        if(reset&&!merge)entries.clear();
        for(const m of r.messages)if(Number.isSafeInteger(m.id)&&m.id>0)entries.set(m.id,m);
        if(!merge||!cursor)cursor=r.next_offset||0;
        more.hidden=!cursor;render();status.textContent=entries.size?'':'Сообщений нет.';
      }catch(e){if(forumAlive(state))report(e);}finally{loading=false;more.disabled=false;}
    }
    async function mutateTopic(action,args){
      if(!forumAlive(state)||sending)return;
      try{
        const r=await forumCall(group,action,{topic_id:topic.id,...args});
        if(!forumAlive(state))return;
        if(r.ok!==true)throw Error('Telegram не подтвердил действие.');
        await load(true);
      }catch(e){if(forumAlive(state))report(e);}
    }
    async function sendTopic(){
      if(!forumAlive(state)||sending||topic.closed||topic.hidden||offlineNow)return;
      if(!selectedFile&&!box.value.trim())return;
      if(selectedFile&&replyId!==null){status.textContent='Для вложения сначала отмени ответ: файл будет отправлен в текущий топик.';return;}
      const text=box.value,file=selectedFile,reply=replyId,capture=captureKind;
      if(capture==='video'&&text.trim()){status.textContent='Видеосообщение отправляется без подписи.';return;}
      if(file&&text.length>1024){status.textContent='Подпись к файлу — не более 1024 символов.';return;}
      sending=true;syncCompose();status.textContent='Отправка…';
      try{
        const payload=file?{topic_id:topic.id,text,name:file.name,base64:await forumFileBase64(file),...(capture?{capture}:{})}:{topic_id:topic.id,text,...(reply?{reply_to:reply}:{})};
        if(!forumAlive(state))return;
        const signature=JSON.stringify([file?'upload':'send',payload]);
        let pending=forumPending.get(key);
        if(pending&&pending.signature!==signature)throw Error('Предыдущая отправка не подтверждена. Верни исходный текст или файл для безопасного повтора.');
        if(!pending){
          if(forumPending.size>=4)throw Error('Слишком много неподтверждённых отправок. Проверь историю.');
          pending={signature,id:Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('')};
          forumPending.set(key,pending);
        }
        const r=await forumCall(group,file?'upload':'send',{...payload,request_id:pending.id});
        if(r.ok!==true)throw Error('Telegram не подтвердил отправку.');
        forumPending.delete(key);
        if(forumDrafts.get(key)===text)forumDrafts.delete(key);
        if(!forumAlive(state))return;
        if(box.value===text)box.value='';updateDraft();replyId=null;replyNote.textContent='';cancelReply.hidden=true;
        selectedFile=null;captureKind=null;preview.replaceChildren();clearForumPreview();attachment.value='';note.textContent='';field.value='';editingSearch=false;
        await load(true);
      }catch(e){if(forumAlive(state))report(e);}
      finally{sending=false;if(forumAlive(state))syncCompose();}
    }
    state.blocked=()=>Boolean(sending||selectedFile||recordRequest);
    state.refresh=()=>{if(!sending&&!editingSearch&&!field.value.trim()&&!selectedFile&&!recordRequest)void load(true,true);};
    syncCompose();await load(true);
    if(!forumAlive(state)||!notice)return;
    if(notice.operation==='reply'&&!topic.closed&&!topic.hidden)box.focus();
    else if(notice.operation==='read'){
      if(privacy.read_lock){status.textContent='Отметки прочтения отключены.';return;}
      openMenu('Прочитать сообщения этого топика до уведомления?',[{label:'Подтвердить прочтение',run:()=>mutateTopic('read',{message_id:notice.message,confirm:true})}]);
    }else if(notice.operation==='mute'){
      openMenu('Отключить уведомления только этого топика?',[{label:'Отключить уведомления топика',run:()=>mutateTopic('mute',{enabled:true,confirm:true})}]);
    }
  }
  const nativeOwner=window.NPCoreAndroidUid;
  function notifyNavigation(){document.dispatchEvent(new Event('np-android-telegram-navigation'));}
  function recordVisit(){
    if(window.NPCoreAndroidUid!==nativeOwner)return;
    const key='personal_v2:'+nativeOwner+':recent_tab_v1:android-telegram';
    let at=Date.now();
    try{const saved=Number(window.localStorage.getItem(key));if(Number.isFinite(saved))at=Math.max(at,saved+1);}catch(_){}
    try{const recorded=window.NPMiniappNext?.recordTabVisit?.('android-telegram');if(Number.isFinite(recorded))at=Math.max(at,recorded);}catch(_){}
    entry.dataset.npLastVisit=String(at);entry.dataset.npVisitOwner=String(nativeOwner);
    try{window.localStorage.setItem(key,String(at));}catch(_){}
    notifyNavigation();
  }
  function open(){
    if(dialog.open||window.NPCoreAndroidUid!==nativeOwner)return;
    updateTheme();dialog.showModal();
    recordVisit();
    watchAvailable=false;chats8=false;outgoingIds=false;dirty=false;lastRefresh=Date.now();showConnection();if(userChats)void showUserLink();else showList();clearInterval(activityTimer);activityTimer=setInterval(()=>{void pollActivity();},2000);timer=setInterval(()=>{if(!dialog.open||document.hidden)return;if(window.NPCoreAndroidUid!==nativeOwner){selfPresence=undefined;paintSelfPresence();return;}repaintPresence();if(offlineNow)return;if(connectionLost){recoverConnection();return;}if(!watchAvailable)refreshLive(true);else refreshLive();},8000);}
  let pendingNativePeer=null;
  function applyNativePeerAction(operation,g,p){
    if(!active(g)||mode!=='chat'||peer!==p)return;
    if(operation==='reply'){input?.focus();return;}
    if(operation==='mute'){
      openMenu('Отключить уведомления NPCore для этого чата?',[
        {label:'Отключить уведомления',run:async()=>{
          if(!active(g)||peer!==p)return;
          try{const r=await rpc('notifications',{peer:p,enabled:false});if(r?.ok!==true)throw Error('Не удалось подтвердить настройку.');if(active(g)&&peer===p){currentChat.notifications=false;status.textContent='Уведомления NPCore для чата отключены.';}}
          catch(e){if(active(g)&&peer===p)report(e);}
        }}
      ]);return;
    }
    if(operation==='read'){
      if(privacy.read_lock){explainReadLock();return;}
      openMenu('Отметить этот чат прочитанным?',[
        {label:'Подтвердить прочтение',run:()=>{if(active(g)&&peer===p)void markOpenChatRead();}}
      ]);
    }
  }
  async function consumeNativePeer(){
    const request=pendingNativePeer;
    if(!request||mode!=='list'||!active(epoch)||document.hidden)return;
    pendingNativePeer=null;
    const g=epoch;
    try{
      const [selected,catalog]=await lists();
      if(!active(g)||mode!=='list'||busy||recording||recordRequest||preparingUpload||selectedFile||editing||viewer||menu)return;
      const chat=catalog.find(c=>c.peer_id===request.id);
      if(!chat||!selected.some(c=>c.peer_id===request.id)){status.textContent='Чат больше не выбран в NPCore.';return;}
      if(request.topic){
        if(!chat.forum||!forumAvailable){status.textContent='Топик недоступен.';return;}
        const r=await forumCall(chat,'resolve',{topic_id:request.topic,message_id:request.message});
        if(!active(g)||mode!=='list')return;
        if(r.topic?.id!==request.topic){status.textContent='Топик больше недоступен.';return;}
        await showTopic(chat,r.topic,r.manage===true,request);return;
      }
      showChat(chat);
      if(chat.forum){if(request.operation!=='open')status.textContent='Выбери нужный топик.';return;}
      applyNativePeerAction(request.operation,epoch,request.id);
    }catch(e){if(active(g))report(e);}
  }
  window.NPCoreTelegramOpenPeer=(id,operation='open')=>{
    if(window.NPCoreAndroidUid!==nativeOwner||typeof id!=='string'||!/^-?[1-9][0-9]{0,18}$/.test(id)||document.hidden||!['open','reply','read','mute'].includes(operation))return false;
    if(document.querySelector('.modal-overlay.show,.workspace-sheet,#workspace-sheet,#records-sheet,#attach-lightbox'))return false;
    if(dialog.open&&(busy||recording||recordRequest||preparingUpload||selectedFile||editing||viewer||menu||mode==='link'||mode==='settings'||mode==='global'))return false;
    if(pendingNativePeer||(mode==='topic'&&(forumState?.blocked?.()||forumDrafts.size)))return false;
    if(dialog.open&&mode==='chat'&&peer===id){applyNativePeerAction(operation,epoch,id);return true;}
    pendingNativePeer={id,operation};
    if(!dialog.open)open();
    else if(mode==='chat'||mode==='forum'||mode==='topic')void showList();
    else if(mode==='list'&&listRequest===null)void consumeNativePeer();
    return true;
  };
  window.NPCoreTelegramOpenTopic=(data,operation='open')=>{
    if(!data||typeof data.peer!=='string'||!/^-[1-9][0-9]{0,18}$/.test(data.peer)||!Number.isSafeInteger(data.topic)||data.topic<1||data.topic>2147483647||!Number.isSafeInteger(data.message)||data.message<1||data.message>2147483647)return false;
    if(window.NPCoreAndroidUid!==nativeOwner||document.hidden||!['open','reply','read','mute'].includes(operation)||pendingNativePeer||busy||recording||recordRequest||preparingUpload||selectedFile||editing||viewer||menu||mode==='link'||mode==='settings'||mode==='global')return false;
    if(document.querySelector('.modal-overlay.show,.workspace-sheet,#workspace-sheet,#records-sheet,#attach-lightbox'))return false;
    if(mode==='topic'&&(forumState?.blocked?.()||forumDrafts.size))return false;
    pendingNativePeer={id:data.peer,topic:data.topic,message:data.message,operation};
    if(!dialog.open)open();
    else if(mode==='list'&&listRequest===null)void consumeNativePeer();
    else if(mode!=='list')void showList();
    return true;
  };
  window.NPCoreTelegramBack=()=>{if(!dialog.open)return false;if(viewer){closeViewer();return true;}if(menu){closeMenu();return true;}if(!searchBar.hidden){toggleSearch();return true;}if(mode==='list'||mode==='link')dialog.close();else forumBack();return true;};
  dialog.addEventListener('cancel',e=>{if(viewer||menu||!searchBar.hidden||(mode!=='list'&&mode!=='link')){e.preventDefault();window.NPCoreTelegramBack();}});
  dialog.addEventListener('close',()=>{clearForumPreview();forumState=null;forumGroup=null;forumDrafts.clear();forumPending.clear();selfPresence=undefined;selfPresenceAt=0;pendingNativePeer=null;rememberPosition();clearTimeout(positionTimer);restoringPosition=false;cancelLocalUpload();clearDelivery();clearTimeout(linkTimer);linkTimer=null;clearTimeout(linkExpiryTimer);linkExpiryTimer=null;linkVisibility=null;if(userChats&&linkPending){linkPending=false;void rpc('link_cancel').catch(()=>{});}stopGlobalSearch?.();stopGlobalSearch=null;flushDrafts();draftsLoaded=false;offlinePanel?.remove();offlinePanel=null;offlineButton=null;filterBar?.remove();filterBar=null;folderBar?.remove();folderBar=null;epoch++;cancelScopedReads();clearInterval(timer);clearInterval(activityTimer);activityTimer=null;activityRequest=null;chatActivity=null;activityUntil=0;stopWatch();clearTimeout(olderTimer);clearTimeout(highlightTimer);stopRecording();releaseLocalPreview();clearMedia();closeMenu();rows.clear();drafts.clear();selection.clear();albumFiles=[];selectedFile=null;recordedKind=null;forceDocument=false;body.replaceChildren();composer.replaceChildren();clearAvatars();chatRows.clear();currentChat=null;status.textContent='';mode='';peer=null;notifyNavigation();});
  window.NPCoreTelegramSuspendRecording=()=>{stopRecording();if(recordedKind)clearFile();};
  document.addEventListener('visibilitychange',()=>{linkVisibility?.();if(document.hidden){pendingNativePeer=null;rememberPosition();cancelScopedReads();cancelLocalUpload();closeViewer();stopGlobalSearch?.();stopWatch();window.NPCoreTelegramSuspendRecording();flushDrafts();}else if(dialog.open){dirty=true;showConnection();if(connectionLost)recoverConnection();else{refreshLive();startWatch();}for(const [node,chat] of avatarObserved)if(node.dataset.avatarVisible==='1')queueAvatar(node,chat);}});
  const entry=action('',open);entry.classList.add('nt-entry');entry.id='np-android-telegram-entry';
  entry.dataset.tab='android-telegram';entry.dataset.npAndroidOwner=String(nativeOwner);entry.dataset.searchAliases='Telegram Телеграм чаты чат переписка сообщения мессенджер telegram chats';
  const entryIcon=el('span','💬','tab-icon');entryIcon.setAttribute('aria-hidden','true');
  entry.append(entryIcon,el('span',' Чаты','tab-label'));
  const anchor=document.querySelector('.tabs');if(anchor)anchor.after(entry);else document.body.prepend(entry);
  notifyNavigation();
})();
