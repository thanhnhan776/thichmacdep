const SITE_ORIGIN = 'https://thichmacdep.com.vn';
const MEASUREMENT_ID = 'G-NTPT0R6Y60';
const DISABLE_FLAG = `ga-disable-${MEASUREMENT_ID}` as const;
const LOAD_TIMEOUT_MS = 8000;

const ROUTE_LOCATIONS = {
  home: '/',
  catalog: '/products',
  category: '/categories/_category',
  product: '/products/_product',
} as const;

export type AnalyticsRoute = keyof typeof ROUTE_LOCATIONS;
export type AnalyticsChatChannel = 'messenger' | 'instagram';
export type AnalyticsEvent =
  | { name: 'page_view' }
  | { name: 'view_item' | 'inquiry_copy' | 'tiktok_profile_click'; productId: string }
  | { name: 'outbound_chat'; productId: string; chatChannel: AnalyticsChatChannel };

export interface AnalyticsTransport {
  /** Initialize or update the eligible route; false means no event can be sent for this call. */
  start(config: { measurementId: string } | null, consent: boolean, route: AnalyticsRoute | null): Promise<boolean>;
  /** Send only for the active route. Events before readiness are dropped, not replayed. */
  send(event: AnalyticsEvent): boolean;
  stop(reason: 'route-exclusion' | 'withdrawal'): void;
  /** After withdrawal, a previously initialized tag must not be reused on re-opt-in. */
  readonly requiresReload: boolean;
}

type TagWindow = Window & { dataLayer?: unknown[]; [DISABLE_FLAG]?: boolean };
type TagFields = Readonly<Record<string, unknown>>;
type PendingLoad = { promise: Promise<boolean>; cancel: () => void };

const CONSENT = {
  analytics_storage: 'granted',
  ad_storage: 'denied',
  ad_user_data: 'denied',
  ad_personalization: 'denied',
} as const;

// Use non-empty synthetic overrides instead of relying on ignore_referrer alone.
// https://developers.google.com/analytics/devguides/collection/ga4/reference/config
function pageFields(route: AnalyticsRoute) {
  return {
    page_location: `${SITE_ORIGIN}${ROUTE_LOCATIONS[route]}`,
    page_title: route,
    page_referrer: `${SITE_ORIGIN}/`,
    ignore_referrer: true,
  };
}

function tagSettings(route: AnalyticsRoute) {
  return {
    ...pageFields(route),
    send_page_view: false,
    allow_google_signals: false,
    allow_ad_personalization_signals: false,
    ads_data_redaction: true,
    url_passthrough: false,
    linker: { domains: [], accept_incoming: false, decorate_forms: false },
    cookie_domain: 'none',
    cookie_path: '/',
    cookie_flags: 'SameSite=Lax;Secure',
  };
}

function isAnalyticsRoute(route: unknown): route is AnalyticsRoute {
  return typeof route === 'string' && Object.hasOwn(ROUTE_LOCATIONS, route);
}

