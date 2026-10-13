/* Read only the selected product's price widget, never recommendations or crossed-out prices. */
(function (root) {
  'use strict';
  function productId(value) {
    try {
      const u = new URL(value);
      if (u.protocol !== 'https:' || !['ozon.ru', 'www.ozon.ru'].includes(u.hostname) ||
          u.username || u.password || (u.port && u.port !== '443')) return null;
      const m = /^\/product\/(?:[a-zA-Z0-9_-]+-)?([0-9]{4,20})\/?$/.exec(u.pathname);
      return m ? m[1] : null;
    } catch (_) { return null; }
  }
  function amount(text) {
    const m = /^\s*(\d[\d\s\u00a0\u202f]*)(?:[.,](\d{1,2}))?\s*(?:₽|руб\.?|RUB)\s*$/i.exec(text || '');
    if (!m) return null;
    const v = Number(m[1].replace(/\s/g, '') + (m[2] ? '.' + m[2] : ''));
    return Number.isFinite(v) && v > 0 && v < 1e10 ? v : null;
  }
  function visible(el, view) {
    for (let p = el; p && p.nodeType === 1; p = p.parentElement) {
      if (p.hidden || p.getAttribute('aria-hidden') === 'true' || ['S','DEL'].includes(p.tagName)) return false;
      const css = view.getComputedStyle(p);
      if (css.display === 'none' || css.visibility === 'hidden' || css.opacity === '0' ||
          (css.textDecorationLine || css.textDecoration || '').includes('line-through')) return false;
    }
    return true;
  }
  function labelKind(text) {
    text = text.toLowerCase().replace(/\s+/g, ' ');
    const regular = /с другими банками|без (?:ozon|озон)[ -]?карт[ыи]|обычная цена/.test(text);
    const card = /с (?:ozon|озон)[ -]?картой|по (?:ozon|озон)[ -]?карте|с банками(?:[ -]партн[её]рами)?/.test(text);
    return regular !== card ? (regular ? 'regular' : 'card') : null;
  }
  function capture(doc, href) {
    const id = productId(href);
    const h1 = doc.querySelector('h1');
    if (!id || !h1 || !visible(h1, doc.defaultView)) return null;
    const prices = { regular: new Set(), card: new Set() };
    const widgets = [...doc.querySelectorAll('[data-widget="webPrice"]')].filter(w => visible(w, doc.defaultView));
    for (const widget of widgets) {
      for (const el of widget.querySelectorAll('span,div,p')) {
        const price = amount(el.textContent);
        if (price === null || !visible(el, doc.defaultView)) continue;
        // The innermost price element avoids counting wrapper text twice.
        if ([...el.children].some(c => amount(c.textContent) !== null)) continue;
        for (let row = el, depth = 0; row && depth < 6; row = row.parentElement, depth++) {
          const kind = labelKind(row.textContent);
          if (kind) { prices[kind].add(price); break; }
          if (row === widget) break;
        }
      }
    }
    return {
      product_id: id,
      title: h1.textContent.trim().replace(/\s+/g, ' ').slice(0, 120),
      regular: prices.regular.size === 1 ? [...prices.regular][0] : null,
      card: prices.card.size === 1 ? [...prices.card][0] : null
    };
  }
  root.NPCoreOzon = { productId, amount, capture };
})(globalThis);
