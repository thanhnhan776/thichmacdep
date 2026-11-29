import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivationStart, provideRouter, Router, type ActivatedRouteSnapshot, type Routes } from '@angular/router';
import { vi } from 'vitest';
import { ANALYTICS_CONFIG, type AnalyticsConfig } from './analytics-config';
import type { AnalyticsTransport } from './analytics-transport';
import { App } from './app';
import { ANALYTICS_CONSENT_KEY, STOREFRONT_ANALYTICS_BROWSER, StorefrontAnalytics } from './storefront-analytics';

const PRODUCTION_ORIGIN = 'https://thichmacdep.com.vn';
const CONFIG = 'G-NTPT0R6Y60';
const REVISION = '6908d9be-c759-4d4a-8485-0560dd799251';
const PRODUCT_ID = 'c88cb72d-db51-4ebb-9a9d-bdfaa459c021';
const ACCEPTED = `v1:accepted:${REVISION}`;

@Component({ template: '<p>Route content</p>' })
class TestPage {}

const routes: Routes = [
  { path: 'admin', component: TestPage },
  { path: 'admin/blocked', component: TestPage, canActivate: [() => false] },
  { path: '_internal/sample', component: TestPage },
  { path: 'redirect', redirectTo: 'products', pathMatch: 'full' },
  {
    path: '', children: [
      {
        path: '', pathMatch: 'full', component: TestPage, data: { analyticsRoute: 'home' },
        resolve: { catalog: () => ({ status: 'success' }) },
      },
      {
        path: 'products', component: TestPage, data: { analyticsRoute: 'catalog' },
        resolve: { catalog: (route: ActivatedRouteSnapshot) => ({ status: route.queryParamMap.has('invalid') ? 'invalid' : 'success' }) },
        runGuardsAndResolvers: 'paramsOrQueryParamsChange',
      },
      {
        path: 'products/:slug', component: TestPage, data: { analyticsRoute: 'product' },
        resolve: {
          productDetail: (route: ActivatedRouteSnapshot) => route.paramMap.get('slug') === 'missing'
            ? { status: 'not-found' } : { status: 'success', product: { id: PRODUCT_ID } },
        },
      },
      {
        path: 'categories/:categorySlug', component: TestPage, data: { analyticsRoute: 'category' },
        resolve: { catalog: () => ({ status: 'success', category: { slug: 'linen' } }) },
      },
      { path: 'unmarked', component: TestPage, data: { catalog: { status: 'success' } } },
    ],
  },
  { path: '**', component: TestPage },
];

interface SetupOptions {
  config?: AnalyticsConfig;
  origin?: string;
  persisted?: string;
  blockedStorage?: boolean;
  initialization?: Promise<boolean>;
}