function hasOnlyKeys(value: object, keys: readonly string[]): boolean {
  return Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function isProductId(value: unknown): value is string {
  // Catalog product IDs are generated with crypto.randomUUID(); a slug or SKU is not an ID.
  return typeof value === 'string' && value.length === 36
    && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function eventFields(event: unknown, route: AnalyticsRoute): { name: AnalyticsEvent['name']; fields: TagFields } | null {
  if (!event || typeof event !== 'object' || !Object.hasOwn(event, 'name')) return null;
  const { name, productId, chatChannel } = event as Record<string, unknown>;
  const page = pageFields(route);
  if (name === 'page_view' && hasOnlyKeys(event, ['name'])) return { name, fields: page };
  if (route !== 'product' || !isProductId(productId)) return null;

  if (name === 'view_item' && hasOnlyKeys(event, ['name', 'productId'])) {
    return { name, fields: { ...page, items: [{ item_id: productId }] } };
  }
  if ((name === 'inquiry_copy' || name === 'tiktok_profile_click') && hasOnlyKeys(event, ['name', 'productId'])) {
    return { name, fields: { ...page, product_id: productId } };
  }
  if (name === 'outbound_chat' && hasOnlyKeys(event, ['name', 'productId', 'chatChannel'])
    && (chatChannel === 'messenger' || chatChannel === 'instagram')) {
    return { name, fields: { ...page, product_id: productId, chat_channel: chatChannel } };
  }
  return null;
}

function installReferrerPolicy(document: Document): void {
  // A script's own referrerPolicy does not apply to requests that the loaded tag makes.
  const policy = document.createElement('meta');
  policy.name = 'referrer';
  policy.content = 'no-referrer';
  document.head.append(policy);
}

function clearAnalyticsCookies(document: Document): void {
  for (const name of ['_ga', `_ga_${MEASUREMENT_ID.slice(2)}`]) {
    document.cookie = `${name}=; Max-Age=0; Path=/; Secure; SameSite=Lax`;
    document.cookie = `${name}=; Max-Age=0; Path=/; Domain=${new URL(SITE_ORIGIN).hostname}; Secure; SameSite=Lax`;
  }
}

/** Browser-only. The deployment switch stays off until real-tag network inspection verifies the boundary. */
export function createAnalyticsTransport(browser: Window): AnalyticsTransport {
  const win: TagWindow = browser;
  let route: AnalyticsRoute | null = null;
  let layer: unknown[] | null = null;
  let pending: PendingLoad | null = null;
  let initialized = false;
  let failed = false;
  let requiresReload = false;
  let policyInstalled = false;

  // Google expects the arguments object, not an array, for a gtag command.
  function command(..._args: unknown[]): void {
    layer?.push(arguments);
  }

  function stop(reason: 'route-exclusion' | 'withdrawal'): void {
    route = null;
    try {
      // Disable before any DOM cleanup. Denied consent alone can trigger cookieless pings.
      if (layer) win[DISABLE_FLAG] = true;
      pending?.cancel();
      if (reason === 'withdrawal' && win.location.origin === SITE_ORIGIN) {
        requiresReload ||= initialized;
        clearAnalyticsCookies(win.document);
      }
    } catch {
      // Sandboxed or storage-restricted contexts must not break navigation.
      failed = true;
    }
  }

  function configure(activeRoute: AnalyticsRoute): void {
    const settings = tagSettings(activeRoute);
    command('set', settings);
    win[DISABLE_FLAG] = false;
    command('config', MEASUREMENT_ID, initialized ? { ...settings, update: true } : settings);
    initialized = true;
  }

  function loadTag(initialRoute: AnalyticsRoute): PendingLoad {
    const script = win.document.createElement('script');
    const queue: unknown[] = [];
    layer = queue;
    let resolveLoad: (ready: boolean) => void = () => {};
    const promise = new Promise<boolean>(resolve => { resolveLoad = resolve; });
    let timer: number | undefined;
    let settled = false;

    function finish(loaded: boolean, blocked = false): void {
      if (settled) return;
      settled = true;
      pending = null;
      win.clearTimeout(timer);
      script.onload = script.onerror = null;
      try {
        if (loaded && route) {
          configure(route);
          resolveLoad(true);
          return;
        }
      } catch {
        blocked = true;
      }
      failed ||= blocked;
      win[DISABLE_FLAG] = true;
      queue.length = 0;
      if (win.dataLayer === queue) delete win.dataLayer;
      layer = null;
      script.remove();
      resolveLoad(false);
    }

    pending = { promise, cancel: () => finish(false) };
    const load = pending;
    try {
      win[DISABLE_FLAG] = true;
      win.dataLayer = queue;
      command('consent', 'default', CONSENT);
      command('set', tagSettings(initialRoute));
      command('js', new Date());
      script.async = true;
      script.referrerPolicy = 'no-referrer';
      script.src = `https://www.googletagmanager.com/gtag/js?id=${MEASUREMENT_ID}`;
      script.onload = () => finish(true);
      script.onerror = () => finish(false, true);
      timer = win.setTimeout(() => finish(false, true), LOAD_TIMEOUT_MS);
      win.document.head.append(script);
    } catch {
      finish(false, true);
    }
    return load;
  }

  function start(config: { measurementId: string } | null, consent: boolean, nextRoute: AnalyticsRoute | null): Promise<boolean> {
    if (config?.measurementId !== MEASUREMENT_ID || consent !== true
      || win.location.origin !== SITE_ORIGIN || !isAnalyticsRoute(nextRoute) || failed || requiresReload) {
      stop('route-exclusion');
      return Promise.resolve(false);
    }
    const previousRoute = route;
    route = nextRoute;
    try {
      if (initialized) {
        if (previousRoute !== nextRoute) configure(nextRoute);
        return Promise.resolve(true);
      }
      if (!pending && (win.dataLayer !== undefined || win.document.querySelector('script[src*="googletagmanager.com"]'))) {
        stop('route-exclusion');
        return Promise.resolve(false);
      }
      if (!policyInstalled) {
        installReferrerPolicy(win.document);
        policyInstalled = true;
      }
      return (pending ?? loadTag(nextRoute)).promise.then(ready => ready && route === nextRoute);
    } catch {
      failed = true;
      stop('route-exclusion');
      return Promise.resolve(false);
    }
  }

  function send(event: AnalyticsEvent): boolean {
    if (!route || !initialized || !layer || win[DISABLE_FLAG] !== false) return false;
    try {
      const payload = eventFields(event, route);
      if (!payload) return false;
      command('event', payload.name, { ...payload.fields, send_to: MEASUREMENT_ID });
      return true;
    } catch {
      failed = true;
      stop('route-exclusion');
      return false;
    }
  }

  return { start, send, stop, get requiresReload() { return requiresReload; } };
}
