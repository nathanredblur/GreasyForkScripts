// ==UserScript==
// @name         MercadoLibre - Unit Price Comparison
// @namespace    http://tampermonkey.net/
// @version      1.2
// @description  Shows the price per 100 g, 100 ml, metre or unit of each result and compares them in a sortable table
// @author       @NathaRedblur
// @match        https://*.mercadolibre.com.co/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=mercadolibre.com.co
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @supportURL   https://github.com/nathanredblur/GreasyForkScripts
// @updateURL    https://github.com/nathanredblur/GreasyForkScripts/raw/main/MercadoLibre/UnitPrice.user.js
// @downloadURL  https://github.com/nathanredblur/GreasyForkScripts/raw/main/MercadoLibre/UnitPrice.user.js
// ==/UserScript==

(function () {
  'use strict';

  // ---------- Reading the content (size) out of a title ----------

  const OUNCE_G = 28.3495;
  const FLUID_OUNCE_ML = 29.5735;

  // alias -> [family, factor to g / ml / m]. mg and cm are left out on purpose: in titles they
  // are doses and dimensions, not the amount you buy.
  const UNITS = {};
  function defineUnit(family, factor, aliases) {
    for (const alias of aliases.split(' ')) UNITS[alias] = [family, factor];
  }
  defineUnit('mass', 1000, 'kg kgs kilo kilos kilogramo kilogramos');
  defineUnit('mass', 1, 'g gr grs gramo gramos');
  defineUnit('mass', OUNCE_G, 'oz onz onza onzas');
  defineUnit('mass', 453.592, 'lb lbs libra libras');
  defineUnit('volume', 1000, 'l lt lts litro litros');
  defineUnit('volume', 10, 'cl');
  defineUnit('volume', 1, 'ml mls mililitro mililitros cc');
  defineUnit('volume', FLUID_OUNCE_ML, 'floz');
  defineUnit('volume', 3785.41, 'gal galon galones');
  defineUnit('length', 1, 'm mt mts metro metros');

  const UNIT = `(?:${Object.keys(UNITS)
    .sort((a, b) => b.length - a.length)
    .join('|')})(?![a-z0-9])`;
  const COUNT_NOUN =
    '(?:units?|unidades|unidad|unids?|unds?|uds?|un|u|piezas?|pzas?|pzs?|capsulas?|caps|tabletas?|' +
    'tabs?|pastillas?|comprimidos?|gomitas?|sobres?|sachets?|bolsitas?|panales|toallitas|' +
    'toallas|panitos|rollos?|frascos?|botellas?|latas?|barras?|jabones|cuchillas|pilas)(?![a-z0-9])';
  const TIMES = '(?:x|×|\\*)';
  // "N" that multiplies, as opposed to a measurement such as "x 10 cm" or "x 200 ml".
  const MULTIPLIER = `(\\d{1,3})(?![.,]?\\d)(?!\\s*(?:${UNIT}|(?:cm|mm|mg|w|v)(?![a-z0-9])))`;

  const SIZE_RE = new RegExp(
    `(?:(?<![a-z\\d.,-])(\\d{1,3})\\s*(?:${COUNT_NOUN}\\s*)?(?:${TIMES}|de)\\s*)?` +
      `(?<![\\d.,])(\\d+(?:[.,]\\d+)*)\\s*(${UNIT})` +
      `(?:\\s*${TIMES}\\s*${MULTIPLIER})?`,
    'g'
  );
  const PACK_RES = [
    new RegExp(
      `(?<![a-z])(?:pack|paquete|set|kit|combo|caja)s?\\s*(?:${TIMES}|de|por)?\\s*${MULTIPLIER}`
    ),
    /(?<![\d.,])(\d{1,3})\s*-?\s*(?:pack|paquetes|cajas)(?![a-z])/,
    new RegExp(`(?<![a-z\\d])${TIMES}\\s*${MULTIPLIER}`),
  ];
  const COUNT_RE = new RegExp(`(?<![\\d.,])(\\d{1,4})\\s*${COUNT_NOUN}`);
  const BUNDLE_RE = /(?<![a-z])(?:pack|set|kit|combo|duo)(?![a-z])/;
  const LIQUID_RE = /locion|shampoo|champu|aceite|limpiador|serum|jugo|bebida|perfume|liquid/;

  function normalizeTitle(title) {
    return title
      .replace(/\b(?:3M|[345]G)\b/g, ' ') // Brand and network names, not metres or grams.
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/(?<![a-z])(?:fl\.?\s*oz|(?:oz|onzas?)\.?\s*(?:fl|liq)[a-z]*)/g, 'floz')
      .replace(/(?:spf|fps)\s*\d+\+?|\d+\+?\s*(?:spf|fps)|\d+(?:[.,]\d+)?\s*%|omega\s*[\d-]+/g, ' ')
      .replace(/\d+(?:[.,]\d+)?\s*(?:-|a)\s*\d+(?:[.,]\d+)?\s*kg/g, ' ') // Nappy weight range.
      .replace(/(?<![\d/])1\/2(?![\d/])/g, '0.5')
      .replace(/(?<![\d/])1\/4(?![\d/])/g, '0.25')
      .replace(/six\s*-?\s*pack/g, 'pack 6');
  }

  // "1.000 ml" is a thousand, but "1.500 kg" and "0.500 l" are decimals.
  function parseNumber(text, factor) {
    const thousands = /^[1-9]\d{0,2}(?:[.,]\d{3})+$/.test(text) && factor <= 1;
    return thousands ? Number(text.replace(/[.,]/g, '')) : Number(text.replace(',', '.'));
  }

  function findPackCount(text) {
    for (const re of PACK_RES) {
      const match = text.match(re);
      if (match && Number(match[1]) > 0) return Number(match[1]);
    }
    return 1;
  }

  function findSizes(text) {
    const sizes = [];
    for (const match of text.matchAll(SIZE_RE)) {
      const isOunce = /^(?:oz|onz)/.test(match[3]);
      const alias = isOunce && LIQUID_RE.test(text) ? 'floz' : match[3];
      const [family, factor] = UNITS[alias];
      const times = Number(match[1] || 1) * Number(match[4] || 1);
      const amount = parseNumber(match[2], factor) * factor * times;
      if (!(amount > 0)) continue;
      const isExact = !isOunce && match[3] !== 'floz';
      sizes.push({
        family,
        amount,
        times,
        isExact,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
    return sizes;
  }

  // Merges every size in the title: "50 g + 30 g" adds up, "16 oz (453 g)" is the same size twice.
  function mergeSizes(sizes, text) {
    let { family, amount, times, isExact } = sizes[0];
    let doubtful = false;
    for (let i = 1; i < sizes.length; i++) {
      const size = sizes[i];
      const isSum = text.slice(sizes[i - 1].end, size.start).includes('+');
      const isSame = Math.abs(size.amount - amount) / amount < 0.08;
      if (isSum && size.family === family) {
        amount += size.amount;
      } else if (!isSum && isSame) {
        if (!isExact && size.isExact) ({ family, amount, isExact } = size);
        times = Math.max(times, size.times);
      } else {
        doubtful = true;
      }
    }
    return { family, amount, times, doubtful };
  }

  // Returns { family, amount, count, doubtful }; family is null when only a count was found.
  function parseContent(title) {
    const text = normalizeTitle(title);
    const sizes = findSizes(text);
    const noun = text.match(COUNT_RE);
    const nounCount = noun ? Number(noun[1]) : 0;

    if (sizes.length === 0) {
      const count = nounCount
        ? nounCount * findPackCount(text.replace(noun[0], ' '))
        : findPackCount(text);
      if (!nounCount && count === 1) return null;
      return { family: null, amount: 0, count, doubtful: false };
    }

    const merged = mergeSizes(sizes, text);
    let { amount, times, doubtful } = merged;
    if (times === 1) {
      times = findPackCount(text);
      amount *= times;
    }
    // "12 unidades 300 g" does not say whether 300 g is each one or the whole box.
    if (times === 1 && (nounCount > 1 || BUNDLE_RE.test(text))) doubtful = true;
    return { family: merged.family, amount, count: times > 1 ? times : nounCount, doubtful };
  }

  // ---------- Views: what the products are compared by ----------

  const VIEWS = {
    content: { label: 'Weight and volume (1 g ≈ 1 ml)', per: 100, unit: '100 g/ml' },
    mass: { label: 'Weight', per: 100, unit: '100 g' },
    volume: { label: 'Volume', per: 100, unit: '100 ml' },
    length: { label: 'Length', per: 1, unit: 'm' },
    count: { label: 'Units', per: 1, unit: 'unit' },
  };

  function amountIn(content, view) {
    if (!content) return 0;
    if (view === 'count') return content.count;
    const isContent = view === 'content' && ['mass', 'volume'].includes(content.family);
    return isContent || content.family === view ? content.amount : 0;
  }

  function unitPrice(product, view) {
    const amount = amountIn(product.content, view);
    return amount > 0 ? (product.price / amount) * VIEWS[view].per : null;
  }

  function availableViews(products) {
    const totals = {};
    for (const view of Object.keys(VIEWS)) {
      totals[view] = products.filter(p => amountIn(p.content, view) > 0).length;
    }
    if (!totals.mass || !totals.volume) totals.content = 0;
    return Object.entries(totals).filter(([, total]) => total > 0);
  }

  function formatMoney(value) {
    const digits = value < 100 ? 2 : 0;
    return '$ ' + value.toLocaleString('es-CO', { maximumFractionDigits: digits });
  }

  function formatContent(content) {
    if (!content) return '';
    if (!content.family) return `${content.count} units`;
    const unit = { mass: 'g', volume: 'ml', length: 'm' }[content.family];
    return `${Number(content.amount.toFixed(1))} ${unit}`;
  }

  // ---------- Reading products from the page ----------

  const CARD_SELECTOR = '.ui-search-layout__item';
  // Userscript storage instead of localStorage: MercadoLibre spreads its listings over several
  // subdomains and all of them must share the saved pages.
  const OVERRIDES_KEY = 'contents';
  const PAGES_KEY = 'pages';

  let overrides = GM_getValue(OVERRIDES_KEY, {});
  // page id -> { label, savedAt, products }
  let savedPages = GM_getValue(PAGES_KEY, {});

  // Another tab may have written since the last read.
  function reloadStorage() {
    overrides = GM_getValue(OVERRIDES_KEY, {});
    savedPages = GM_getValue(PAGES_KEY, {});
  }

  function saveOverride(key, text) {
    reloadStorage();
    if (text) overrides[key] = text;
    else delete overrides[key];
    GM_setValue(OVERRIDES_KEY, overrides);
  }

  function readPrice(root) {
    const amount = root.querySelector('.poly-price__current .andes-money-amount');
    const digits = amount?.querySelector('.andes-money-amount__fraction')?.textContent;
    if (!digits) return 0;
    const cents = amount.querySelector('.andes-money-amount__cents')?.textContent || '0';
    return Number(`${digits.replace(/\D/g, '')}.${cents.replace(/\D/g, '')}`);
  }

  // Ads and organic results of one product share the catalogue id, so they can be merged.
  function productKey(href, title) {
    const id =
      href.match(/\/p\/(MCO\d+)/) ||
      href.match(/searchVariation=(MCO\d+)/) ||
      href.match(/[?&#]wid=(MCO\d+)/) ||
      href.match(/MCO-?\d+/);
    return id ? (id[1] || id[0]).replace('-', '') : title;
  }

  function readNotes(card) {
    const selectors = [
      '.poly-component__seller',
      '.poly-component__poly-label:not(.poly-component__widget)',
      '.poly-component__shipping-v2 [aria-hidden="true"], .poly-component__shipping',
      '.poly-component__cbt',
    ];
    return selectors
      .map(selector => card.querySelector(selector)?.textContent.trim())
      .filter(Boolean)
      .join(' · ');
  }

  function withContent(product) {
    const isEdited = product.key in overrides;
    const content = parseContent(overrides[product.key] || product.title);
    if (isEdited && content) content.doubtful = false;
    return { ...product, content, isEdited };
  }

  function readCard(card) {
    const link = card.querySelector('a.poly-component__title, .poly-component__title a');
    const price = readPrice(card);
    if (!link || !price) return [];
    const title = link.textContent.trim();
    const key = productKey(link.href, title);
    const image = card.querySelector('.poly-component__picture');
    const product = withContent({
      key,
      title,
      price,
      href: link.href,
      image: image?.currentSrc || image?.src || '',
      notes: readNotes(card),
    });

    const other = card.querySelector('a.poly-buy-box__alternative-option');
    const otherPrice = other ? readPrice(other) : 0;
    if (!otherPrice) return [product];
    const notes = ['Other buying option', readNotes(other)].filter(Boolean).join(' · ');
    return [product, { ...product, price: otherPrice, href: other.href, notes }];
  }

  // ---------- Saved pages ----------

  const pageId = () => location.origin + location.pathname + location.search;

  function pageLabel() {
    const search = document.querySelector('h1')?.textContent.trim() || document.title;
    const page = document.querySelector('.andes-pagination__button--current')?.textContent.trim();
    return page ? `${search}, page ${page}` : search;
  }

  function toggleCurrentPage() {
    reloadStorage();
    const id = pageId();
    if (savedPages[id]) {
      delete savedPages[id];
    } else {
      const products = readEntries().flatMap(entry => entry.products);
      savedPages[id] = { label: pageLabel(), savedAt: Date.now(), products };
    }
    GM_setValue(PAGES_KEY, savedPages);
    refresh();
  }

  // The current page is left out because its live products are already in the table.
  // Contents are worked out again so that corrections also reach saved products.
  function savedProducts() {
    return Object.entries(savedPages)
      .filter(([id]) => id !== pageId())
      .flatMap(([, page]) => {
        const date = new Date(page.savedAt).toLocaleDateString('en', {
          month: 'short',
          day: 'numeric',
        });
        return page.products.map(product =>
          withContent({ ...product, source: `Saved ${date} from "${page.label}"` })
        );
      });
  }

  // ---------- State ----------

  const state = {
    products: [],
    view: '',
    sort: 'unit',
    ascending: true,
    filter: '',
    hidden: new Set(),
  };
  const rowId = product => `${product.key}|${product.price}`;

  function cheapestUnitPrice(products) {
    const prices = products
      .filter(p => p.content && !p.content.doubtful)
      .map(p => unitPrice(p, state.view))
      .filter(price => price !== null);
    return prices.length ? Math.min(...prices) : null;
  }

  function plain(text) {
    return text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function visibleProducts() {
    const words = plain(state.filter)
      .split(/\s+/)
      .filter(word => word && word !== '-');
    const matches = product => {
      const text = plain(`${product.title} ${product.notes}`);
      return words.every(word =>
        word.startsWith('-') ? !text.includes(word.slice(1)) : text.includes(word)
      );
    };
    const sortValue = {
      unit: p => unitPrice(p, state.view),
      price: p => p.price,
      amount: p => amountIn(p.content, state.view) || null,
      title: p => p.title,
    }[state.sort];
    const direction = state.ascending ? 1 : -1;
    return state.products
      .filter(p => !state.hidden.has(rowId(p)) && matches(p))
      .sort((a, b) => {
        const [x, y] = [sortValue(a), sortValue(b)];
        if (x === null || y === null) return (x === null) - (y === null);
        return direction * (typeof x === 'string' ? x.localeCompare(y, 'es') : x - y);
      });
  }

  // ---------- UI ----------

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Proxima Nova", -apple-system, Roboto, Arial, sans-serif; }
    [hidden] { display: none !important; }
    button { cursor: pointer; }
    .floating { position: fixed; right: 20px; bottom: 20px; z-index: 9999; display: flex; gap: 8px; }
    .floating button { border: 0; border-radius: 24px; padding: 12px 18px; background: #3483fa;
      color: #fff; font-size: 14px; font-weight: 600; box-shadow: 0 2px 10px #0004; }
    .floating .save { background: #fff; color: #2968c8; }
    .floating .save[aria-pressed="true"] { color: #00803c; }
    dialog { width: min(1080px, 94vw); height: 88vh; padding: 0; border: 0; border-radius: 8px;
      color: #333; background: #fff; font-size: 14px; }
    dialog[open] { display: flex; flex-direction: column; }
    dialog::backdrop { background: #0008; }
    header { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 14px 16px;
      background: #fff159; }
    h2 { margin: 0; font-size: 17px; }
    header input { flex: 1; min-width: 220px; }
    header input, select, td input { padding: 7px 9px; border: 1px solid #bbb; border-radius: 5px;
      background: #fff; color: #333; font-size: 14px; }
    .plain { border: 0; background: none; color: #2968c8; font-size: 14px; padding: 6px; }
    .scroll { flex: 1; overflow: auto; }
    table { width: 100%; border-collapse: collapse; }
    th { position: sticky; top: 0; z-index: 1; background: #f5f5f5; text-align: left; padding: 0; }
    th button { width: 100%; padding: 10px; border: 0; background: none; color: #333; text-align: left;
      font-size: 13px; font-weight: 600; white-space: nowrap; }
    td { padding: 8px 10px; border-top: 1px solid #eee; vertical-align: middle; }
    td img { width: 52px; height: 52px; object-fit: contain; display: block; }
    td a { color: #333; text-decoration: none; }
    td a:hover { color: #2968c8; }
    td input { width: 120px; }
    td input.edited { border-color: #3483fa; }
    td input.doubtful { border-color: #f5a623; background: #fff8e8; }
    td input.invalid { border-color: #d32f2f; background: #fdecec; }
    .num { white-space: nowrap; }
    .unit { font-weight: 700; font-size: 16px; }
    small { display: block; margin-top: 3px; color: #737373; font-size: 12px; }
    small.warn { color: #a86400; }
    tr.best { background: #e9f8ef; }
    tr.best .unit, tr.best small.diff { color: #00803c; }
    footer { padding: 9px 16px; border-top: 1px solid #eee; color: #737373; font-size: 12px; }
  `;

  const host = el('div', { id: 'tm-unit-price' });
  const shadow = host.attachShadow({ mode: 'open' });
  const openButton = el('button', { className: 'open', type: 'button' });
  const saveButton = el('button', { className: 'save', type: 'button' });
  const floating = el('div', { className: 'floating' }, saveButton, openButton);
  const filterInput = el('input', {
    type: 'search',
    placeholder: 'Filter: crema -ojos (a dash excludes)',
    ariaLabel: 'Filter products',
  });
  const viewSelect = el('select', { ariaLabel: 'Compare by' });
  const restoreButton = el('button', { className: 'plain', type: 'button' });
  const clearButton = el('button', { className: 'plain', type: 'button' });
  const closeButton = el('button', { className: 'plain', type: 'button', textContent: 'Close' });
  const headRow = el('tr');
  const tableBody = el('tbody');
  const dialog = el(
    'dialog',
    { ariaLabel: 'Unit price comparison' },
    el(
      'header',
      {},
      el('h2', { textContent: 'Unit price' }),
      filterInput,
      viewSelect,
      restoreButton,
      clearButton,
      closeButton
    ),
    el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, headRow), tableBody)),
    el('footer', {
      textContent:
        'Contents are read from the title and can be corrected: "454 g", "2 x 355 ml", "30 units". ' +
        'Leave empty to use the title again. Prices exclude coupons and shipping.',
    })
  );
  shadow.append(el('style', { textContent: CSS }), floating, dialog);

  function renderHead() {
    const columns = [
      [null, ''],
      ['title', 'Product'],
      ['price', 'Price'],
      ['amount', 'Contents'],
      ['unit', `Price per ${VIEWS[state.view]?.unit || 'unit'}`],
      [null, ''],
    ];
    headRow.replaceChildren(
      ...columns.map(([sort, label]) => {
        if (!sort) return el('th');
        const isActive = state.sort === sort;
        const arrow = isActive ? (state.ascending ? ' ▲' : ' ▼') : '';
        const button = el('button', { type: 'button', textContent: label + arrow });
        button.addEventListener('click', () => {
          state.ascending = isActive ? !state.ascending : true;
          state.sort = sort;
          renderTable();
        });
        const direction = state.ascending ? 'ascending' : 'descending';
        return el('th', { ariaSort: isActive ? direction : 'none' }, button);
      })
    );
  }

  function contentCell(product) {
    const { content, isEdited } = product;
    const isDoubtful = Boolean(content?.doubtful);
    const input = el('input', {
      value: isEdited ? overrides[product.key] : formatContent(content),
      placeholder: 'e.g. 250 ml',
      ariaLabel: `Contents of ${product.title}`,
      className: isEdited ? 'edited' : isDoubtful ? 'doubtful' : '',
    });
    input.addEventListener('change', () => {
      const text = input.value.trim();
      if (text && !parseContent(text)) {
        input.className = 'invalid';
        input.title = 'Unknown measure. Try "250 ml" or "2 x 100 g".';
        return;
      }
      saveOverride(product.key, text);
      refresh();
    });
    const cell = el('td', {}, input);
    if (isDoubtful)
      cell.append(el('small', { className: 'warn', textContent: 'Uncertain, check it' }));
    return cell;
  }

  function unitCell(product, cheapest) {
    const value = unitPrice(product, state.view);
    if (value === null) return el('td', { className: 'num', textContent: '—' });
    const cell = el(
      'td',
      { className: 'num' },
      el('span', { className: 'unit', textContent: formatMoney(value) })
    );
    if (cheapest !== null) {
      const percent = Math.round((value / cheapest - 1) * 100);
      const text = value === cheapest ? 'Cheapest' : `${percent < 0 ? '' : '+'}${percent} %`;
      cell.append(el('small', { className: 'diff', textContent: text }));
    }
    return cell;
  }

  function productRow(product, cheapest) {
    const hideButton = el('button', {
      className: 'plain',
      type: 'button',
      textContent: '✕',
      title: 'Remove from comparison',
      ariaLabel: `Remove ${product.title} from comparison`,
    });
    hideButton.addEventListener('click', () => {
      state.hidden.add(rowId(product));
      renderTable();
    });
    const link = el('a', {
      href: product.href,
      target: '_blank',
      rel: 'noopener',
      textContent: product.title,
    });
    const titleCell = el('td', {}, link, el('small', { textContent: product.notes }));
    if (product.source) titleCell.append(el('small', { textContent: product.source }));
    const isBest = cheapest !== null && unitPrice(product, state.view) === cheapest;
    return el(
      'tr',
      { className: isBest && !product.content.doubtful ? 'best' : '' },
      el(
        'td',
        {},
        product.image ? el('img', { src: product.image, alt: '', loading: 'lazy' }) : ''
      ),
      titleCell,
      el('td', { className: 'num', textContent: formatMoney(product.price) }),
      contentCell(product),
      unitCell(product, cheapest),
      el('td', {}, hideButton)
    );
  }

  function renderTable() {
    const products = visibleProducts();
    const cheapest = state.view ? cheapestUnitPrice(products) : null;
    renderHead();
    tableBody.replaceChildren(...products.map(product => productRow(product, cheapest)));
    if (!products.length) {
      const text = 'No products match the filter.';
      tableBody.append(el('tr', {}, el('td', { colSpan: 6, textContent: text })));
    }
    restoreButton.textContent = `Restore ${state.hidden.size} removed`;
    restoreButton.hidden = state.hidden.size === 0;
  }

  function renderViews() {
    const views = availableViews(state.products);
    if (!views.some(([view]) => view === state.view)) {
      // Entries keep the VIEWS order, so ties favour the broader view.
      state.view = views.reduce((best, entry) => (entry[1] > best[1] ? entry : best), ['', 0])[0];
    }
    viewSelect.replaceChildren(
      ...views.map(([view, total]) =>
        el('option', { value: view, textContent: `${VIEWS[view].label} (${total})` })
      )
    );
    viewSelect.value = state.view;
  }

  // ---------- Label on each result ----------

  const BADGE_CLASS = 'tm-unit-price-badge';

  function badgeText(content, product) {
    if (!content) return '';
    const view = content.family || 'count';
    const mark = content.doubtful ? ' (uncertain)' : '';
    return `${formatMoney(unitPrice(product, view))} per ${VIEWS[view].unit}${mark}`;
  }

  function renderBadge(card, product, cheapest) {
    const text = badgeText(product.content, product);
    let badge = card.querySelector(`.${BADGE_CLASS}`);
    if (!text) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = el('div', { className: BADGE_CLASS });
      badge.style.cssText = 'margin: 4px 0; font-size: 13px; font-weight: 600;';
      card.querySelector('.poly-component__price').after(badge);
    }
    const isBest = !product.content.doubtful && unitPrice(product, state.view) === cheapest;
    const label = isBest ? `★ ${text}` : text;
    // Writing only on change keeps the MutationObserver from looping.
    if (badge.textContent !== label) badge.textContent = label;
    badge.style.color = isBest ? '#00803c' : '#666';
  }

  // ---------- Wiring ----------

  let lastSignature = '';

  function readEntries() {
    return [...document.querySelectorAll(CARD_SELECTOR)]
      .map(card => ({ card, products: readCard(card) }))
      .filter(entry => entry.products.length > 0);
  }

  function renderPageButtons() {
    const total = Object.keys(savedPages).length;
    const isSaved = pageId() in savedPages;
    saveButton.textContent = isSaved ? '✓ Page added' : '+ Add page';
    saveButton.title = isSaved
      ? 'Remove this page from the comparison'
      : 'Keep these products to compare them with other pages and searches';
    saveButton.ariaPressed = String(isSaved);
    clearButton.textContent = `Clear ${total} saved ${total === 1 ? 'page' : 'pages'}`;
    clearButton.hidden = total === 0;
  }

  function refresh() {
    if (!host.isConnected) document.body.append(host);
    reloadStorage();
    const entries = readEntries();
    const unique = new Map();
    const live = entries.flatMap(entry => entry.products);
    for (const product of [...live, ...savedProducts()]) {
      if (!unique.has(rowId(product))) unique.set(rowId(product), product);
    }
    state.products = [...unique.values()];
    floating.hidden = live.length === 0;
    renderPageButtons();

    // Rebuilding the table only when the data changes keeps the user's focus while editing.
    const signature = JSON.stringify([
      state.products.map(p => [rowId(p), p.title, p.notes, p.source]),
      overrides,
    ]);
    if (signature !== lastSignature) {
      lastSignature = signature;
      openButton.textContent = `⚖ Compare unit prices (${state.products.length})`;
      renderViews();
      if (dialog.open) renderTable();
    }
    const cheapest = state.view ? cheapestUnitPrice(state.products) : null;
    for (const { card, products } of entries) renderBadge(card, products[0], cheapest);
  }

  saveButton.addEventListener('click', toggleCurrentPage);
  clearButton.addEventListener('click', () => {
    savedPages = {};
    GM_setValue(PAGES_KEY, savedPages);
    refresh();
  });
  openButton.addEventListener('click', () => {
    refresh();
    renderTable();
    dialog.showModal();
  });
  closeButton.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
  filterInput.addEventListener('input', () => {
    state.filter = filterInput.value;
    renderTable();
  });
  viewSelect.addEventListener('change', () => {
    state.view = viewSelect.value;
    renderTable();
    refresh();
  });
  restoreButton.addEventListener('click', () => {
    state.hidden.clear();
    renderTable();
  });

  let refreshTimer = 0;
  new MutationObserver(() => {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(refresh, 300);
  }).observe(document.body, { childList: true, subtree: true });

  refresh();
})();
