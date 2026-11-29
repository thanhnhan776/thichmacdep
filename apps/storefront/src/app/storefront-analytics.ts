import { DOCUMENT } from '@angular/common';
import { afterNextRender, DestroyRef, inject, Injectable, InjectionToken, signal } from '@angular/core';
import {
  type ActivatedRouteSnapshot, NavigationCancel, NavigationCancellationCode, NavigationEnd,
  NavigationError, NavigationSkipped, NavigationStart, Router,
} from '@angular/router';
import { ANALYTICS_CONFIG, resolveAnalyticsConfig } from './analytics-config';
import {
  type AnalyticsChatChannel, type AnalyticsEvent, type AnalyticsRoute, type AnalyticsTransport,
  createAnalyticsTransport,
} from './analytics-transport';
import type { CatalogPageData } from './catalog-page';
import type { ProductDetailPageData } from './product-detail';
import type { ShellData } from './storefront-shell';

export const ANALYTICS_CONSENT_KEY = 'storefront-analytics-consent';
export type AnalyticsChoice = 'accepted' | 'declined';
type Consent = { choice: AnalyticsChoice; revision: string };
const CONSENT_PREFIX = 'v1';

type Browser = Pick<Window, 'addEventListener' | 'crypto' | 'localStorage'>
  & { location: Pick<Location, 'origin' | 'reload'> };
interface AnalyticsBrowser {
  window: Browser;
  createTransport: () => AnalyticsTransport;
}

export const STOREFRONT_ANALYTICS_BROWSER = new InjectionToken<AnalyticsBrowser | null>('Analytics browser', {
  providedIn: 'root',
  factory: () => {
    const window = inject(DOCUMENT).defaultView;
    return window ? { window, createTransport: () => createAnalyticsTransport(window) } : null;
  },
});

type Page = { route: AnalyticsRoute; key: string; productId?: string };
type Visit = { page: Page; pageSent: boolean; productViewSent: boolean };
declare const visitBrand: unique symbol;
/** Opaque handle for a resolved product and a single consent revision. */
export type AnalyticsProductVisit = { readonly [visitBrand]: true };