function setup({
  config = CONFIG, origin = PRODUCTION_ORIGIN, persisted, blockedStorage = false, initialization,
}: SetupOptions = {}) {
  let value = persisted ?? null;
  let initialized = false;
  let reloadRequired = false;
  let revisionNumber = 0;
  let visibility: DocumentVisibilityState = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  const storage = {
    getItem: vi.fn(() => {
      if (blockedStorage) throw new DOMException('Unavailable', 'SecurityError');
      return value;
    }),
    setItem: vi.fn((_key: string, next: string) => {
      if (blockedStorage) throw new DOMException('Unavailable', 'SecurityError');
      value = next;
    }),
    removeItem: vi.fn(() => { value = null; }),
  };
  const transport = {
    start: vi.fn<AnalyticsTransport['start']>(async () => {
      const ready = initialization ? await initialization : true;
      initialized ||= ready;
      return ready;
    }),
    send: vi.fn<AnalyticsTransport['send']>(() => true),
    stop: vi.fn<AnalyticsTransport['stop']>(reason => { reloadRequired ||= initialized && reason === 'withdrawal'; }),
    get requiresReload() { return reloadRequired; },
  };
  const reload = vi.fn();
  const createTransport = vi.fn(() => transport);
  TestBed.configureTestingModule({
    imports: [App],
    providers: [
      provideRouter(routes),
      { provide: ANALYTICS_CONFIG, useValue: config },
      {
        provide: STOREFRONT_ANALYTICS_BROWSER,
        useValue: {
          window: {
            addEventListener: window.addEventListener.bind(window),
            location: { origin, reload },
            localStorage: storage,
            crypto: { randomUUID: () => `6908d9be-c759-4d4a-8485-0560dd79925${revisionNumber++}` },
          },
          createTransport,
        },
      },
    ],
  });
  const analytics = TestBed.inject(StorefrontAnalytics);
  const router = TestBed.inject(Router);
  const fixture = TestBed.createComponent(App);
  return {
    analytics, router, fixture, storage, transport, reload, createTransport,
    async connect(url = '/') {
      await router.navigateByUrl(url);
      fixture.detectChanges();
      await fixture.whenStable();
    },
    async navigate(url: string) {
      const result = await router.navigateByUrl(url);
      await fixture.whenStable();
      return result;
    },
    setStored(next: string | null) { value = next; },
    setVisibility(next: DocumentVisibilityState) {
      visibility = next;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    pageViews() { return transport.send.mock.calls.flat().filter(event => event.name === 'page_view'); },
  };
}

describe('storefront analytics controller', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { origin: `${PRODUCTION_ORIGIN}:8443` }, { origin: 'https://www.thichmacdep.com.vn' }, { config: null },
  ])('never uses saved consent outside an enabled production deployment (%j)', async options => {
    const test = setup({ ...options, persisted: ACCEPTED });
    await test.connect();
    expect(test.analytics.available()).toBe(false);
    expect(test.createTransport).not.toHaveBeenCalled();
    expect(test.storage.getItem).not.toHaveBeenCalled();
  });

  it('starts no collection until the browser renders and the saved choice is read', async () => {
    const test = setup({ persisted: ACCEPTED });
    expect(test.analytics.available()).toBe(false);
    expect(test.storage.getItem).not.toHaveBeenCalled();
    await test.connect();
    expect(test.transport.start).toHaveBeenCalledWith({ measurementId: CONFIG }, true, 'home');
    expect(test.pageViews()).toHaveLength(1);
  });

  it('counts only the current eligible visit when opting in and ignores query and fragment changes', async () => {
    const test = setup();
    await test.connect();
    await test.navigate('/products?search=private-search');
    expect(test.transport.start).not.toHaveBeenCalled();
    test.analytics.choose('accepted');
    await test.fixture.whenStable();
    expect(test.storage.setItem).toHaveBeenCalledWith(ANALYTICS_CONSENT_KEY, expect.stringMatching(/^v1:accepted:/));
    expect(test.pageViews()).toHaveLength(1);
    await test.navigate('/products?search=another-search#top');
    await test.navigate('/products?invalid=1');
    expect(test.analytics.available()).toBe(false);
    await test.navigate('/products');
    expect(test.pageViews()).toHaveLength(1);
    await test.navigate('/');
    await test.navigate('/redirect');
    expect(test.pageViews()).toHaveLength(3);
    await test.navigate('/categories/linen');
    expect(test.pageViews()).toHaveLength(4);
  });

  it.each(['/admin', '/_internal/sample', '/unmarked', '/missing', '/products/missing'])(
    'does not initialize on an excluded initial URL: %s', async url => {
      const test = setup({ persisted: ACCEPTED });
      await test.connect(url);
      expect(test.analytics.available()).toBe(false);
      expect(test.transport.start).not.toHaveBeenCalled();
    },
  );

  it('disables before excluded activation and resumes cancelled navigation without another view', async () => {
    const test = setup({ persisted: ACCEPTED });
    await test.connect('/products/example');
    const visit = test.analytics.captureProductVisit(PRODUCT_ID);
    expect(visit).not.toBeNull();
    const cancelled = await test.navigate('/admin/blocked');
    expect(cancelled).toBe(false);
    expect(test.analytics.captureProductVisit(PRODUCT_ID)).toBe(visit);
    expect(test.pageViews()).toHaveLength(1);
    const calls = test.transport.start.mock.calls.length;
    test.transport.stop.mockClear();
    let stoppedAtActivation = false;
    const observeActivation = test.router.events.subscribe(event => {
      if (event instanceof ActivationStart && event.snapshot.routeConfig?.path === 'admin') {
        stoppedAtActivation = test.transport.stop.mock.lastCall?.[0] === 'route-exclusion';
      }
    });
    await test.navigate('/admin');
    observeActivation.unsubscribe();
    expect(stoppedAtActivation).toBe(true);
    expect(test.transport.start).toHaveBeenCalledTimes(calls);
    expect(test.analytics.trackInquiryCopy(visit)).toBe(false);
    await test.navigate('/products/example');
    expect(test.analytics.captureProductVisit(PRODUCT_ID)).not.toBe(visit);
    expect(test.pageViews()).toHaveLength(2);
  });

  it('drops stale readiness when the visitor has already entered an excluded route', async () => {
    let ready = (_loaded: boolean): void => {};
    const initialization = new Promise<boolean>(resolve => { ready = resolve; });
    const test = setup({ persisted: ACCEPTED, initialization });
    await test.connect();
    await test.navigate('/admin');
    ready(true);
    await initialization;
    await Promise.resolve();
    expect(test.pageViews()).toHaveLength(0);
  });

  it.each(['accepted', 'v0:accepted:' + REVISION, 'v1:accepted:not-a-revision', ACCEPTED + '\n'])(
    'treats invalid saved consent as no choice: %j', async persisted => {
      const test = setup({ persisted });
      await test.connect();
      expect(test.analytics.choice()).toBeNull();
      expect(test.transport.start).not.toHaveBeenCalled();
    },
  );

  it('fails closed when consent cannot be read or persisted', async () => {
    const test = setup({ persisted: ACCEPTED, blockedStorage: true });
    await test.connect();
    test.analytics.choose('accepted');
    expect(test.analytics.choice()).toBeNull();
    expect(test.transport.start).not.toHaveBeenCalled();
  });

  it('holds a persisted decline and requests a clean document on local re-opt-in', async () => {
    const test = setup({ persisted: ACCEPTED });
    await test.connect();
    test.analytics.choose('declined');
    expect(test.storage.setItem).toHaveBeenLastCalledWith(ANALYTICS_CONSENT_KEY, expect.stringMatching(/^v1:declined:/));
    expect(test.transport.stop).toHaveBeenLastCalledWith('withdrawal');
    await test.navigate('/products');
    expect(test.analytics.choice()).toBe('declined');
    expect(test.pageViews()).toHaveLength(1);
    test.analytics.choose('accepted');
    expect(test.reload).toHaveBeenCalledOnce();
    expect(test.pageViews()).toHaveLength(1);
  });

  it('honors cross-tab withdrawal and invalidates handles before restoring from a suspended tab', async () => {
    const test = setup({ persisted: ACCEPTED });
    await test.connect('/products/example');
    const visit = test.analytics.captureProductVisit(PRODUCT_ID);
    const declined = `v1:declined:${REVISION.replace(/1$/, '2')}`;
    test.setStored(declined);
    window.dispatchEvent(new StorageEvent('storage', { key: ANALYTICS_CONSENT_KEY, oldValue: ACCEPTED, newValue: declined }));
    expect(test.analytics.choice()).toBe('declined');
    expect(test.analytics.trackInquiryCopy(visit)).toBe(false);
    test.setVisibility('hidden');
    window.dispatchEvent(new Event('pagehide'));
    test.setStored(`v1:accepted:${REVISION.replace(/1$/, '3')}`);
    test.setVisibility('visible');
    window.dispatchEvent(new Event('pageshow'));
    expect(test.analytics.choice()).toBe('accepted');
    expect(test.analytics.requiresReload()).toBe(true);
    expect(test.analytics.trackInquiryCopy(visit)).toBe(false);
    expect(test.reload).not.toHaveBeenCalled();
  });

  it('rechecks storage on resume even without a storage event', async () => {
    const test = setup({ persisted: ACCEPTED });
    await test.connect('/products/example');
    const visit = test.analytics.captureProductVisit(PRODUCT_ID);
    test.setVisibility('hidden');
    test.setStored(null);
    test.setVisibility('visible');
    expect(test.analytics.choice()).toBeNull();
    expect(test.transport.stop).toHaveBeenLastCalledWith('withdrawal');
    expect(test.analytics.trackInquiryCopy(visit)).toBe(false);
  });

  it('exposes consent- and visit-scoped product actions without raw data', async () => {
    const test = setup();
    await test.connect('/products/example');
    const preConsentVisit = test.analytics.captureProductVisit(PRODUCT_ID);
    test.analytics.choose('accepted');
    await test.fixture.whenStable();
    const visit = test.analytics.captureProductVisit(PRODUCT_ID);
    expect(visit).not.toBeNull();
    expect(test.analytics.captureProductVisit('different')).toBeNull();
    expect(test.analytics.trackInquiryCopy(preConsentVisit)).toBe(false);
    expect(test.analytics.trackTikTokProfileClick(preConsentVisit)).toBe(false);
    expect(test.analytics.trackProductView(visit)).toBe(true);
    expect(test.analytics.trackProductView(visit)).toBe(false);
    expect(test.analytics.trackInquiryCopy(visit)).toBe(true);
    expect(test.analytics.trackOutboundChat(visit, 'messenger')).toBe(true);
    expect(test.analytics.trackTikTokProfileClick(visit)).toBe(true);
    expect(test.transport.send.mock.calls.flat()).toEqual([
      { name: 'page_view' },
      { name: 'view_item', productId: PRODUCT_ID },
      { name: 'inquiry_copy', productId: PRODUCT_ID },
      { name: 'outbound_chat', productId: PRODUCT_ID, chatChannel: 'messenger' },
      { name: 'tiktok_profile_click', productId: PRODUCT_ID },
    ]);
  });

  it('rejects TikTok clicks with stale visits or after consent withdrawal', async () => {
    const test = setup({ persisted: ACCEPTED });
    await test.connect('/products/example');
    const staleVisit = test.analytics.captureProductVisit(PRODUCT_ID);
    await test.navigate('/products/another');
    const activeVisit = test.analytics.captureProductVisit(PRODUCT_ID);
    expect(staleVisit).not.toBeNull();
    expect(activeVisit).not.toBeNull();
    expect(test.analytics.trackTikTokProfileClick(staleVisit)).toBe(false);

    test.setStored(null);
    expect(test.analytics.trackTikTokProfileClick(activeVisit)).toBe(false);
    expect(test.transport.send.mock.calls.flat().map(event => event.name)).not.toContain('tiktok_profile_click');
  });
});
