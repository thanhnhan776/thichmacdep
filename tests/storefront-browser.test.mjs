import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = join(root, 'node_modules/wrangler/bin/wrangler.js');
const env = { ...process.env, CI: 'true', NG_CLI_ANALYTICS: 'false', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', WRANGLER_LOAD_DOT_ENV: 'false' };
let build;
const buildStorefront = () => build ??= run([join(root, 'apps/storefront/node_modules/@angular/cli/bin/ng.js'), 'build', '--project', 'storefront'], join(root, 'apps/storefront'));

async function chromePath() {
  const candidates = process.env.CHROME_PATH ? [process.env.CHROME_PATH] : [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
  ];
  for (const path of candidates) {
    try { await access(path, constants.X_OK); return path; } catch { /* try next */ }
  }
}

function start(command, args, cwd = root) {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-32000); });
  return { child, output: () => output };
}

async function stop(process) {
  const { child } = process;
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit', { signal: AbortSignal.timeout(10000) });
  try { globalThis.process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  if (!await Promise.race([exited.then(() => true), delay(5000).then(() => false)])) {
    try { globalThis.process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    await exited;
  }
}

async function run(args, cwd = root) {
  const process = start(globalThis.process.execPath, args, cwd);
  try {
    const [code, signal] = await once(process.child, 'exit');
    assert.equal(code, 0, `command failed (${signal ?? code}): ${process.output()}`);
  } finally { await stop(process); }
}

async function port() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function waitFor(check, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}`);
}

class CDP {
  constructor(socket) {
    this.socket = socket;
    this.next = 0;
    this.pending = new Map();
    this.listeners = new Map();
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result);
      } else for (const listener of this.listeners.get(message.method) ?? []) listener(message.params);
    });
    socket.addEventListener('close', () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('Chrome DevTools connection closed'));
      }
      this.pending.clear();
    });
  }
  on(method, listener) { this.listeners.set(method, [...(this.listeners.get(method) ?? []), listener]); }
  send(method, params = {}) {
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Chrome DevTools timed out: ${method}`));
      }, 10000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
}

