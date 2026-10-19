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

  //НП: Ищем верхнее открытое окно, включая динамические формы.
  function editor() {
    //НП: При уничтожении документа обработчик наблюдателя безопасно завершается.
    if (!document || typeof document.getElementById !== 'function') {
      return null;
    }
    if (typeof document.querySelectorAll === 'function') {
      const nodes = Array.from(document.querySelectorAll(
        '.modal-overlay.show, .workspace-sheet, #attach-lightbox, #tpl-overlay'
      )).filter(function (node) {
        if (node.id === 'tpl-overlay') {
          return node.style.display !== 'none';
        }
        return true;
      });

      if (nodes.length) {
        //НП: Учитываем фактический порядок наложения окон.
        const ranked = nodes.map(function (node, order) {
          const style = typeof getComputedStyle === 'function'
            ? getComputedStyle(node) : null;
          const z = style ? Number.parseInt(style.zIndex, 10) : NaN;
          return {
            node: node,
            order: order,
            z: Number.isFinite(z) ? z : 0
          };
        });
        ranked.sort(function (a, b) {
          return b.z - a.z || b.order - a.order;
        });
        const node = ranked[0].node;
        const known = closers.find(function (entry) {
          return entry[0] === node.id;
        });
        return known || [node, null];
      }
    }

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

  //НП: Вызываем штатное закрытие; не удаляем окно вручную.
  function closeEditor() {
    const active = editor();
    if (!active) return false;

    if (typeof active[0] === 'string') {
      const close = window[active[1]];
      if (typeof close === 'function') close();
    } else {
      const node = active[0];
      if (node.id === 'tpl-overlay' &&
          typeof window.closeTemplatePicker === 'function') {
        window.closeTemplatePicker();
      } else {
        const buttons = Array.from(
          node.querySelectorAll('button, [role="button"]')
        );
        const close = buttons.find(function (button) {
          const label = (
            button.getAttribute('aria-label') ||
            button.textContent || ''
          ).trim();
          return /^(Закрыть|Отмена|✖|✕|×)$/i.test(label) &&
            !button.disabled;
        });
        if (close) close.click();
      }
    }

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
  //НП: Закрываем верхнее окно, сохраняя текущую вкладку.
  function onPopState(event) {
    pending = false;

    if (closeEditor()) {
      //НП: Восстанавливаем запись текущей вкладки без перехода вперёд.
      try {
        history.pushState(state(index), '');
      } catch (_) {}
      sync();
      return;
    }

    const target = event.state && event.state[key];
    if (Number.isInteger(target)) {
      restore(target);
    } else {
      sync();
    }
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
        attributeFilter: ['class', 'style'],
        childList: true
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
