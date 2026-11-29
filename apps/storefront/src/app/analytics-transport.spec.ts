import { createAnalyticsTransport } from './analytics-transport';
import type { AnalyticsEvent, AnalyticsRoute } from './analytics-transport';

const ORIGIN = 'https://thichmacdep.com.vn';
const CONFIG = { measurementId: 'G-NTPT0R6Y60' };
const FLAG = 'ga-disable-G-NTPT0R6Y60';
const PRODUCT_ID = '3b241101-e2bb-4255-8caf-4136c566a962';

function setup(origin = ORIGIN) {
  // A detached document records requests without executing or fetching any script.
  const doc = document.implementation.createHTMLDocument('private title');
  Object.defineProperty(doc, 'referrer', { value: 'https://private.example/referrer?secret=1' });
  const cookies: string[] = [];
  Object.defineProperty(doc, 'cookie', { set: (value: string) => cookies.push(value) });
  const browser: {
    document: Document;
    location: { origin: string; href: string };
    setTimeout: typeof window.setTimeout;
    clearTimeout: typeof window.clearTimeout;
    dataLayer?: ArrayLike<unknown>[];
    [FLAG]?: boolean;
  } = {
    document: doc,
    location: { origin, href: `${origin}/private?utm_source=secret&_gl=private#fragment` },
    setTimeout: (handler, time) => window.setTimeout(handler, time),
    clearTimeout: timer => window.clearTimeout(timer),
  };
  const transport = createAnalyticsTransport(browser as unknown as Window);
  const script = () => doc.querySelector('script');
  const commands = () => (browser.dataLayer ?? []).map(command => Array.from(command));
  async function initialize(route: AnalyticsRoute = 'product') {
    const ready = transport.start(CONFIG, true, route);
    script()?.dispatchEvent(new Event('load'));
    return ready;
  }
  return { browser, doc, cookies, transport, script, commands, initialize };
}