test('local SSR catalog hydrates and works in offline Chrome', { timeout: 180000 }, async () => {
  const chrome = await chromePath();
  assert.ok(chrome, 'requires Google Chrome (or CHROME_PATH)');
  assert.equal(typeof WebSocket, 'function', 'requires Node native WebSocket');
  const dir = await mkdtemp(join(tmpdir(), 'storefront-browser-'));
  const state = join(dir, 'state');
  const envFile = join(dir, 'empty.env');
  let worker, browser, socket;
  try {
    await writeFile(envFile, '');
    const d1 = (...args) => run([wrangler, 'd1', ...args, '--local', '-c', 'wrangler.jsonc', '--persist-to', state]);
    await d1('migrations', 'apply', 'DB');
    await d1('execute', 'DB', '--file', 'scripts/seed-local.sql');
    await d1('execute', 'DB', '--command', "UPDATE products SET description = 'Product description' WHERE id = 'prod-linen-shirt'; UPDATE product_variants SET description = 'Variant <strong>description</strong>' WHERE id = 'variant-linen-shirt-m';");
    await d1('execute', 'DB', '--command', "INSERT INTO product_images (id, product_id, source_url, alt_text, position, created_at, updated_at) VALUES ('browser-image', 'prod-linen-shirt', 'https://cdn2-retail-images.kiotviet.vn/synthetic-browser.jpg', 'Synthetic image', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')");
    await buildStorefront();
    const base = `http://127.0.0.1:${await port()}`;
    worker = start(process.execPath, [wrangler, 'dev', '-c', 'apps/storefront/wrangler.jsonc', '-c', 'wrangler.jsonc', '--local', '--ip', '127.0.0.1', '--port', new URL(base).port, '--persist-to', state, '--env-file', envFile, '--var', 'SITE_ORIGIN:https://storefront.example.test']);
    await waitFor(() => {
      if (worker.child.exitCode !== null || worker.child.signalCode !== null) throw new Error(`Worker exited: ${worker.output()}`);
      return /ready on/i.test(worker.output());
    }, 'Worker', 45000);
    for (const [path, heading] of [['/products', 'Tất cả sản phẩm'], ['/products/linen-shirt', 'Linen Shirt']]) {
      const response = await fetch(base + path, { signal: AbortSignal.timeout(10000) });
      assert.equal(response.status, 200);
      assert.match(await response.text(), new RegExp(`<h1[^>]*>${heading}</h1>`));
    }
    const debugPort = await port();
    browser = start(chrome, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost', `--user-data-dir=${join(dir, 'profile')}`, `--remote-debugging-port=${debugPort}`, 'about:blank']);
    const targets = await waitFor(async () => {
      if (browser.child.exitCode !== null || browser.child.signalCode !== null) throw new Error(`Chrome exited: ${browser.output()}`);
      try { return await (await fetch(`http://127.0.0.1:${debugPort}/json`, { signal: AbortSignal.timeout(1000) })).json(); } catch { return null; }
    }, 'Chrome DevTools');
    const target = targets.find(item => item.type === 'page');
    assert.ok(target?.webSocketDebuggerUrl, 'Chrome page target');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await once(socket, 'open');
    const cdp = new CDP(socket);
    const errors = [];
    const blocked = [];
    cdp.on('Runtime.consoleAPICalled', event => {
      if (event.type === 'error' || event.type === 'warning') errors.push(event.args.map(arg => arg.value ?? arg.description ?? '').join(' '));
    });
    cdp.on('Runtime.exceptionThrown', event => errors.push(event.exceptionDetails.text + ' ' + (event.exceptionDetails.exception?.description ?? '')));
    cdp.on('Fetch.requestPaused', event => {
      const url = new URL(event.request.url);
      const local = url.hostname === '127.0.0.1' && url.port === new URL(base).port;
      if (!local) blocked.push(event.request.url);
      cdp.send(local ? 'Fetch.continueRequest' : 'Fetch.failRequest', local ? { requestId: event.requestId } : { requestId: event.requestId, errorReason: 'BlockedByClient' }).catch(error => errors.push(String(error)));
    });
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
    const wait = (expression, label) => waitFor(() => cdp.evaluate(expression), label, 20000);
    const navigate = async path => {
      await cdp.evaluate('window.__browserTestPreviousDocument = true');
      await cdp.send('Page.navigate', { url: base + path });
      await wait(`!window.__browserTestPreviousDocument && location.pathname === ${JSON.stringify(path.split('?')[0])} && document.readyState === 'complete'`, path);
    };
    const viewport = async width => {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
      assert.equal(await cdp.evaluate('document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth'), true, `horizontal overflow at ${width}px`);
    };
    await navigate('/products');
    await wait("[...document.querySelectorAll('app-product-card h3')].some(h => h.textContent.includes('Linen Shirt'))", 'listing');
    await wait("document.querySelector('app-product-card .image-fallback')", 'offline listing image fallback');
    await viewport(375);
    await viewport(1440);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    assert.equal(await cdp.evaluate("document.activeElement?.classList.contains('skip-link')"), true, 'keyboard Tab focuses skip link');
    await cdp.evaluate("document.querySelector('#catalog-search').value = 'linen'; document.querySelector('.search').requestSubmit()");
    await wait("location.search.includes('keyword=linen') && document.querySelectorAll('app-product-card').length === 1 && document.querySelector('app-product-card h3')?.textContent.includes('Linen Shirt')", 'hydrated search');
    await cdp.evaluate("document.querySelector('app-product-card a').click()");
    await wait("location.pathname === '/products/linen-shirt' && document.querySelector('app-product-detail h1')?.textContent === 'Linen Shirt'", 'client navigation');
    // Also load detail directly so this page's server HTML is hydrated independently.
    await navigate('/products/linen-shirt');
    await wait("document.querySelector('app-product-detail .placeholder')?.textContent.includes('Không có hình ảnh')", 'offline detail image fallback');
    await viewport(375);
    await viewport(1440);
    assert.deepEqual(await cdp.evaluate("[...document.querySelectorAll('app-product-detail .description')].map(p => p.textContent)"), ['Product description']);
    await cdp.evaluate("[...document.querySelectorAll('.variants button')].find(b => b.textContent.trim() === 'size: M').click()");
    await wait("[...document.querySelectorAll('.variants button')].find(b => b.textContent.trim() === 'size: M')?.getAttribute('aria-pressed') === 'true'", 'hydrated detail variant');
    assert.deepEqual(await cdp.evaluate("[...document.querySelectorAll('app-product-detail .description')].map(p => p.textContent)"), ['Product description', 'Variant <strong>description</strong>']);
    assert.equal(await cdp.evaluate("document.querySelector('app-product-detail .description strong')"), null);
    await cdp.evaluate("[...document.querySelectorAll('.variants button')].find(b => b.textContent.trim() === 'size: L').click()");
    await wait("[...document.querySelectorAll('.variants button')].find(b => b.textContent.trim() === 'size: L')?.getAttribute('aria-pressed') === 'true'", 'variant without description');
    assert.deepEqual(await cdp.evaluate("[...document.querySelectorAll('app-product-detail .description')].map(p => p.textContent)"), ['Product description']);
    assert.ok(blocked.some(url => url.includes('synthetic-browser.jpg')), 'synthetic external image was blocked');
    assert.deepEqual(errors.filter(error => /hydrat|NG05\d\d/i.test(error)), [], `hydration errors: ${errors.join('\n')}`);
  } finally {
    socket?.close();
    if (browser) await stop(browser);
    if (worker) await stop(worker);
    await rm(dir, { recursive: true, force: true });
  }
});

const productionOrigin = 'https://thichmacdep.com.vn';
const tagSource = 'https://www.googletagmanager.com/gtag/js?id=G-NTPT0R6Y60';
const consentKey = 'storefront-analytics-consent';
const productId = 'c88cb72d-db51-4ebb-9a9d-bdfaa459c021';
const sentinels = {
  location: 'zz-private-location',
  search: 'zz-private-search',
  campaign: 'zz-private-campaign',
  referrer: 'zz-private-referrer',
  clipboard: 'zz-private-clipboard',
  messenger: 'm.me/thichmacdep3007',
  tiktok: 'tiktok.com/@thich_mac_dep_vn',
};

function fixtureApi(request) {
  const product = {
    id: productId, sku: null, slug: sentinels.location, name: sentinels.clipboard,
    shortDescription: null, description: null, brandName: null, priceMinor: 120000, currency: 'VND',
    website: { seoTitle: null, seoDescription: null, marketingDescription: null, isFeatured: false, displayOrder: 0 },
  };
  switch (new URL(request.url).pathname) {
    case '/api/categories': return Response.json([]);
    case '/api/products': return Response.json({ items: [{ ...product, primaryImage: null, sizes: [] }], total: 1, page: 1, pageSize: 20 });
    case `/api/products/${product.slug}`: return Response.json({ ...product, images: [], variants: [], categories: [] });
    case '/api/store-settings': return Response.json({
      storeName: 'Fixture store', defaultCurrency: 'VND', tiktokUrl: null, instagramUrl: null, zaloUrl: null,
      messengerUrl: null, otherContactUrl: null, logoUrl: null,
    });
    default: return new Response(null, { status: 404 });
  }
}

async function analyticsFixture() {
  const { default: worker } = await import('../apps/storefront/dist/storefront/server/server.mjs');
  const directory = join(root, 'apps/storefront/dist/storefront/browser');
  const types = { js: 'text/javascript', css: 'text/css' };
  const assets = new Map((await readdir(directory))
    .filter(name => /\.(?:js|css)$/.test(name)).map(name => ['/' + name, name]));
  return {
    enabled: false,
    async fetch(request) {
      return worker.fetch(request, {
        SITE_ORIGIN: productionOrigin,
        GA4_ENABLED: this.enabled,
        GA4_MEASUREMENT_ID: 'G-NTPT0R6Y60',
        API: { fetch: fixtureApi },
        ASSETS: { fetch: async request => {
          const name = assets.get(new URL(request.url).pathname);
          return name
            ? new Response(await readFile(join(directory, name)), { headers: { 'Content-Type': types[name.split('.').at(-1)] } })
            : new Response(null, { status: 404 });
        } },
      });
    },
  };
}

// Models the tag's cookie and automatic-event behavior only for the offline regression test.
const stubTag = Buffer.from(`(() => {
  const layer = window.dataLayer;
  const disabled = () => window['ga-disable-G-NTPT0R6Y60'] !== false;
  let settings, started = false;
  function hit(event, fields) {
    if (disabled() || !fields) return;
    const query = new URLSearchParams({ en: event, dl: fields.page_location, dr: fields.page_referrer, dt: fields.page_title });
    const product = fields.product_id || fields.items?.[0]?.item_id;
    if (product) query.set('ep.product_id', product);
    if (fields.chat_channel) query.set('ep.chat_channel', fields.chat_channel);
    fetch('https://www.google-analytics.com/g/collect', {
      method: 'POST', mode: 'no-cors', keepalive: true, body: query.toString(),
    }).catch(() => {});
  }
  const push = layer.push.bind(layer);
  layer.push = command => {
    if (command[0] === 'config') {
      settings = command[2];
      document.cookie = '_ga=fixture; Secure; Path=/';
      document.cookie = '_ga_NTPT0R6Y60=fixture; Secure; Path=/';
      if (!started) hit('session_start', settings);
      started = true;
      if (settings.send_page_view !== false) hit('page_view', settings);
    } else if (command[0] === 'event') hit(command[1], command[2]);
    return push(command);
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) hit('user_engagement', settings); });
  window.addEventListener('pagehide', () => hit('user_engagement', settings));
})();`);

async function openAnalyticsBrowser(chrome, dir, state) {
  // Defense in depth: the only proxy denies both ordinary HTTP and CONNECT. Nothing reaches DNS
  // or an external socket even if a popup or other target is not attached to Fetch interception.
  const proxy = createHttpServer((_request, response) => response.writeHead(403).end());
  state.proxySockets = new Set();
  proxy.on('connection', socket => {
    state.proxySockets.add(socket);
    socket.once('close', () => state.proxySockets.delete(socket));
  });
  proxy.on('connect', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'));
  proxy.listen(0, '127.0.0.1');
  state.proxy = proxy;
  await once(proxy, 'listening');
  const debugPort = await port();
  state.browser = start(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-extensions', '--disable-quic',
    `--proxy-server=http://127.0.0.1:${proxy.address().port}`, '--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    `--user-data-dir=${join(dir, 'profile')}`, `--remote-debugging-port=${debugPort}`, 'about:blank',
  ]);
  const target = await waitFor(async () => {
    if (state.browser.child.exitCode !== null || state.browser.child.signalCode !== null) throw new Error(state.browser.output());
    try {
      const targets = await (await fetch(`http://127.0.0.1:${debugPort}/json`, { signal: AbortSignal.timeout(1000) })).json();
      return targets.find(item => item.type === 'page');
    } catch { return null; }
  }, 'isolated Chrome target');
  state.socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(state.socket, 'open', { signal: AbortSignal.timeout(10000) });
  return { cdp: new CDP(state.socket), targetId: target.id };
}

function fulfill(cdp, requestId, status, headers, body) {
  return cdp.send('Fetch.fulfillRequest', {
    requestId, responseCode: status, responseHeaders: Array.from(headers, ([name, value]) => ({ name, value })),
    body: body.toString('base64'),
  });
}

async function interceptAnalytics(cdp, fixture, tag, realTag) {
  const external = [], attempted = [], errors = [];
  const extraHeaders = new Map();
  cdp.on('Network.requestWillBeSentExtraInfo', event => extraHeaders.set(event.requestId, event.headers));
  const paused = async ({ requestId, networkId, request }) => {
    const url = new URL(request.url);
    if (url.origin === productionOrigin) {
      const response = await fixture.fetch(new Request(url, { method: request.method, headers: request.headers }));
      return fulfill(cdp, requestId, response.status, response.headers, Buffer.from(await response.arrayBuffer()));
    }
    const label = `${request.method} ${url.origin}${url.pathname}`;
    attempted.push(label);
    let body = '';
    if (request.hasPostData || request.postDataEntries?.length || typeof request.postData === 'string') {
      const entries = request.postDataEntries ?? [];
      if (entries.length && entries.every(entry => typeof entry.bytes === 'string')) {
        body = Buffer.concat(entries.map(entry => Buffer.from(entry.bytes, 'base64'))).toString();
      } else if (typeof request.postData === 'string') {
        body = request.postData;
      } else {
        if (!networkId) throw new Error(`${label}: no Network request ID for body inspection`);
        try {
          const { postData } = await cdp.send('Network.getRequestPostData', { requestId: networkId });
          if (typeof postData !== 'string') throw new Error('missing body');
          body = postData;
        } catch (error) {
          const reason = /No resource|No post data|No data found/i.exec(String(error))?.[0] ?? 'unavailable';
          throw new Error(`${label}: Network.getRequestPostData ${reason}`);
        }
      }
    }
    external.push({ url, body, headers: request.headers, networkId, method: request.method });
    if (request.url === tagSource && request.method === 'GET') {
      return fulfill(cdp, requestId, 200, [['Content-Type', 'text/javascript']], tag);
    }
    if (realTag && url.origin === 'https://www.google-analytics.com' && url.pathname === '/g/collect') {
      // Simulate a successful collector locally without forwarding the intercepted request.
      return cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: [] });
    }
    return cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
  };
  cdp.on('Fetch.requestPaused', event => paused(event).catch(async error => {
    errors.push(String(error));
    await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'BlockedByClient' })
      .catch(abortError => errors.push(String(abortError)));
  }));
  await cdp.send('Network.enable', { maxPostDataSize: 65536 });
  await cdp.send('Network.setBypassServiceWorker', { bypass: true });
  await cdp.send('Page.enable');
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
  return { external, attempted, errors, extraHeaders };
}

