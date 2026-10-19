//НП: Синхронизируем вкладки MiniApp с историей браузера.
(function () {
  'use strict';

  const key = 'npcoreMiniappNavigation';
  const tabs = ['today'];
  const closers = [
    ['qc-overlay', 'qcClose'],
    ['qadd-ov', 'qaddClose'],
    ['modal-overlay', 'closeModal'],
    ['shop-edit-overlay', 'shopEditClose'],
    ['exp-overlay', 'expClose'],
    ['mtr-add-overlay', 'mtrAddClose'],
    ['mtr-overlay', 'mtrEnterClose']
  ];
  let index = 0;
  let restoring = false;
  let initialized = false;
  let pending = false;
  let restoringEditorPosition = false;

  function editor() {
    return closers.find(function (entry) {
      const node = document.getElementById(entry[0]);
      return node && node.classList.contains('show');
    });
  }

  function sync() {
    const button = window.Telegram?.WebApp?.BackButton;
    if (!button) return;
    if (index > 0 || editor()) button.show?.();
    else button.hide?.();
  }

  function state(position) {
    return { [key]: position };
  }

  //НП: Восстановленная при запуске вкладка становится началом истории.
  function setInitialTab(tab) {
    if (!tab || typeof tab !== 'string') return;
    tabs.splice(0, tabs.length, tab);
    index = 0;
    pending = false;
    if (initialized) {
      try { history.replaceState(state(0), ''); } catch (_) {}
    }
    sync();
  }

  function visit(tab) {
    if (!tab || tab === tabs[index]) return;
    if (restoring) return;

    tabs.splice(index + 1);
    tabs.push(tab);
    index++;

    if (initialized) {
      try {
        history.pushState(state(index), '');
      } catch (_) {}
    }
    sync();
  }

  function closeEditor() {
    const active = editor();
    if (!active) return false;
    const close = window[active[1]];
    if (typeof close === 'function') close();
    sync();
    return true;
  }

  function restore(position) {
    if (position < 0 || position >= tabs.length) return false;
    restoring = true;
    try {
      if (tabs[position] !== tabs[index]) window.showTab(tabs[position]);
      index = position;
    } finally {
      restoring = false;
    }
    sync();
    return true;
  }

  //НП: Системное событие браузера восстанавливает нужную вкладку.
  function onPopState(event) {
    pending = false;
    //НП: Возврат к записи вкладки не запускает закрытие повторно.
    if (restoringEditorPosition) {
      restoringEditorPosition = false;
      sync();
      return;
    }
    if (closeEditor()) {
      //НП: Закрытие редактора не должно расходовать запись вкладки.
      restoringEditorPosition = true;
      try {
        history.forward();
      } catch (_) {
        restoringEditorPosition = false;
      }
      return;
    }

    const target = event.state && event.state[key];
    if (Number.isInteger(target) && restore(target)) return;

    //НП: Начальная запись браузера соответствует первому экрану.
    if (target == null && index === 0) sync();
  }

  function back() {
    if (closeEditor()) return true;
    if (index === 0 || pending) return false;
    pending = true;
    try {
      history.back();
    } catch (_) {
      pending = false;
      return restore(index - 1);
    }
    return true;
  }

  function init() {
    if (initialized) return;
    initialized = true;
    try {
      history.replaceState(state(index), '');
    } catch (_) {}

    window.addEventListener('popstate', onPopState);
    window.Telegram?.WebApp?.BackButton?.onClick?.(back);

    if (typeof MutationObserver === 'function' && document.body) {
      const observer = new MutationObserver(sync);
      observer.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class']
      });
    }
    sync();
  }

  window.NPBackNavigation = {
    visit, back, sync, init, setInitialTab,
    get depth() { return index; },
    get current() { return tabs[index]; }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