describe('storefront analytics transport', () => {
  it('stays dormant for missing consent, config, or eligible route and never replays an event', async () => {
    const { transport, browser, cookies, doc, initialize, commands } = setup();
    expect(await transport.start(null, true, 'product')).toBe(false);
    expect(await transport.start({ measurementId: 'G-FAKE000000' }, true, 'product')).toBe(false);
    expect(await transport.start(CONFIG, false, 'product')).toBe(false);
    expect(await transport.start(CONFIG, true, null)).toBe(false);
    expect(await transport.start(CONFIG, true, 'constructor' as AnalyticsRoute)).toBe(false);
    expect(transport.send({ name: 'page_view' })).toBe(false);

    expect(browser.dataLayer).toBeUndefined();
    expect(browser[FLAG]).toBeUndefined();
    expect(doc.querySelector('script, link, meta[name="referrer"]')).toBeNull();
    expect(cookies).toEqual([]);
    expect(await initialize()).toBe(true);
    expect(commands().filter(([type]) => type === 'event')).toEqual([]);
  });

  it('never starts on preview origins or commandeers another data layer', async () => {
    const preview = setup('https://preview.example');
    expect(await preview.transport.start(CONFIG, true, 'home')).toBe(false);
    expect(preview.script()).toBeNull();

    const production = setup();
    const unrelatedLayer: unknown[][] = [['unrelated']];
    production.browser.dataLayer = unrelatedLayer;
    expect(await production.transport.start(CONFIG, true, 'home')).toBe(false);
    expect(production.browser.dataLayer).toBe(unrelatedLayer);
    expect(production.script()).toBeNull();
  });

  it('sets consent, safe defaults, and a document referrer policy before configuration can enable collection', async () => {
    const { transport, browser, doc, script, commands } = setup();
    const ready = transport.start(CONFIG, true, 'category');
    const settings = {
      page_location: `${ORIGIN}/categories/_category`,
      page_referrer: `${ORIGIN}/`,
      page_title: 'category',
      ignore_referrer: true,
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      ads_data_redaction: true,
      url_passthrough: false,
      linker: { domains: [], accept_incoming: false, decorate_forms: false },
    };

    expect(browser[FLAG]).toBe(true);
    expect(script()?.src).toBe(`https://www.googletagmanager.com/gtag/js?id=${CONFIG.measurementId}`);
    expect(script()?.referrerPolicy).toBe('no-referrer');
    expect(doc.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe('no-referrer');
    expect(commands()).toEqual([
      ['consent', 'default', { analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }],
      ['set', expect.objectContaining(settings)],
      ['js', expect.any(Date)],
    ]);
    expect(transport.send({ name: 'page_view' })).toBe(false);

    script()?.dispatchEvent(new Event('load'));
    expect(await ready).toBe(true);
    expect(browser[FLAG]).toBe(false);
    expect(commands().slice(3)).toEqual([
      ['set', expect.objectContaining(settings)],
      ['config', CONFIG.measurementId, expect.objectContaining(settings)],
    ]);
    expect(JSON.stringify(commands())).not.toMatch(/utm_source|private|fragment|_gl=/);
  });

  it('emits the permitted events with only their own allowlisted fields', async () => {
    const { transport, initialize, commands } = setup();
    await initialize();
    expect(transport.send({ name: 'page_view' })).toBe(true);
    expect(transport.send({ name: 'view_item', productId: PRODUCT_ID })).toBe(true);
    expect(transport.send({ name: 'inquiry_copy', productId: PRODUCT_ID })).toBe(true);
    expect(transport.send({ name: 'outbound_chat', productId: PRODUCT_ID, chatChannel: 'messenger' })).toBe(true);
    expect(transport.send({ name: 'tiktok_profile_click', productId: PRODUCT_ID })).toBe(true);

    const page = { page_location: `${ORIGIN}/products/_product`, page_referrer: `${ORIGIN}/`, ignore_referrer: true, page_title: 'product', send_to: CONFIG.measurementId };
    expect(commands().filter(([type]) => type === 'event')).toEqual([
      ['event', 'page_view', page],
      ['event', 'view_item', { ...page, items: [{ item_id: PRODUCT_ID }] }],
      ['event', 'inquiry_copy', { ...page, product_id: PRODUCT_ID }],
      ['event', 'outbound_chat', { ...page, product_id: PRODUCT_ID, chat_channel: 'messenger' }],
      ['event', 'tiktok_profile_click', { ...page, product_id: PRODUCT_ID }],
    ]);
    expect(JSON.stringify(commands())).not.toMatch(/utm_source|private|fragment|_gl=/);
  });

  it('rejects unknown events, payload keys, invalid product IDs, and unrecognized channels', async () => {
    const { transport, initialize, commands } = setup();
    await initialize();
    const invalid: unknown[] = [
      null, { name: 'purchase' }, { name: 'page_view', page_location: 'https://private.example/?q=sentinel' },
      { name: 'view_item', productId: `${PRODUCT_ID}\n` },
      { name: 'view_item', productId: 'free-text-slug' }, { name: 'inquiry_copy', productId: 'a@example.test' },
      { name: 'inquiry_copy', productId: PRODUCT_ID, text: 'clipboard sentinel' },
      { name: 'outbound_chat', productId: PRODUCT_ID, chatChannel: 'tiktok' },
      { name: 'outbound_chat', productId: PRODUCT_ID, chatChannel: 'instagram', url: 'https://ig.me/?text=private' },
      { name: 'tiktok_profile_click', productId: 'product-slug' },
      { name: 'tiktok_profile_click', productId: PRODUCT_ID, chatChannel: 'tiktok' },
      { name: 'tiktok_profile_click', productId: PRODUCT_ID, url: 'https://www.tiktok.com/@thich_mac_dep_vn' },
    ];
    for (const event of invalid) expect(transport.send(event as AnalyticsEvent)).toBe(false);
    await transport.start(CONFIG, true, 'catalog');
    expect(transport.send({ name: 'view_item', productId: PRODUCT_ID })).toBe(false);
    expect(transport.send({ name: 'tiktok_profile_click', productId: PRODUCT_ID })).toBe(false);
    expect(commands().some(([type]) => type === 'event')).toBe(false);
  });

  it('cancels a pending load and ignores a stale load callback after route exclusion', async () => {
    const { transport, browser, script, commands, cookies, initialize } = setup();
    const ready = transport.start(CONFIG, true, 'product');
    const pendingScript = script();
    const stale = pendingScript?.onload;
    transport.stop('route-exclusion');
    if (pendingScript) stale?.call(pendingScript, new Event('load'));

    expect(await ready).toBe(false);
    expect(script()).toBeNull();
    expect(browser[FLAG]).toBe(true);
    expect(browser.dataLayer).toBeUndefined();
    expect(cookies).toEqual([]);
    expect(await initialize('home')).toBe(true);
    expect(commands().some(([type]) => type === 'event')).toBe(false);
  });

  it('uses the latest eligible context while waiting for the tag', async () => {
    const { transport, script, commands } = setup();
    const oldRoute = transport.start(CONFIG, true, 'home');
    const newRoute = transport.start(CONFIG, true, 'product');
    script()?.dispatchEvent(new Event('load'));

    expect(await oldRoute).toBe(false);
    expect(await newRoute).toBe(true);
    expect(commands().filter(([type]) => type === 'config')).toEqual([
      ['config', CONFIG.measurementId, expect.objectContaining({ page_location: `${ORIGIN}/products/_product` })],
    ]);
  });

  it('disables a loaded tag on exclusions and safely updates defaults when eligibility returns', async () => {
    const { transport, browser, script, commands, cookies, initialize } = setup();
    await initialize();
    const tag = script();
    transport.stop('route-exclusion');
    expect(browser[FLAG]).toBe(true);
    expect(transport.send({ name: 'page_view' })).toBe(false);
    expect(cookies).toEqual([]);

    expect(await transport.start(CONFIG, true, 'home')).toBe(true);
    expect(script()).toBe(tag);
    expect(commands().at(-1)).toEqual([
      'config', CONFIG.measurementId, expect.objectContaining({ update: true, page_location: `${ORIGIN}/`, page_title: 'home', send_page_view: false }),
    ]);
  });

  it('blocks reuse after withdrawal and expires only the scoped Analytics cookies', async () => {
    const { transport, browser, cookies, initialize } = setup();
    await initialize();
    transport.stop('withdrawal');

    expect(browser[FLAG]).toBe(true);
    expect(transport.send({ name: 'page_view' })).toBe(false);
    expect(transport.requiresReload).toBe(true);
    expect(await transport.start(CONFIG, true, 'home')).toBe(false);
    expect(cookies).toHaveLength(4);
    expect(cookies.every(value => /^_ga(?:_NTPT0R6Y60)?=; Max-Age=0; Path=\/;/.test(value))).toBe(true);
  });

  it('fails closed on a blocked tag without throwing or retaining a queue', async () => {
    const { transport, browser, script } = setup();
    const ready = transport.start(CONFIG, true, 'home');
    script()?.dispatchEvent(new Event('error'));

    expect(await ready).toBe(false);
    expect(await transport.start(CONFIG, true, 'home')).toBe(false);
    expect(transport.send({ name: 'page_view' })).toBe(false);
    expect(script()).toBeNull();
    expect(browser.dataLayer).toBeUndefined();
  });
});