function isCollection(url) {
  return /(^|\.)google-analytics\.com$/.test(url.hostname) && /\/collect$/.test(url.pathname);
}

function capturedEvents(network) {
  return network.external.filter(request => isCollection(request.url) && request.method !== 'OPTIONS')
    .flatMap(({ url, body }) => (body ? body.split(/\r?\n/).filter(Boolean) : ['']).map(line =>
      new URLSearchParams([...url.searchParams, ...new URLSearchParams(line)])));
}

function assertPrivateTransport(network, { expectCollectorFailure = false } = {}) {
  assert.deepEqual(network.errors, [], 'all interception requests must be inspectable and aborted or fulfilled');
  for (const { url, body, headers, networkId } of network.external) {
    // This fallback is never forwarded or fulfilled. Inspect it only in the forced-failure fixture.
    const blockedFallback = expectCollectorFailure && url.origin === 'https://www.google.com' && url.pathname === '/g/collect';
    assert.ok(url.href === tagSource || isCollection(url) || blockedFallback, `unexpected external destination: ${url.origin}${url.pathname}`);
    const pairs = [...Object.entries(headers), ...Object.entries(network.extraHeaders.get(networkId) ?? {})];
    assert.ok(pairs.every(([key, value]) => key.toLowerCase() !== 'referer' || value === ''), 'HTTP Referer must be absent');
    const raw = `${url.href}\n${body}\n${JSON.stringify(pairs)}`;
    let decoded = raw;
    for (let i = 0; i < 3; i++) decoded = decoded.replace(/(?:%[a-f0-9]{2})+/gi, value => {
      try { return decodeURIComponent(value); } catch { return value; }
    });
    for (const sentinel of Object.values(sentinels)) {
      assert.ok(!raw.includes(sentinel) && !decoded.includes(sentinel), `private sentinel in intercepted request: ${sentinel}`);
    }
  }
}

