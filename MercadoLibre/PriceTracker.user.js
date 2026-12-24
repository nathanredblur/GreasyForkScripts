// ==UserScript==
// @name         MercadoLibre - Price Tracker
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  Tracks the prices of your cart and of any product you add: last change, lowest price and a daily check
// @author       @NathaRedblur
// @match        https://*.mercadolibre.com.co/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=mercadolibre.com.co
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @connect      mercadolibre.com.co
// @supportURL   https://github.com/nathanredblur/GreasyForkScripts
// @updateURL    https://github.com/nathanredblur/GreasyForkScripts/raw/main/MercadoLibre/PriceTracker.user.js
// @downloadURL  https://github.com/nathanredblur/GreasyForkScripts/raw/main/MercadoLibre/PriceTracker.user.js
// ==/UserScript==

(function () {
  'use strict';

  const CART_URL = 'https://www.mercadolibre.com.co/gz/cart/v2';
  // The user can add more sites to the script's matches so the daily check also runs from them.
  const IS_STORE = /(?:^|\.)mercadolibre\.com\.co$/.test(location.hostname);
  const IS_CART = IS_STORE && location.pathname.startsWith('/gz/cart');

  // ---------- Storage ----------

  // One storage key per product, so two tabs saving different products don't overwrite each other.
  // product: { key, title, url, image, inCart, available, checkedAt, error,
  //            history: [{ at, price }] }
  // history only has price changes. An ignored cart product is saved as { key, inCart, ignored }.
  const PRODUCT_PREFIX = 'product:';
  const CHECK_KEY = 'check';
  const LOCK_KEY = 'lock';

  const loadProduct = key => GM_getValue(PRODUCT_PREFIX + key, null);
  const saveProduct = product => GM_setValue(PRODUCT_PREFIX + product.key, product);
  const deleteProduct = key => GM_deleteValue(PRODUCT_PREFIX + key);

  function loadProducts() {
    return GM_listValues()
      .filter(name => name.startsWith(PRODUCT_PREFIX))
      .map(name => GM_getValue(name, null))
      .filter(Boolean);
  }
  const trackedProducts = () => loadProducts().filter(product => !product.ignored);

  // Saves a reading and returns the product. A null price means it can't be bought right now.
  function record(product, reading) {
    const history = product.history || [];
    const isNewPrice = reading.price !== null && history.at(-1)?.price !== reading.price;
    const updated = {
      key: product.key,
      title: reading.title || product.title,
      url: product.url || reading.url,
      image: reading.image || product.image || '',
      inCart: Boolean(product.inCart),
      available: reading.price !== null,
      checkedAt: Date.now(),
      error: '',
      history: isNewPrice ? [...history, { at: Date.now(), price: reading.price }] : history,
    };
    saveProduct(updated);
    return updated;
  }

  function stopTracking(product) {
    // The cart adds its products by itself, so the ones the user removed have to be remembered.
    if (product.inCart) saveProduct({ key: product.key, inCart: true, ignored: true });
    else deleteProduct(product.key);
  }

  function summarize(product) {
    const { history } = product;
    if (!history.length) return null;
    const current = history.at(-1);
    const previous = history.at(-2) || null;
    const lowest = history.reduce((best, entry) => (entry.price <= best.price ? entry : best));
    const highest = history.reduce((best, entry) => (entry.price >= best.price ? entry : best));
    return {
      current,
      previous,
      lowest,
      highest,
      change: previous ? current.price / previous.price - 1 : 0,
      isLowest: Boolean(previous) && current.price === lowest.price,
    };
  }

  // ---------- Reading the cart ----------

  // Returns the first complete {...} in the text. The page assigns it inside a larger script.
  function firstJsonObject(text) {
    const start = text.indexOf('{');
    let depth = 0;
    let inString = false;
    for (let i = start; i >= 0 && i < text.length; i++) {
      const char = text[i];
      if (inString) {
        if (char === '\\') i++;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
    return null;
  }

  // The visible price is multiplied by the quantity and may include a coupon, so the unit price is
  // read from the data the page was rendered with.
  function readCart(doc) {
    const script = doc.querySelector('#__NORDIC_RENDERING_CTX__');
    const sharedState = script && firstJsonObject(script.textContent)?.appProps?.sharedState;
    if (!sharedState) return null;
    const cards = (sharedState.cartList?.grouped_items || []).flatMap(g => g.polycards || []);
    return cards.map(({ unique_id: key, metadata, components, pictures }) => {
      const price = Number(metadata.unit_price);
      const picture = pictures?.pictures?.[0]?.id;
      return {
        key,
        title: components.find(c => c.type === 'title')?.title.text || key,
        url: productUrl(new URL(`https://${metadata.url}${metadata.url_params || ''}`)),
        image: picture ? `https://http2.mlstatic.com/D_Q_NP_2X_${picture}-I.webp` : '',
        price: metadata.status === 'active' && price > 0 ? price : null,
      };
    });
  }

  function recordCart(items) {
    const keys = new Set(items.map(item => item.key));
    for (const product of loadProducts()) {
      if (!product.inCart || keys.has(product.key)) continue;
      if (product.ignored) deleteProduct(product.key);
      else saveProduct({ ...product, inCart: false });
    }
    for (const item of items) {
      const saved = loadProduct(item.key);
      if (!saved?.ignored) record({ ...saved, key: item.key, inCart: true }, item);
    }
  }

  // ---------- Reading a product page ----------

  const isProductUrl = url => /\/u?p\/MCOU?\d+|^\/MCO-?\d+-/.test(url.pathname);

  function itemIdFromUrl(url) {
    const fromFilter = url.searchParams.get('pdp_filters')?.match(/item_id:(MCO\d+)/);
    const fromHash = url.hash.match(/[#&]wid=(MCO\d+)/);
    const fromPath = url.pathname.match(/^\/MCO-?(\d+)-/);
    return fromFilter?.[1] || fromHash?.[1] || (fromPath ? `MCO${fromPath[1]}` : '');
  }

  // Drops the tracking parameters but keeps the seller's listing and the variation.
  function productUrl(url, itemId = itemIdFromUrl(url)) {
    const clean = new URL(url.pathname, url.origin);
    const variation = url.searchParams.get('variation');
    const isListing = /^\/MCO-?\d+-/.test(url.pathname);
    if (itemId && !isListing) clean.searchParams.set('pdp_filters', `item_id:${itemId}`);
    if (variation) clean.searchParams.set('variation', variation);
    return clean.href;
  }

  function readMoney(node) {
    const fraction = node?.querySelector('.andes-money-amount__fraction')?.textContent;
    if (!fraction) return null;
    const cents = node.querySelector('.andes-money-amount__cents')?.textContent || '0';
    return Number(`${fraction.replace(/\D/g, '')}.${cents.replace(/\D/g, '')}`) || null;
  }

  function readOffer(doc) {
    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try {
        data = JSON.parse(script.textContent);
      } catch {
        continue; // Another block, or the visible price, can still have the data.
      }
      const product = [data].flat().find(entry => entry?.['@type'] === 'Product');
      const offer = [product?.offers].flat()[0];
      if (offer) return offer;
    }
    return null;
  }

  function readPrice(doc) {
    const offer = readOffer(doc);
    const messages = [...doc.querySelectorAll('.ui-pdp-message, .andes-message')];
    const isPaused = messages.some(node => /pausada|finalizada/i.test(node.textContent));
    if (isPaused || /OutOfStock|Discontinued/i.test(offer?.availability || '')) return null;
    const line = doc.querySelector('.ui-pdp-price__second-line');
    return (
      Number(line?.querySelector('meta[itemprop="price"]')?.content) ||
      readMoney(line?.querySelector('.andes-money-amount:not(.andes-money-amount--previous)')) ||
      Number(offer?.price || offer?.lowPrice) ||
      null
    );
  }

  // Returns null when the document isn't a product page.
  function readProductPage(doc, url) {
    const title = doc.querySelector('h1.ui-pdp-title')?.textContent.trim();
    if (!title) return null;
    const buyBoxInput = doc.querySelector(
      '.ui-pdp-buybox input[name="item_id"], #buybox-form input[name="item_id"]'
    );
    const itemId = buyBoxInput?.value || itemIdFromUrl(url);
    const variation = url.searchParams.get('variation');
    const id = itemId || url.pathname.match(/\/u?p\/(MCOU?\d+)/)?.[1];
    if (!id) return null;
    return {
      key: variation ? `${id}_${variation}` : id,
      itemId,
      title,
      url: productUrl(url, itemId),
      image: doc.querySelector('meta[property="og:image"]')?.content || '',
      price: readPrice(doc),
    };
  }

  // ---------- Daily check ----------

  const REQUEST_GAP_MS = 5000;
  const RETRY_MS = 3 * 60 * 60 * 1000;
  const LOCK_MS = 3 * 60 * 1000; // Longer than a request plus a throttled background timer.
  const DUE_POLL_MS = 10 * 60 * 1000;
  const TAB_ID = crypto.randomUUID();

  class BlockedError extends Error {}

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const isToday = at => new Date(at).toDateString() === new Date().toDateString();
  const parseHtml = html => new DOMParser().parseFromString(html, 'text/html');

  // Some sites forbid parsing HTML (Trusted Types). Another tab will do the check instead.
  function canParseHtml() {
    try {
      parseHtml('');
      return true;
    } catch {
      return false;
    }
  }

  function request(url) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 30000,
        onload: resolve,
        onerror: () => reject(new Error('Network error')),
        ontimeout: () => reject(new Error('MercadoLibre took too long to answer')),
      });
    });
  }

  async function fetchPage(url) {
    const response = await request(url);
    const finalUrl = response.finalUrl || url;
    if (finalUrl.includes('account-verification') || [403, 429].includes(response.status)) {
      throw new BlockedError('MercadoLibre asked for a verification. Open it and sign in.');
    }
    return { status: response.status, doc: parseHtml(response.responseText) };
  }

  async function checkCart() {
    const { doc } = await fetchPage(CART_URL);
    const items = readCart(doc);
    if (!items) throw new Error('The cart could not be read. Are you signed in?');
    recordCart(items);
  }

  async function checkProductPage(product) {
    const url = new URL(product.url);
    const { status, doc } = await fetchPage(product.url);
    const isGone = status === 404 || status === 410;
    const page = isGone ? { price: null } : readProductPage(doc, url);
    if (!page) throw new Error('No product found on its page');
    // When a listing ends, the page shows another seller's offer, which is not the same price.
    const expected = itemIdFromUrl(url);
    const isOtherOffer = expected && page.itemId && page.itemId !== expected;
    const saved = loadProduct(product.key);
    if (!saved || saved.ignored) return; // Removed while the request was running.
    record(saved, isOtherOffer ? { price: null } : page);
  }

  async function takeLock() {
    const lock = GM_getValue(LOCK_KEY, null);
    if (lock && Date.now() - lock.at < LOCK_MS) return false;
    GM_setValue(LOCK_KEY, { id: TAB_ID, at: Date.now() });
    await sleep(1000); // If two tabs start together, the last one to write keeps the lock.
    return GM_getValue(LOCK_KEY, null)?.id === TAB_ID;
  }

  function notifyDrops(before, after) {
    const drops = after.filter(product => {
      const old = before.get(product.key)?.history.at(-1);
      return old && product.available && product.history.at(-1).price < old.price;
    });
    if (!drops.length) return;
    const lines = drops.slice(0, 4).map(product => {
      const mark = summarize(product).isLowest ? ' (lowest so far)' : '';
      return `${formatMoney(product.history.at(-1).price)}${mark} · ${product.title}`;
    });
    GM_notification({
      title: drops.length === 1 ? 'A price dropped' : `${drops.length} prices dropped`,
      text: lines.join('\n'),
    });
  }

  // Returns the problem to show the user, or an empty string.
  async function checkAll(isForced, onProgress) {
    let problem = '';
    try {
      await checkCart();
    } catch (error) {
      if (error instanceof BlockedError) throw error;
      problem = error.message;
    }
    const pending = trackedProducts().filter(
      product => !product.inCart && (isForced || !isToday(product.checkedAt))
    );
    for (const [index, product] of pending.entries()) {
      onProgress(`Checking ${index + 1} of ${pending.length}…`);
      GM_setValue(LOCK_KEY, { id: TAB_ID, at: Date.now() });
      await sleep(REQUEST_GAP_MS);
      try {
        await checkProductPage(product);
      } catch (error) {
        if (error instanceof BlockedError) throw error;
        const saved = loadProduct(product.key);
        if (saved && !saved.ignored) saveProduct({ ...saved, error: error.message });
      }
    }
    return problem;
  }

  // Returns false when another tab is already checking.
  async function runCheck({ isForced = false, onProgress = () => {} } = {}) {
    if (!(await takeLock())) return false;
    const before = new Map(trackedProducts().map(product => [product.key, product]));
    let problem = '';
    try {
      onProgress('Checking the cart…');
      problem = await checkAll(isForced, onProgress);
    } catch (error) {
      problem = error.message;
    } finally {
      GM_deleteValue(LOCK_KEY);
    }
    GM_setValue(CHECK_KEY, { at: Date.now(), problem });
    notifyDrops(before, trackedProducts());
    return true;
  }

  function isCheckDue() {
    if (!trackedProducts().length) return false;
    const last = GM_getValue(CHECK_KEY, null);
    if (!last) return true;
    return last.problem ? Date.now() - last.at > RETRY_MS : !isToday(last.at);
  }

  function startDailyCheck(onDone) {
    if (!canParseHtml()) return;
    const checkIfDue = async () => {
      if (isCheckDue() && (await runCheck())) onDone();
    };
    checkIfDue();
    setInterval(checkIfDue, DUE_POLL_MS);
  }

  // ---------- Text ----------

  const moneyFormat = new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  const formatMoney = value => moneyFormat.format(value);
  const formatDate = at => new Date(at).toLocaleDateString('en', { dateStyle: 'medium' });
  const formatDateTime = at =>
    new Date(at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short' });

  function formatPercent(ratio) {
    const percent = Math.abs(ratio * 100);
    return `${percent < 10 ? Number(percent.toFixed(1)) : Math.round(percent)} %`;
  }

  // Returns [text, tone] lines for a tracked product.
  function describe(product) {
    const summary = summarize(product);
    if (!summary) return [['Tracking. No price yet, it is unavailable', 'muted']];
    const { current, previous, lowest, change, isLowest } = summary;
    const lines = [];
    if (!product.available) {
      lines.push([`Unavailable. Last price ${formatMoney(current.price)}`, 'muted']);
    }
    if (!previous) {
      lines.push([`No changes since ${formatDate(current.at)}`, 'muted']);
      return lines;
    }
    const isDrop = change < 0;
    const difference = formatMoney(Math.abs(current.price - previous.price));
    lines.push([
      `${isDrop ? '▼' : '▲'} ${difference} (${formatPercent(change)}) on ${formatDate(current.at)}`,
      isDrop ? 'good' : 'bad',
    ]);
    if (isLowest) lines.push(['★ Lowest price so far', 'good']);
    else {
      const above = formatPercent(current.price / lowest.price - 1);
      lines.push([
        `Lowest ${formatMoney(lowest.price)} on ${formatDate(lowest.at)} (now ${above} above)`,
        'muted',
      ]);
    }
    return lines;
  }

  // ---------- UI ----------

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }

  const COLORS = { good: '#00803c', bad: '#c62828', muted: '#666' };
  const BOX_CLASS = 'tm-price-tracker';

  function lineNodes(product) {
    return describe(product).map(([text, tone]) => {
      const node = el('div', { textContent: text });
      node.style.color = COLORS[tone];
      return node;
    });
  }

  function linkButton(text, onClick) {
    const button = el('button', { type: 'button', textContent: text });
    button.style.cssText =
      'border: 0; background: none; padding: 4px 0; color: #2968c8; font: inherit; ' +
      'cursor: pointer;';
    button.addEventListener('click', onClick);
    return button;
  }

  // Puts the box after the anchor. It is rebuilt only when its data changes, otherwise the
  // MutationObserver would loop.
  function renderBox(scope, anchor, data, buildChildren) {
    const signature = JSON.stringify(data);
    const old = scope.querySelector(`.${BOX_CLASS}`);
    if (old?.dataset.signature === signature) return;
    const box = el('div', { className: BOX_CLASS }, ...buildChildren());
    box.dataset.signature = signature;
    box.style.cssText = 'margin: 6px 0; font-size: 12px; line-height: 1.4; font-weight: 600;';
    if (IS_CART) box.style.textAlign = 'right';
    old?.remove();
    anchor.after(box);
  }

  function renderCartBoxes() {
    for (const card of document.querySelectorAll('.cl-item-card')) {
      const key = card.querySelector('.poly-card[id]')?.id;
      const anchor = card.querySelector('.cl-item-card__two-columns-layout');
      const product = key && loadProduct(key);
      if (!product || !anchor) continue;
      renderBox(card, anchor, product, () => {
        if (!product.ignored) return lineNodes(product);
        const track = () => {
          const item = cartItems.find(entry => entry.key === key);
          if (item) record({ key, inCart: true }, item);
          refresh();
        };
        return [linkButton('+ Track price', track)];
      });
    }
  }

  function renderProductBox() {
    const url = new URL(location.href);
    const page = isProductUrl(url) ? readProductPage(document, url) : null;
    if (!page) return;
    let product = loadProduct(page.key);
    const isTracked = Boolean(product) && !product.ignored;
    // Cart products are only updated from the cart, so both prices never mix in one history.
    if (isTracked && !product.inCart) {
      const isNewPrice = product.history.at(-1)?.price !== page.price;
      const hasNews = page.price !== null && (isNewPrice || !product.available);
      if (hasNews || !isToday(product.checkedAt)) product = record(product, page);
    }
    const anchor =
      document.querySelector('.ui-pdp-container__row--price') ||
      document.querySelector('.ui-pdp-price') ||
      document.querySelector('h1.ui-pdp-title');
    renderBox(document, anchor, [page.key, isTracked && product], () => {
      const onClick = () => {
        // Read again: the user may have picked another variation since the box was drawn.
        const latest = readProductPage(document, new URL(location.href));
        if (isTracked) stopTracking(product);
        else if (latest) record({ key: latest.key, inCart: Boolean(product?.inCart) }, latest);
        refresh();
      };
      const button = linkButton(isTracked ? 'Stop tracking' : '+ Track price', onClick);
      return isTracked ? [...lineNodes(product), button] : [button];
    });
  }

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Proxima Nova", -apple-system, Roboto, Arial, sans-serif; }
    [hidden] { display: none !important; }
    button { cursor: pointer; }
    button:disabled { opacity: .5; cursor: default; }
    .open { position: fixed; left: 20px; bottom: 20px; z-index: 9999; border: 0;
      border-radius: 24px; padding: 12px 18px; background: #3483fa; color: #fff; font-size: 14px; font-weight: 600;
      box-shadow: 0 2px 10px #0004; }
    dialog { width: min(1080px, 94vw); height: 88vh; padding: 0; border: 0; border-radius: 8px;
      color: #333; background: #fff; font-size: 14px; }
    dialog[open] { display: flex; flex-direction: column; }
    dialog::backdrop { background: #0008; }
    header { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 14px 16px;
      background: #fff159; }
    h2 { margin: 0; font-size: 17px; }
    .status { flex: 1; font-size: 13px; }
    .plain { border: 0; background: none; color: #2968c8; font-size: 14px; padding: 6px; }
    .scroll { flex: 1; overflow: auto; }
    table { width: 100%; border-collapse: collapse; }
    th { position: sticky; top: 0; background: #f5f5f5; text-align: left; padding: 10px;
      font-size: 13px; }
    td { padding: 8px 10px; border-top: 1px solid #eee; vertical-align: middle; }
    td img { width: 52px; height: 52px; object-fit: contain; display: block; }
    td a { color: #333; text-decoration: none; }
    td a:hover { color: #2968c8; }
    .num { white-space: nowrap; }
    .price { font-weight: 700; font-size: 16px; }
    small, details { margin-top: 3px; color: #737373; font-size: 12px; }
    small { display: block; }
    small.warn { color: #a86400; }
    summary { cursor: pointer; }
    tr.best { background: #e9f8ef; }
    footer { padding: 9px 16px; border-top: 1px solid #eee; color: #737373; font-size: 12px; }
  `;

  const host = el('div', { id: 'tm-price-tracker' });
  const shadow = host.attachShadow({ mode: 'open' });
  const openButton = el('button', { className: 'open', type: 'button' });
  const status = el('span', { className: 'status', role: 'status' });
  const checkButton = el('button', {
    className: 'plain',
    type: 'button',
    textContent: 'Check now',
  });
  const closeButton = el('button', { className: 'plain', type: 'button', textContent: 'Close' });
  const tableBody = el('tbody');
  const columns = ['', 'Product', 'Price', 'Last change', 'Lowest', 'Highest', ''];
  const headRow = el('tr', {}, ...columns.map(text => el('th', { textContent: text })));
  const dialog = el(
    'dialog',
    { ariaLabel: 'Tracked prices' },
    el('header', {}, el('h2', { textContent: 'Tracked prices' }), status, checkButton, closeButton),
    el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, headRow), tableBody)),
    el('footer', { textContent: 'Prices are per unit and exclude coupons and shipping.' })
  );
  shadow.append(el('style', { textContent: CSS }), openButton, dialog);

  function moneyCell(entry) {
    if (!entry) return el('td', { className: 'num', textContent: '—' });
    return el(
      'td',
      { className: 'num' },
      formatMoney(entry.price),
      el('small', { textContent: formatDate(entry.at) })
    );
  }

  function productCell(product) {
    const link = el('a', {
      href: product.url,
      target: '_blank',
      rel: 'noopener',
      textContent: product.title,
    });
    const origin = product.inCart ? 'In your cart' : 'Added by you or no longer in your cart';
    const checked = `${origin} · checked ${formatDateTime(product.checkedAt)}`;
    const cell = el('td', {}, link, el('small', { textContent: checked }));
    if (product.error) cell.append(el('small', { className: 'warn', textContent: product.error }));
    if (product.history.length > 1) {
      const entries = product.history.toReversed();
      const texts = entries.map(({ at, price }) => `${formatDate(at)}: ${formatMoney(price)}`);
      cell.append(
        el(
          'details',
          {},
          el('summary', { textContent: `History (${texts.length})` }),
          ...texts.map(text => el('div', { textContent: text }))
        )
      );
    }
    return cell;
  }

  function changeCell(summary) {
    if (!summary?.previous) return el('td', { textContent: '—' });
    const { change, current } = summary;
    const label = el('span', {
      className: 'price',
      textContent: `${change < 0 ? '▼' : '▲'} ${formatPercent(change)}`,
    });
    label.style.color = change < 0 ? COLORS.good : COLORS.bad;
    return el(
      'td',
      { className: 'num' },
      label,
      el('small', { textContent: `was ${formatMoney(summary.previous.price)}` }),
      el('small', { textContent: formatDate(current.at) })
    );
  }

  function productRow(product) {
    const summary = summarize(product);
    const removeButton = el('button', {
      className: 'plain',
      type: 'button',
      textContent: '✕',
      title: 'Stop tracking and delete its history',
      ariaLabel: `Stop tracking ${product.title}`,
    });
    removeButton.addEventListener('click', () => {
      stopTracking(product);
      refresh();
    });
    const priceCell = el(
      'td',
      { className: 'num' },
      el('span', {
        className: 'price',
        textContent: summary ? formatMoney(summary.current.price) : '—',
      })
    );
    if (!product.available) {
      priceCell.append(el('small', { className: 'warn', textContent: 'Unavailable' }));
    }
    return el(
      'tr',
      { className: summary?.isLowest && product.available ? 'best' : '' },
      el(
        'td',
        {},
        product.image ? el('img', { src: product.image, alt: '', loading: 'lazy' }) : ''
      ),
      productCell(product),
      priceCell,
      changeCell(summary),
      moneyCell(summary?.lowest),
      moneyCell(summary?.highest),
      el('td', {}, removeButton)
    );
  }

  function renderStatus() {
    if (checkButton.disabled) return; // The running check writes its own progress.
    const last = GM_getValue(CHECK_KEY, null);
    const when = last ? `Last check: ${formatDateTime(last.at)}` : 'No daily check yet';
    status.textContent = last?.problem ? `${when}. ${last.problem}` : when;
  }

  // Biggest drops first.
  function renderTable(products) {
    const change = product => summarize(product)?.change ?? 0;
    const sorted = products.toSorted(
      (a, b) => change(a) - change(b) || a.title.localeCompare(b.title, 'es')
    );
    tableBody.replaceChildren(...sorted.map(productRow));
    if (!sorted.length) {
      const text = 'Nothing tracked yet. Open your cart, or use "Track price" on a product.';
      tableBody.append(el('tr', {}, el('td', { colSpan: columns.length, textContent: text })));
    }
  }

  // ---------- Wiring ----------

  let cartItems = [];
  let lastSignature = '';

  function refresh() {
    if (!host.isConnected) document.body.append(host);
    if (IS_CART) renderCartBoxes();
    else renderProductBox();
    const products = trackedProducts();
    const label = `📉 Tracked prices (${products.length})`;
    if (openButton.textContent !== label) openButton.textContent = label;
    if (!dialog.open) return;
    renderStatus();
    // Rebuilding only on changes keeps the open histories and the focus.
    const signature = JSON.stringify(products);
    if (signature === lastSignature) return;
    lastSignature = signature;
    renderTable(products);
  }

  function startUi() {
    openButton.addEventListener('click', () => {
      dialog.showModal();
      refresh();
    });
    closeButton.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
    checkButton.addEventListener('click', async () => {
      checkButton.disabled = true;
      const onProgress = text => {
        status.textContent = text;
      };
      const isDone = await runCheck({ isForced: true, onProgress });
      checkButton.disabled = false;
      refresh();
      if (!isDone) status.textContent = 'Another tab is already checking the prices.';
    });

    if (IS_CART) {
      const items = readCart(document);
      if (items) recordCart(items);
      cartItems = items || [];
    }
    let refreshTimer = 0;
    new MutationObserver(() => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refresh, 500);
    }).observe(document.body, { childList: true, subtree: true });
    refresh();
  }

  if (IS_STORE) startUi();
  startDailyCheck(() => {
    if (IS_STORE) refresh();
  });
})();
