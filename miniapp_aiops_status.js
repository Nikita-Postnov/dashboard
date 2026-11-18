/* NPCore AI-Ops: separate infrastructure, AI provider and external restrictions. */
(function () {
  'use strict';
  const PANEL_ID = 'np-aiops-provider-status';
  let inFlight = false;
  let lastFetch = 0;
  let panel = null;
  let details = null;

  function node(tag, value, className) {
    const el = document.createElement(tag);
    if (value != null) el.textContent = String(value);
    if (className) el.className = className;
    return el;
  }

  function line(label, value, status) {
    const row = node('div', null, 'np-aiops-provider-line');
    const name = node('span', label, 'np-aiops-provider-name');
    const result = node('span', value, 'np-aiops-provider-value');
    result.dataset.status = status || 'unknown';
    row.append(name, result);
    return row;
  }

  function render(data) {
    if (!panel || !panel.isConnected) return;
    const components = data && data.components || {};
    const core = components.infrastructure || {};
    const ai = components.ai || {};
    const external = components.external || {};
    const checked = Number(ai.checked_at || 0);
    const fresh = checked > 0 && Date.now() / 1000 - checked < 15 * 60;
    const count = Number(core.problem_count || 0);

    let infrastructure = 'Ожидается проверка';
    let infraState = 'unknown';
    if (data && (data.paused || data.timer !== 'active')) {
      infrastructure = 'Автопроверка остановлена';
      infraState = 'warning';
    } else if (fresh) {
      infrastructure = count ? 'Проблем: ' + count : 'По проверке всё работает';
      infraState = count ? 'error' : 'ok';
    }

    let active = 'Ожидается проверка провайдеров';
    let aiState = 'unknown';
    if (fresh && ai.active === 'groq' && ai.groq_http === '200') {
      active = 'Groq · HTTP 200';
      aiState = 'ok';
    } else if (fresh && ai.active === 'openrouter' && ai.openrouter_http === '200') {
      active = 'OpenRouter · резерв, HTTP 200';
      aiState = 'ok';
    } else if (fresh && ai.active === 'unavailable') {
      active = 'Нет доступного провайдера';
      aiState = 'error';
    }

    let restrictions = 'Нет данных';
    let restrictionsState = 'unknown';
    if (fresh) {
      const warnings = Array.isArray(external.warnings) ? external.warnings : [];
      restrictions = warnings.length ? warnings.slice(0, 2).join('; ') : 'Не обнаружены';
      restrictionsState = warnings.length ? 'warning' : 'ok';
    }

    panel.replaceChildren(
      line('Основные сервисы', infrastructure, infraState),
      line('ИИ-анализ', active, aiState),
      line('Внешние ограничения', restrictions, restrictionsState)
    );
  }

  async function refresh(force) {
    if (!panel || !details || !details.open || inFlight) return;
    // details toggle and initial mount may fire together; neither should bypass cooldown.
    if (Date.now() - lastFetch < 40 * 1000) return;
    inFlight = true;
    lastFetch = Date.now();
    try {
      const response = await fetch('/api/aiops/status', {
        method: 'GET', credentials: 'same-origin', cache: 'no-store'
      });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const result = await response.json();
      if (!result || !result.ok) throw Error('Нет данных');
      render(result);
    } catch (error) {
      if (panel && panel.isConnected) {
        panel.replaceChildren(line('AI-Ops', 'Не удалось получить состояние', 'unknown'));
      }
    } finally {
      inFlight = false;
    }
  }

  function mount() {
    const section = Array.from(document.querySelectorAll('details')).find(function (d) {
      const summary = Array.from(d.children).find(ch => ch.tagName === 'SUMMARY');
      return summary && /AI-Ops/i.test(summary.textContent || '');
    });
    if (!section) return;
    if (section === details && panel && panel.isConnected) return;
    details = section;
    let current = details.querySelector('#' + PANEL_ID);
    if (!current) {
      current = node('section', null, 'np-aiops-provider-panel');
      current.id = PANEL_ID;
      current.setAttribute('aria-label', 'Состояние сервисов и ИИ');
      const summary = Array.from(details.children).find(ch => ch.tagName === 'SUMMARY');
      summary.insertAdjacentElement('afterend', current);
    }
    panel = current;
    panel.replaceChildren(line('AI-Ops', 'Ожидается проверка', 'unknown'));
    details.addEventListener('toggle', () => { if (details.open) refresh(true); });
    if (details.open) refresh(true);
  }

  const css = node('style');
  css.textContent = [
    '#np-aiops-provider-status{display:grid;gap:7px;padding:11px;margin:8px 0 12px;',
    'border:1px solid var(--border,#555);border-radius:12px;',
    'font:500 13px/1.4 system-ui,sans-serif;}',
    '.np-aiops-provider-line{display:flex;justify-content:space-between;align-items:flex-start;',
    'gap:12px;min-width:0;}',
    '.np-aiops-provider-name{flex:0 0 37%;opacity:.75;}',
    '.np-aiops-provider-value{flex:1;text-align:right;overflow-wrap:anywhere;}',
    '.np-aiops-provider-value[data-status="warning"]{color:#e9b95b;}',
    '.np-aiops-provider-value[data-status="error"]{color:#ef7777;}'
  ].join('');
  document.head.appendChild(css);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, {once:true});
  } else {
    mount();
  }
  document.addEventListener('click', () => setTimeout(mount, 50));
  setInterval(() => {
    mount();
    if (details && details.open) refresh(false);
  }, 30 * 1000);
  window.NPAIOpsProviderStatus = {mount, render};
})();