function readConsent(raw: string | null): Consent | null {
  const match = /^v1:(accepted|declined):([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.exec(raw ?? '');
  const choice = match?.[1], revision = match?.[2];
  return (choice === 'accepted' || choice === 'declined') && revision && match?.[0] === raw ? { choice, revision } : null;
}

function matchedPage(root: ActivatedRouteSnapshot): { key: string; page: Page | null } | null {
  let route = root;
  let shellFailed = false;
  while (route.firstChild) {
    route = route.firstChild;
    const shell = route.data['shellData'] as ShellData | undefined;
    shellFailed ||= shell?.error === true;
  }
  const kind: unknown = route.routeConfig?.data?.['analyticsRoute'];
  if (kind === 'product') {
    const data = route.data['productDetail'] as ProductDetailPageData | undefined;
    const slug = route.paramMap.get('slug');
    if (!slug) return null;
    const key = `product:${slug}`;
    const page: Page | null = !shellFailed && data?.status === 'success' ? { route: kind, key, productId: data.product.id } : null;
    return { key, page };
  }
  if (kind !== 'home' && kind !== 'catalog' && kind !== 'category') return null;
  const slug = route.paramMap.get('categorySlug');
  if (kind === 'category' && !slug) return null;
  const key = kind === 'category' ? `category:${slug}` : kind;
  const data = route.data['catalog'] as CatalogPageData | undefined;
  const page: Page | null = !shellFailed && data?.status === 'success' && (kind !== 'category' || data.category) ? { route: kind, key } : null;
  return { key, page };
}

@Injectable({ providedIn: 'root' })
export class StorefrontAnalytics {
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  private readonly destroy = inject(DestroyRef);
  private readonly config = inject(ANALYTICS_CONFIG);
  private readonly browser = inject(STOREFRONT_ANALYTICS_BROWSER);
  private readonly availableState = signal(false);
  private readonly choiceState = signal<AnalyticsChoice | null>(null);
  private readonly reloadState = signal(false);
  private readonly productVisitState = signal<AnalyticsProductVisit | null>(null);
  private transport: AnalyticsTransport | null = null;
  private consent: Consent | null = null;
  private ignoredGrant: string | null = null;
  private visit: Visit | null = null;
  private handle: AnalyticsProductVisit | null = null;
  private routeCommitted = false;
  private navigating = false;
  private pageHidden = false;
  private attempt = 0;
  private running = false;

  readonly available = this.availableState.asReadonly();
  readonly choice = this.choiceState.asReadonly();
  readonly requiresReload = this.reloadState.asReadonly();
  readonly productVisit = this.productVisitState.asReadonly();

  constructor() {
    afterNextRender(() => this.connect());
  }

  private connect(): void {
    const browser = this.browser;
    if (!browser || !resolveAnalyticsConfig(browser.window.location.origin, browser.window.location.origin, true, this.config)) return;
    this.transport = browser.createTransport();
    const listeners = new AbortController();
    const options = { signal: listeners.signal };
    browser.window.addEventListener('storage', this.onStorage, options);
    browser.window.addEventListener('pagehide', () => {
      this.pageHidden = true;
      this.pause();
    }, options);
    browser.window.addEventListener('pageshow', () => {
      this.pageHidden = false;
      this.refresh();
    }, options);
    browser.window.addEventListener('focus', () => this.refresh(), options);
    this.document.addEventListener('visibilitychange', () => this.refresh(), options);
    const subscription = this.router.events.subscribe(event => {
      if (event instanceof NavigationStart) {
        this.navigating = true;
        this.pause();
      } else if (event instanceof NavigationEnd) {
        this.navigating = false;
        this.commitRoute();
      } else if (event instanceof NavigationCancel
        && (event.code === NavigationCancellationCode.Redirect
          || event.code === NavigationCancellationCode.SupersededByNewNavigation)) {
        // Stay paused through the replacement navigation.
      } else if (event instanceof NavigationCancel || event instanceof NavigationError || event instanceof NavigationSkipped) {
        this.navigating = false;
        if (!this.routeCommitted && this.router.lastSuccessfulNavigation()) this.commitRoute();
        else this.refresh();
      }
    });
    this.destroy.onDestroy(() => {
      listeners.abort();
      subscription.unsubscribe();
      this.pause();
    });
    const last = this.router.lastSuccessfulNavigation();
    const current = this.router.currentNavigation();
    this.navigating = !!current && current.id !== last?.id;
    // If activation is already underway, the snapshot can describe the uncommitted destination.
    if (last && !this.navigating) this.commitRoute();
    else this.refresh();
  }

  private commitRoute(): void {
    this.routeCommitted = true;
    const match = matchedPage(this.router.routerState.snapshot.root);
    const page = match?.page ?? null;
    if (!page) this.handle = null;
    if (match?.key !== this.visit?.page.key || (page && page.productId !== this.visit?.page.productId)) {
      this.handle = null;
      this.visit = page && { page, pageSent: false, productViewSent: false };
    }
    this.availableState.set(!!page);
    this.refresh();
  }

  private readonly onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== ANALYTICS_CONSENT_KEY) return;
    // Honor a withdrawal even if a newer grant was written before this event was delivered.
    const prior = readConsent(event.oldValue);
    if (this.consent?.choice === 'accepted' && (event.key === null || prior?.revision === this.consent.revision)) {
      this.pause('withdrawal');
    }
    this.refresh();
  };

  private syncConsent(): void {
    if (!this.transport) return;
    let next: Consent | null = null;
    try {
      next = readConsent(this.browser?.window.localStorage.getItem(ANALYTICS_CONSENT_KEY) ?? null);
    } catch {
      // Unavailable storage is not consent.
    }
    if (next?.choice === 'accepted' && next.revision === this.ignoredGrant) next = null;
    this.applyConsent(next);
  }

  private applyConsent(next: Consent | null): void {
    if (this.consent?.choice === 'accepted'
      && (next?.choice !== 'accepted' || next.revision !== this.consent.revision)) {
      this.pause('withdrawal');
    }
    this.consent = next;
    this.choiceState.set(next?.choice ?? null);
  }

  choose(choice: AnalyticsChoice): void {
    const browser = this.browser;
    if (!browser || !this.available()) return;
    this.syncConsent();
    const prior = this.consent;
    if (prior?.choice === choice) return;
    try {
      const revision = browser.window.crypto.randomUUID();
      const value = `${CONSENT_PREFIX}:${choice}:${revision}`;
      const storage = browser.window.localStorage;
      storage.setItem(ANALYTICS_CONSENT_KEY, value);
      if (storage.getItem(ANALYTICS_CONSENT_KEY) !== value) throw new Error('Consent was not persisted');
    } catch {
      // Withdrawal is immediate even if persistence fails. Never resume this prior grant locally.
      this.ignoredGrant = prior?.choice === 'accepted' ? prior.revision : null;
      try { browser.window.localStorage.removeItem(ANALYTICS_CONSENT_KEY); } catch { /* Storage is unavailable. */ }
      this.applyConsent(null);
      return;
    }
    this.refresh();
    if (choice === 'accepted') this.reloadToEnable();
  }

  reloadToEnable(): void {
    this.syncConsent();
    if (this.available() && this.choice() === 'accepted' && this.requiresReload()) this.browser?.window.location.reload();
  }

  private pause(reason: 'route-exclusion' | 'withdrawal' = 'route-exclusion'): void {
    this.attempt++;
    this.running = false;
    this.productVisitState.set(null);
    this.transport?.stop(reason);
    if (reason === 'withdrawal') {
      this.handle = null;
      this.reloadState.set(this.transport?.requiresReload === true);
    }
  }

  private canCollect(): boolean {
    return this.available() && this.consent?.choice === 'accepted' && !this.navigating
      && !this.pageHidden && this.document.visibilityState !== 'hidden';
  }

  private refresh(): void {
    this.syncConsent();
    if (!this.canCollect()) {
      if (this.running) this.pause();
      return;
    }
    const { visit, transport, config } = this;
    if (!visit || !transport || !config || this.running || transport.requiresReload) return;
    this.running = true;
    const attempt = ++this.attempt;
    void transport.start({ measurementId: config }, true, visit.page.route).then(ready => {
      if (attempt !== this.attempt) return;
      this.syncConsent();
      if (attempt !== this.attempt || !ready || visit !== this.visit) return;
      if (!this.canCollect()) {
        this.pause();
        return;
      }
      if (!visit.pageSent) visit.pageSent = transport.send({ name: 'page_view' });
      if (visit.page.productId && visit.pageSent) {
        this.handle ??= Object.freeze({}) as AnalyticsProductVisit;
        this.productVisitState.set(this.handle);
      }
    }).catch(() => {
      if (attempt === this.attempt) this.pause();
    });
  }

  /** Capture before starting a user action; use this exact handle after any async work. */
  captureProductVisit(productId: string): AnalyticsProductVisit | null {
    this.syncConsent();
    return this.canCollect() && this.visit?.page.productId === productId ? this.productVisit() : null;
  }

  trackProductView(visit: AnalyticsProductVisit | null): boolean {
    if (!this.visit || this.visit.productViewSent || !this.sendProduct(visit, 'view_item')) return false;
    this.visit.productViewSent = true;
    return true;
  }

  trackInquiryCopy(visit: AnalyticsProductVisit | null): boolean {
    return this.sendProduct(visit, 'inquiry_copy');
  }

  trackOutboundChat(visit: AnalyticsProductVisit | null, chatChannel: AnalyticsChatChannel): boolean {
    return this.sendProduct(visit, 'outbound_chat', chatChannel);
  }

  trackTikTokProfileClick(visit: AnalyticsProductVisit | null): boolean {
    return this.sendProduct(visit, 'tiktok_profile_click');
  }

  private sendProduct(
    visit: AnalyticsProductVisit | null, name: Exclude<AnalyticsEvent['name'], 'page_view'>, chatChannel?: AnalyticsChatChannel,
  ): boolean {
    this.syncConsent();
    const productId = this.visit?.page.productId;
    if (!this.canCollect() || !visit || visit !== this.productVisit() || !productId || !this.transport) return false;
    const event: AnalyticsEvent | null = name === 'outbound_chat'
      ? chatChannel ? { name, productId, chatChannel } : null
      : { name, productId };
    return !!event && this.transport.send(event);
  }
}