async function pageControls(cdp, targetId) {
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.origin === ${JSON.stringify(productionOrigin)}) {
      // Avoid writing to the operator's clipboard while exercising the full inquiry handler.
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copiedForTest = text; } } });
      window.addEventListener('pagehide', event => {
        if (event.isTrusted) sessionStorage.setItem('test-pagehide', 'fired');
      });
    }
  ` });
  const wait = (expression, label) => waitFor(() => cdp.evaluate(expression), label, 15000);
  const navigate = async (path, referrer) => {
    await cdp.evaluate('window.__previousAnalyticsDocument = true');
    const result = await cdp.send('Page.navigate', {
      url: productionOrigin + path, ...(referrer && { referrer, referrerPolicy: 'unsafeUrl' }),
    });
    assert.ifError(result.errorText);
    await wait(`!window.__previousAnalyticsDocument && location.pathname === ${JSON.stringify(path.split(/[?#]/)[0])} && document.readyState === 'complete'`, path);
  };
  const click = async selector => {
    const { x, y } = await cdp.evaluate(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      button.scrollIntoView({ block: 'center', behavior: 'instant' });
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    })()`);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', x, y, clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', x, y, clickCount: 1 });
  };
  const background = async () => {
    const { targetId: other } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    try {
      await cdp.send('Target.activateTarget', { targetId: other });
      await wait('document.hidden', 'trusted tab visibility change to hidden');
    } finally {
      await cdp.send('Target.closeTarget', { targetId: other });
      await cdp.send('Target.activateTarget', { targetId });
    }
    await wait('!document.hidden', 'trusted tab visibility change to visible');
  };
  return { wait, navigate, click, background };
}

function assertNoAnalytics(cdp, network) {
  assert.deepEqual(network.external, [], 'no tag or collection request before opt-in');
  return cdp.evaluate(`[
    typeof window.dataLayer,
    Object.hasOwn(window, 'ga-disable-G-NTPT0R6Y60'),
    document.cookie.split(';').some(cookie => /^\\s*_ga(?:_[^=]*)?=/.test(cookie))
  ]`).then(state => assert.deepEqual(state, ['undefined', false, false], 'no queue, tag flag or analytics cookie'));
}

const settingsButton = 'app-analytics-consent .settings';
const choiceButtons = '#storefront-analytics-options:not([hidden]) .actions button';
const catalogPath = `/products?keyword=${sentinels.search}&utm_source=${sentinels.campaign}#${sentinels.location}`;
const appEvents = ['page_view', 'page_view', 'view_item', 'inquiry_copy', 'outbound_chat', 'tiktok_profile_click'];
const automaticEvents = ['first_visit', 'session_start', 'user_engagement'];

async function chooseAnalytics(cdp, page, position, label) {
  if (await cdp.evaluate(`document.querySelector(${JSON.stringify(settingsButton)})?.getAttribute('aria-expanded')`) !== 'true') {
    await page.click(settingsButton);
  }
  const button = `${choiceButtons}:${position}-child`;
  await page.wait(`document.querySelector(${JSON.stringify(button)})`, label);
  await page.click(button);
}

async function startWithExplicitConsent(cdp, page, fixture, network, privacyOptions) {
  await page.navigate('/products');
  await cdp.evaluate(`localStorage.setItem(${JSON.stringify(consentKey)}, 'v1:accepted:6908d9be-c759-4d4a-8485-0560dd799251')`);
  await page.navigate('/products?keyword=switch-off');
  await page.background();
  assert.equal(await cdp.evaluate(`!!document.querySelector(${JSON.stringify(settingsButton)})`), false, 'consent UI is off despite a saved grant');
  await assertNoAnalytics(cdp, network);

  await cdp.evaluate(`localStorage.removeItem(${JSON.stringify(consentKey)})`);
  fixture.enabled = true;
  await page.navigate(catalogPath, `https://${sentinels.referrer}.invalid/${sentinels.referrer}`);
  await page.wait(`document.querySelector(${JSON.stringify(settingsButton)})`, 'enabled consent UI has hydrated');
  assert.match(await cdp.evaluate('document.referrer'), new RegExp(sentinels.referrer));
  assert.match(await cdp.evaluate('location.href'), new RegExp(sentinels.campaign));
  assert.match(await cdp.evaluate("document.querySelector('#catalog-search').value"), new RegExp(sentinels.search));
  await page.background();
  await assertNoAnalytics(cdp, network);

  await chooseAnalytics(cdp, page, 'last', 'visible analytics opt-in button');
  await page.wait(`localStorage.getItem(${JSON.stringify(consentKey)})?.startsWith('v1:accepted:')`, 'explicit opt-in');
  try {
    await waitFor(() => capturedEvents(network).some(event => event.get('en') === 'page_view'), 'catalog collection attempt after opt-in');
  } catch (error) {
    const runtime = await cdp.evaluate(`({
      tagElement: !!document.querySelector('script[src*="googletagmanager.com"]'),
      tagRuntime: !!window.google_tag_manager,
      disabled: window['ga-disable-G-NTPT0R6Y60'],
      commands: Array.from(window.dataLayer ?? []).map(entry => {
        if (entry?.[0] === 'event') return entry[1] === 'page_view' ? 'event:page_view' : 'event:other';
        return ['consent', 'set', 'js', 'config'].includes(entry?.[0]) ? entry[0] : 'other';
      })
    })`);
    throw new Error(`No catalog collection attempt after opt-in. ${JSON.stringify({
      runtime, attempted: network.attempted, interceptionErrors: network.errors,
    })}`, { cause: error });
  }
  assert.equal(network.external.filter(request => request.url.href === tagSource).length, 1, 'only one tag load after opt-in');
  assertPrivateTransport(network, privacyOptions);
}

async function exerciseProduct(cdp, page, network, targetId) {
  await cdp.evaluate(`document.querySelector('#catalog-search').value = '${sentinels.search}-changed'; document.querySelector('.search').requestSubmit()`);
  await page.wait(`location.search.includes('${sentinels.search}-changed')`, 'catalog search SPA navigation');
  await page.click('app-product-card a');
  await page.wait(`document.querySelector('app-product-detail h1')?.textContent === '${sentinels.clipboard}'`, 'resolved product SPA navigation');
  await waitFor(() => capturedEvents(network).some(event => event.get('en') === 'view_item'), 'product collection attempt');
  const messenger = '.chat-actions a[href^="https://m.me/"]';
  assert.match(await cdp.evaluate(`decodeURIComponent(document.querySelector(${JSON.stringify(messenger)}).href)`), new RegExp(sentinels.clipboard));
  await page.click('.contact-actions button');
  assert.match(await cdp.evaluate('window.copiedForTest'), new RegExp(sentinels.clipboard));
  for (const [selector, eventName] of [
    [messenger, 'outbound_chat'],
    ['.chat-actions a[href="https://www.tiktok.com/@thich_mac_dep_vn"]', 'tiktok_profile_click'],
  ]) {
    await page.click(selector);
    const { targetInfos } = await cdp.send('Target.getTargets');
    for (const popup of targetInfos.filter(target => target.openerId === targetId)) {
      await cdp.send('Target.closeTarget', { targetId: popup.targetId });
    }
    await cdp.send('Target.activateTarget', { targetId });
    await page.wait('!document.hidden', 'product tab is visible after CTA activation');
    await waitFor(() => capturedEvents(network).some(event => event.get('en') === eventName), `${eventName} collection attempt`);
  }
}

function assertEvents(network, realTag) {
  const events = capturedEvents(network);
  assertPrivateTransport(network);
  const names = events.map(event => event.get('en'));
  assert.deepEqual(names.filter(name => !automaticEvents.includes(name)).sort(), [...appEvents].sort());
  if (!realTag) assert.ok(names.includes('session_start'), 'stub exercised its automatic-event path');
  const safeLocations = new Set([`${productionOrigin}/products`, `${productionOrigin}/products/_product`]);
  for (const event of events) {
    assert.ok(event.getAll('dl').length && event.getAll('dl').every(value => safeLocations.has(value)), 'only synthetic page locations');
    assert.ok(event.getAll('dr').every(value => value === `${productionOrigin}/`), 'only synthetic or omitted page referrers');
    assert.ok(event.getAll('dt').every(value => ['catalog', 'product'].includes(value)), 'only synthetic or omitted page titles');
    if (event.get('en') === 'view_item') {
      assert.ok(realTag ? event.get('pr1')?.split('~').includes(`id${productId}`) : event.get('ep.product_id') === productId, 'view uses only the stable item ID');
    }
    if (['inquiry_copy', 'outbound_chat', 'tiktok_profile_click'].includes(event.get('en'))) {
      assert.equal(event.get('ep.product_id'), productId);
    }
    if (event.get('en') === 'outbound_chat') assert.equal(event.get('ep.chat_channel'), 'messenger');
    if (event.get('en') === 'tiktok_profile_click') {
      assert.equal(event.get('dl'), `${productionOrigin}/products/_product`);
      assert.equal(event.has('ep.chat_channel'), false, 'TikTok is not a chat channel');
    }
  }
  assert.deepEqual(events.filter(event => event.get('en') === 'page_view').map(event => event.get('dl')).sort(), [...safeLocations].sort());
}

async function exerciseSuppression(cdp, page, network, quiet) {
  const before = network.external.length;
  // Go through Angular's popstate navigation pipeline, not a new document/tag instance.
  await cdp.evaluate("window.stillSameDocument = true; history.pushState(null, '', '/products/not-in-fixture'); window.dispatchEvent(new PopStateEvent('popstate'))");
  await page.wait("window.stillSameDocument && document.querySelector('app-product-detail .message') && !document.querySelector('app-analytics-consent .settings')", 'excluded missing product in the same document');
  await page.background();
  await cdp.evaluate("window.dispatchEvent(new PageTransitionEvent('pagehide')); window.dispatchEvent(new PageTransitionEvent('pageshow'))");
  await delay(quiet);
  assert.equal(network.external.length, before, 'no request on or after excluded SPA navigation and lifecycle changes');

  await page.click('app-product-detail .message a');
  await page.wait(`window.stillSameDocument && document.querySelector(${JSON.stringify(settingsButton)})`, 'eligible route restored in the same document');
  await waitFor(() => capturedEvents(network).filter(event => event.get('en') === 'page_view').length >= 3, 'new visit after returning from excluded route');
  await delay(quiet);
  const beforeWithdrawal = network.external.length;
  await chooseAnalytics(cdp, page, 'first', 'visible consent withdrawal button');
  await page.wait(`localStorage.getItem(${JSON.stringify(consentKey)})?.startsWith('v1:declined:')`, 'consent withdrawal');
  assert.equal(await cdp.evaluate("document.cookie.split(';').some(cookie => /^\\s*_ga(?:_[^=]*)?=/.test(cookie))"), false, 'withdrawal removes analytics cookies');
  await page.background();
  await cdp.evaluate("sessionStorage.removeItem('test-pagehide')");
  await page.navigate('/products?keyword=withdrawn');
  assert.equal(await cdp.evaluate("sessionStorage.getItem('test-pagehide')"), 'fired', 'the withdrawn page received a trusted pagehide');
  await delay(quiet);
  assert.equal(network.external.length, beforeWithdrawal, 'no request after withdrawal, visibility change, pagehide or reload');
  assertPrivateTransport(network);
}

async function verifyAnalytics(tag, realTag, { expectCollectorFailure = false } = {}) {
  const chrome = await chromePath();
  assert.ok(chrome, 'requires Google Chrome (or CHROME_PATH)');
  assert.equal(typeof WebSocket, 'function', 'requires Node native WebSocket');
  await buildStorefront();
  const fixture = await analyticsFixture();
  const dir = await mkdtemp(join(tmpdir(), 'storefront-analytics-'));
  const state = {};
  try {
    const { cdp, targetId } = await openAnalyticsBrowser(chrome, dir, state);
    const network = await interceptAnalytics(cdp, fixture, tag, realTag && !expectCollectorFailure);
    const page = await pageControls(cdp, targetId);
    await startWithExplicitConsent(cdp, page, fixture, network, { expectCollectorFailure });
    await exerciseProduct(cdp, page, network, targetId);
    if (expectCollectorFailure) {
      await waitFor(() => network.external.some(({ url }) =>
        url.origin === 'https://www.google.com' && url.pathname === '/g/collect'), 'blocked collection fallback');
      await page.background();
      await delay(1000);
      assertPrivateTransport(network, { expectCollectorFailure });
      return;
    }
    // Give the real tag time to accumulate engagement and exercise lifecycle reporting while eligible.
    const quiet = realTag ? 5000 : 750;
    if (realTag) await delay(11000);
    await page.background();
    await delay(quiet);
    assertEvents(network, realTag);
    if (!realTag) assert.match(await cdp.evaluate('document.cookie'), /\b_ga=fixture\b/, 'stub created the cookie that withdrawal must remove');
    await exerciseSuppression(cdp, page, network, quiet);
  } finally {
    state.socket?.close();
    if (state.browser) await stop(state.browser);
    if (state.proxy) {
      const closed = new Promise(resolve => state.proxy.close(resolve));
      for (const socket of state.proxySockets) socket.destroy();
      await closed;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

test('stubbed GA4 browser privacy boundary', { timeout: 180000 }, () => verifyAnalytics(stubTag, false));

if (process.env.STOREFRONT_GA4_REAL_TAG) {
  test('controlled real GA4 tag privacy boundary', { timeout: 180000 }, async () => {
    const tag = await readFile(process.env.STOREFRONT_GA4_REAL_TAG);
    assert.ok(tag.length > 0, 'real tag file is empty');
    await verifyAnalytics(tag, true, { expectCollectorFailure: process.env.STOREFRONT_GA4_COLLECTOR_FAILURE === '1' });
  });
}
