import { RESPONSE_INIT } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, ActivatedRouteSnapshot, convertToParamMap, provideRouter, Router, RouterStateSnapshot } from '@angular/router';
import { By } from '@angular/platform-browser';
import { BehaviorSubject } from 'rxjs';
import { ANALYTICS_CONFIG } from './analytics-config';
import type { AnalyticsTransport } from './analytics-transport';
import { App } from './app';
import { CatalogApi, ProductDetail as ProductData, StoreSettings } from './catalog-api';
import { ProductDetail, ProductDetailPageData, resolveProductDetail, sortVariants, variantDimensions, variantLabel } from './product-detail';
import { STOREFRONT_ANALYTICS_BROWSER, StorefrontAnalytics } from './storefront-analytics';
import { sortGarmentSizes } from '../../../shared/garment-sizes';

const product: ProductData = {
  id: 'p', sku: 'P-1', slug: 'synthetic', name: 'Synthetic garment', shortDescription: null, description: 'Actual description', brandName: null,
  priceMinor: 120000, currency: 'VND', website: { seoTitle: null, seoDescription: null, marketingDescription: null, isFeatured: false, displayOrder: 0 },
  images: [{ id: 'i', url: '/media/example.jpg', altText: null, position: 0 }],
  variants: [{ id: 'v', sku: 'V-1', name: 'Synthetic variant', description: null, attributesJson: null, priceMinor: 150000 }],
  categories: [{ id: 'c', slug: 'synthetic-category', name: 'Synthetic category', parentId: null }],
};
const settings: StoreSettings = { storeName: 'Synthetic store', defaultCurrency: 'VND', tiktokUrl: null, instagramUrl: 'javascript:alert(1)', zaloUrl: 'https://example.test/contact', messengerUrl: null, otherContactUrl: null, logoUrl: null };

describe('product detail resolver', () => {
  let response: ResponseInit;
  let api: { product: ReturnType<typeof vi.fn>; storeSettings: ReturnType<typeof vi.fn> };
  beforeEach(() => {
    response = {};
    api = { product: vi.fn().mockResolvedValue(product), storeSettings: vi.fn().mockResolvedValue(settings) };
    TestBed.configureTestingModule({ providers: [{ provide: CatalogApi, useValue: api }, { provide: RESPONSE_INIT, useValue: response }] });
  });
  function resolve(slug = 'synthetic') {
    const route = { paramMap: convertToParamMap({ slug }) } as ActivatedRouteSnapshot;
    return TestBed.runInInjectionContext(() => resolveProductDetail(route, {} as RouterStateSnapshot)) as Promise<ProductDetailPageData>;
  }
  it('awaits product and optional settings', async () => {
    expect(await resolve()).toEqual({ status: 'success', product, settings });
    expect(api.product).toHaveBeenCalledWith('synthetic');
    api.storeSettings.mockRejectedValueOnce(new Error('offline'));
    expect(await resolve()).toEqual({ status: 'error' });
    expect(response.status).toBe(500);
  });
  it('sets SSR status for missing product and backend failure', async () => {
    api.product.mockResolvedValueOnce(null);
    expect((await resolve()).status).toBe('not-found');
    expect(response.status).toBe(404);
    api.product.mockRejectedValueOnce(new Error('offline'));
    expect((await resolve()).status).toBe('error');
    expect(response.status).toBe(500);
  });
  it('returns 404 for invalid slugs without contacting the API', async () => {
    expect((await resolve('bad%slug')).status).toBe('not-found');
    expect(response.status).toBe(404);
    expect(api.product).not.toHaveBeenCalled();
  });
});

describe('product detail analytics', () => {
  const productId = 'c88cb72d-db51-4ebb-9a9d-bdfaa459c021';
  const otherProductId = 'c88cb72d-db51-4ebb-9a9d-bdfaa459c022';
  const accepted = 'v1:accepted:6908d9be-c759-4d4a-8485-0560dd799251';

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.removeItem('storefront-language');
  });

  function setup(persisted: string | null = accepted) {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const socialSettings = {
      ...settings, messengerUrl: 'https://example.test/messenger', instagramUrl: 'https://example.test/instagram',
      tiktokUrl: 'https://example.test/tiktok', otherContactUrl: 'https://example.test/other',
    };
    const api = {
      product: vi.fn(async (slug: string) => {
        if (slug === 'missing') return null;
        if (slug === 'offline') throw new Error('offline');
        return { ...product, slug, id: slug === 'other' ? otherProductId : productId };
      }),
      storeSettings: vi.fn().mockResolvedValue(socialSettings),
    };
    const transport = {
      start: vi.fn<AnalyticsTransport['start']>().mockResolvedValue(true),
      send: vi.fn<AnalyticsTransport['send']>().mockReturnValue(true),
      stop: vi.fn<AnalyticsTransport['stop']>(),
      requiresReload: false,
    };
    let revision = 1;
    const browser = {
      window: {
        addEventListener: window.addEventListener.bind(window),
        crypto: { randomUUID: () => `6908d9be-c759-4d4a-8485-0560dd79925${++revision}` },
        location: { origin: 'https://thichmacdep.com.vn', reload: vi.fn() },
        localStorage: { getItem: () => persisted, setItem: (_key: string, value: string) => { persisted = value; } },
      },
      createTransport: () => transport,
    };
    TestBed.configureTestingModule({
      imports: [App],
      providers: [
        provideRouter([{ path: 'products/:slug', component: ProductDetail, data: { analyticsRoute: 'product' }, resolve: { productDetail: resolveProductDetail } }]),
        { provide: CatalogApi, useValue: api },
        { provide: ANALYTICS_CONFIG, useValue: 'G-NTPT0R6Y60' },
        { provide: STOREFRONT_ANALYTICS_BROWSER, useValue: browser },
      ],
    });
    const router = TestBed.inject(Router);
    const analytics = TestBed.inject(StorefrontAnalytics);
    const fixture = TestBed.createComponent(App);
    async function render() {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }
    return {
      analytics,
      element: fixture.nativeElement as HTMLElement,
      get detail(): ProductDetail { return fixture.debugElement.query(By.directive(ProductDetail)).componentInstance; },
      render,
      async navigate(path = '/products/synthetic') {
        await router.navigateByUrl(path);
        await render();
      },
      events: () => transport.send.mock.calls.flat().filter(event => event.name !== 'page_view'),
    };
  }

  function deferClipboardWrite() {
    let complete = () => {};
    const write = new Promise<void>(resolve => { complete = () => resolve(); });
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(() => write) } });
    return () => complete();
  }

  it('counts the rendered product once on opt-in and again only on a new product visit', async () => {
    const test = setup(null);
    await test.navigate();
    expect(test.element.querySelector('h1')?.textContent).toBe(product.name);
    expect(test.events()).toEqual([]);

    test.analytics.choose('accepted');
    await test.render();
    test.detail.selectedVariant.set('v');
    test.detail.language.set(test.detail.language.current() === 'vi' ? 'en' : 'vi');
    await test.render();
    await test.navigate('/products/synthetic?ref=changed#image');
    expect(test.events()).toEqual([{ name: 'view_item', productId }]);

    await test.navigate('/products/other');
    await test.navigate();
    expect(test.events()).toEqual([
      { name: 'view_item', productId },
      { name: 'view_item', productId: otherProductId },
      { name: 'view_item', productId },
    ]);
  });

  it.each(['missing', 'offline'])('does not count a failed resolution (%s)', async slug => {
    const test = setup();
    await test.navigate(`/products/${slug}`);
    expect(test.element.querySelector('.message')).not.toBeNull();
    expect(test.events()).toEqual([]);
  });

  it('counts a clipboard write only after it succeeds and sends only the stable product ID', async () => {
    const test = setup();
    await test.navigate();
    const complete = deferClipboardWrite();

    const pending = test.detail.copyInquiry();
    expect(test.events()).toEqual([{ name: 'view_item', productId }]);
    complete();
    await pending;

    expect(test.detail.copyStatus()).toBe(test.detail.language.text().copied);
    expect(test.events()).toEqual([{ name: 'view_item', productId }, { name: 'inquiry_copy', productId }]);
  });

  it('preserves clipboard failure feedback without sending inquiry intent', async () => {
    const test = setup();
    await test.navigate();
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Clipboard denied')) } });

    await test.detail.copyInquiry();

    expect(test.detail.copyStatus()).toBe(test.detail.language.text().copyFailed);
    expect(test.events()).toEqual([{ name: 'view_item', productId }]);
  });

  it.each(['initial opt-in', 'withdrawal and re-opt-in', 'return to the same product'])(
    'does not credit a pending clipboard write across %s', async change => {
      const test = setup(change === 'initial opt-in' ? null : accepted);
      await test.navigate();
      const complete = deferClipboardWrite();
      const pending = test.detail.copyInquiry();

      if (change === 'return to the same product') {
        await test.navigate('/products/other');
        await test.navigate();
      } else {
        if (change === 'withdrawal and re-opt-in') test.analytics.choose('declined');
        test.analytics.choose('accepted');
        await test.render();
      }
      expect(test.analytics.captureProductVisit(productId)).not.toBeNull();
      complete();
      await pending;

      expect(test.detail.copyStatus()).toBe(test.detail.language.text().copied);
      expect(test.events().map(event => event.name)).not.toContain('inquiry_copy');
    },
  );

  it('counts only the fixed chat and TikTok CTAs without cancelling navigation', async () => {
    const test = setup();
    await test.navigate();
    const activate = (link: HTMLAnchorElement) => {
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      let prevented: boolean | undefined;
      // Observe Angular's handler before suppressing real navigation from the test.
      link.addEventListener('click', event => {
        prevented = event.defaultPrevented;
        event.preventDefault();
      }, { once: true });
      link.dispatchEvent(click);
      expect(prevented).toBe(false);
    };
    const chat = Array.from(test.element.querySelectorAll<HTMLAnchorElement>('.chat-actions a'));
    const contacts = Array.from(test.element.querySelectorAll<HTMLAnchorElement>('.contact-actions a'));
    expect(chat.map(link => link.target)).toEqual(['_blank', '_blank', '_blank']);
    expect(chat.map(link => link.href.split('?')[0])).toEqual([
      'https://m.me/thichmacdep3007', 'https://ig.me/m/thich_mac_dep_vn', 'https://www.tiktok.com/@thich_mac_dep_vn',
    ]);
    expect(contacts.map(link => link.href)).toEqual([
      'https://example.test/contact', 'https://example.test/instagram', 'https://example.test/messenger',
      'https://example.test/tiktok', 'https://example.test/other',
    ]);
    for (const link of contacts) activate(link);
    expect(test.events()).toEqual([{ name: 'view_item', productId }]);

    for (const link of chat) activate(link);

    expect(test.events()).toEqual([
      { name: 'view_item', productId },
      { name: 'outbound_chat', productId, chatChannel: 'messenger' },
      { name: 'outbound_chat', productId, chatChannel: 'instagram' },
      { name: 'tiktok_profile_click', productId },
    ]);
  });
});

describe('product detail page', () => {
  it('prefers nonblank custom variant names and retains attribute fallback', () => {
    const variant = { ...product.variants[0], attributesJson: '{"size":"M"}' };
    expect(variantLabel({ ...variant, customName: '  Special  ' })).toBe('Special');
    expect(variantLabel({ ...variant, customName: '  ' })).toBe('Size: M');
    expect(variantLabel({ ...variant, customName: null, attributesJson: null })).toBe(variant.name);
  });
  it('switches galleries in assignment order and resets the selected thumbnail', () => {
    const first = { id: 'first', url: '/first.jpg', altText: null, position: 0 };
    const second = { id: 'second', url: '/second.jpg', altText: null, position: 1 };
    const variants = [
      { ...product.variants[0], id: 'assigned', images: [second, first] },
      { ...product.variants[0], id: 'legacy' },
    ];
    const data = new BehaviorSubject({ productDetail: { status: 'success', product: { ...product, images: [first, second], variants }, settings } as ProductDetailPageData });
    TestBed.configureTestingModule({ imports: [ProductDetail], providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { data, snapshot: { data: data.value } } }] });
    const fixture = TestBed.createComponent(ProductDetail);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.selectedImage.set('first');
    component.selectedVariant.set('assigned');
    fixture.detectChanges();
    expect(component.images().map(image => image.id)).toEqual(['second', 'first']);
    expect(component.image()?.id).toBe('second');
    component.selectedVariant.set('legacy');
    fixture.detectChanges();
    expect(component.image()?.id).toBe('first');
  });
  it('orders numeric equivalents with garment sizes and leaves unknown sizes last', () => {
    expect(sortGarmentSizes(['3XL', 'XXL', 'XL', '2XL', 'L', 'custom', 'M'])).toEqual(['M', 'L', 'XL', '2XL', 'XXL', '3XL', 'custom']);
  });
  it('validates attributes for labels and sorts selectable variants without mutation', () => {
    const base = product.variants[0];
    const variants = [
      { ...base, id: 'bad', attributesJson: '{' },
      { ...base, id: 'large', attributesJson: '{"size":"2XL","color":"Red","fabric":"Cotton"}' },
      { ...base, id: 'small', attributesJson: '{" SIZE ":" S ","color":"Blue","invalid":{},"empty":" "}' },
      { ...base, id: 'medium', attributesJson: '{"size":"M","color":"Red"}' },
      { ...base, id: 'array', attributesJson: '["S"]' },
    ];
    expect(sortVariants(variants).map(item => item.id)).toEqual(['small', 'medium', 'large', 'bad', 'array']);
    expect(variants[0].id).toBe('bad');
    expect(variantLabel(variants[1])).toBe('Size: 2XL / Color: Red / Fabric: Cotton');
    expect(variantLabel(variants[2])).toBe('SIZE: S / Color: Blue');
    expect(variantLabel(variants[0])).toBe(base.name);
    expect(variantLabel(variants[4])).toBe(base.name);
  });
  it('renders ordered selectable combinations and copies the selected attributes', async () => {
    const variants = ['L', 'S', 'M'].map((size, index) => ({ ...product.variants[0], id: size, sku: `SKU-${size}`, name: 'Same name', attributesJson: JSON.stringify({ size, color: ['Red', 'Blue', 'Black'][index] }) }));
    const detail: ProductDetailPageData = { status: 'success', product: { ...product, variants }, settings };
    const data = new BehaviorSubject({ productDetail: detail });
    TestBed.configureTestingModule({ imports: [ProductDetail], providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { data, snapshot: { data: data.value } } }] });
    const fixture = TestBed.createComponent(ProductDetail);
    fixture.detectChanges();
    const buttons = Array.from(fixture.nativeElement.querySelectorAll('.variants button')) as HTMLButtonElement[];
    expect(buttons.map(button => button.textContent?.trim())).toEqual(['Size: S / Color: Blue', 'Size: M / Color: Black', 'Size: L / Color: Red']);
    buttons[0].click();
    fixture.detectChanges();
    expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
    expect(fixture.nativeElement.querySelector('legend').textContent).toContain('Size: S / Color: Blue');
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    try {
      await fixture.componentInstance.copyInquiry();
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Size: S / Color: Blue (SKU-S)'));
      expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining('Xin chào, tôi quan tâm đến sản phẩm Synthetic garment'));
      fixture.componentInstance.language.set('en');
      await fixture.componentInstance.copyInquiry();
      expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("Hello, I'm interested in Synthetic garment"));
    } finally { fixture.componentInstance.language.set('vi'); localStorage.removeItem('storefront-language'); vi.unstubAllGlobals(); }
  });
  it('extracts size from verbose variant names when attributes are missing', async () => {
    const variants = ['M', 'S', 'L'].map(size => ({
      ...product.variants[0], id: size, sku: `ADD7-${size}`, name: `Áo dài Hoa Hồng (${size})`, attributesJson: null,
    }));
    expect(variants.map(variantLabel)).toEqual(['Size: M', 'Size: S', 'Size: L']);
    expect(sortVariants(variants).map(item => item.id)).toEqual(['S', 'M', 'L']);
    expect(variantDimensions(variants)).toEqual([{ label: 'Size', values: ['S', 'M', 'L'] }]);
    const detail: ProductDetailPageData = { status: 'success', product: { ...product, variants }, settings };
    const data = new BehaviorSubject({ productDetail: detail });
    TestBed.configureTestingModule({ imports: [ProductDetail], providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { data, snapshot: { data: data.value } } }] });
    const fixture = TestBed.createComponent(ProductDetail);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    const buttons = Array.from(element.querySelectorAll('.variants button')) as HTMLButtonElement[];
    expect(buttons.map(button => button.textContent?.trim())).toEqual(['Size: S', 'Size: M', 'Size: L']);
    expect(element.textContent).toContain('Size: S, M, L');
    buttons[0].click();
    fixture.detectChanges();
    expect(element.querySelector('legend')?.textContent).toContain('Size: S');
    expect(element.querySelector('legend')?.textContent).not.toContain('Áo dài Hoa Hồng');
    expect(fixture.componentInstance.inquiryText()).toContain('Size: S (ADD7-S)');
  });
  it('does not invent sizes from unrelated name or SKU suffixes', () => {
    expect(variantLabel({ ...product.variants[0], name: 'Áo dài Hoa Hồng (mới)', sku: 'ADD7-X', attributesJson: null })).toBe('Áo dài Hoa Hồng (mới)');
    expect(variantLabel({ ...product.variants[0], name: 'Áo dài (custom)', sku: 'AO-custom', attributesJson: null })).toBe('Size: custom');
  });
  it('sorts sizes deterministically without mutating input', () => {
    const sizes = Object.freeze(['zeta', 'xxl', 'M', 'xs', 'L', 'S', 'XL', 'XXS', 'alpha', 'm']);
    expect(sortGarmentSizes(sizes)).toEqual(['XXS', 'xs', 'S', 'M', 'm', 'L', 'XL', 'xxl', 'alpha', 'zeta']);
    expect(sizes[0]).toBe('zeta');
    expect(sortGarmentSizes([...sizes].reverse())).toEqual(sortGarmentSizes(sizes));
  });
  it('sorts only size dimensions and retains other option order', () => {
    const variants = ['L', 'xs', 'unknown', 'M', 'S'].map((size, index) => ({
      id: String(index), sku: null, name: size, description: null, attributesJson: JSON.stringify({ SIZE: size, color: ['Red', 'Blue', 'Green', 'Black', 'White'][index] }), priceMinor: null,
    }));
    expect(variantDimensions(variants)).toEqual([
      { label: 'SIZE', values: ['xs', 'S', 'M', 'L', 'unknown'] },
      { label: 'Color', values: ['Red', 'Blue', 'Green', 'Black', 'White'] },
    ]);
    expect(JSON.parse(variants[0].attributesJson).SIZE).toBe('L');
  });
  it('renders ordered sizes and unchanged color order in the detail page', () => {
    const variants = ['L', 'xs', 'M', 'S', 'custom'].map((size, index) => ({
      id: String(index), sku: null, name: size, description: null, attributesJson: JSON.stringify({ size, color: ['Red', 'Blue', 'Green', 'Black', 'White'][index] }), priceMinor: null,
    }));
    const detail: ProductDetailPageData = { status: 'success', product: { ...product, variants }, settings };
    const data = new BehaviorSubject({ productDetail: detail });
    TestBed.configureTestingModule({ imports: [ProductDetail], providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { data, snapshot: { data: data.value } } }] });
    const fixture = TestBed.createComponent(ProductDetail);
    fixture.detectChanges();
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('Size: xs, S, M, L, custom');
    expect(text).toContain('Color: Red, Blue, Green, Black, White');
  });
  it('renders persisted C54-style attributes as deduplicated dimension choices', () => {
    expect(variantDimensions([
      { id: 's', sku: 'C54-S', name: 'C54', description: null, attributesJson: '{"size":"S","color":"Red"}', priceMinor: null },
      { id: 'm', sku: 'C54-M', name: 'C54', description: null, attributesJson: '{"size":"M","color":"Blue"}', priceMinor: null },
      { id: 'l', sku: 'C54-L', name: 'C54', description: null, attributesJson: '{"size":"L","color":"Yellow"}', priceMinor: null },
      { id: 'duplicate', sku: 'C54-X', name: 'C54', description: null, attributesJson: '{"size":"S","color":"red"}', priceMinor: null },
    ])).toEqual([{ label: 'Size', values: ['S', 'M', 'L'] }, { label: 'Color', values: ['Red', 'Blue', 'Yellow'] }]);
  });
  it('renders actual product, safe contacts, variant price and image fallback', () => {
    const detail: ProductDetailPageData = { status: 'success', product, settings };
    const data = new BehaviorSubject({ productDetail: detail });
    TestBed.configureTestingModule({ imports: [ProductDetail], providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { data, snapshot: { data: data.value } } }] });
    const fixture = TestBed.createComponent(ProductDetail);
    fixture.detectChanges();
    const element: HTMLElement = fixture.nativeElement;
    expect(element.textContent).toContain('Synthetic garment');
    expect(element.textContent).toContain('Synthetic category');
    expect(element.textContent).toContain('120.000');
    expect(element.querySelector('a[href="https://example.test/contact"]')).not.toBeNull();
    expect(element.querySelector('a[href="https://ig.me/m/thich_mac_dep_vn"]')?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(element.querySelector('a[href="https://www.tiktok.com/@thich_mac_dep_vn"]')?.getAttribute('target')).toBe('_blank');
    expect(element.querySelector('.buy-label')?.textContent).toContain('Tiếp tục mua hàng qua');
    const chatLinks = Array.from(element.querySelectorAll<HTMLAnchorElement>('.chat-actions a'));
    expect(chatLinks.map(link => link.textContent?.trim())).toEqual(['Messenger', 'Instagram', 'TikTok']);
    const messenger = () => new URL(chatLinks[0].href);
    expect(messenger().origin + messenger().pathname).toBe('https://m.me/thichmacdep3007');
    expect(messenger().searchParams.get('text')).toBe(fixture.componentInstance.inquiryText());
    expect(chatLinks[0].getAttribute('target')).toBe('_blank');
    expect(chatLinks[0].getAttribute('rel')).toBe('noopener noreferrer');
    expect(element.querySelectorAll('.chat-actions svg[aria-hidden="true"]').length).toBe(3);
    fixture.componentInstance.selectedVariant.set('v');
    fixture.detectChanges();
    expect(messenger().searchParams.get('text')).toContain('Synthetic variant (V-1)');
    expect(element.textContent).toContain('150.000');
    element.querySelector('.frame img')?.dispatchEvent(new Event('error'));
    fixture.detectChanges();
    expect(element.textContent).toContain('Không có hình ảnh');
  });
  it('resets selections, failed images and copy status when the product changes', () => {
    const contacts = { ...settings, tiktokUrl: 'https://example.test/tiktok', otherContactUrl: 'https://example.test/other' };
    const data = new BehaviorSubject<{ productDetail: ProductDetailPageData }>({ productDetail: { status: 'success', product, settings: contacts } });
    TestBed.configureTestingModule({ imports: [ProductDetail], providers: [provideRouter([]), { provide: ActivatedRoute, useValue: { data, snapshot: { data: data.value } } }] });
    const fixture = TestBed.createComponent(ProductDetail);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    expect(component.contacts().map(contact => contact.label)).toEqual(['Zalo', 'TikTok', 'Liên hệ']);
    component.selectedImage.set('i');
    component.selectedVariant.set('v');
    component.imageFailed('/media/example.jpg');
    component.copyStatus.set('Copied');
    data.next({ productDetail: { status: 'success', product: { ...product, id: 'other', slug: 'other' }, settings: contacts } });
    fixture.detectChanges();
    expect(component.selectedImage()).toBeNull();
    expect(component.selectedVariant()).toBeNull();
    expect(component.failedImages()).toEqual([]);
    expect(component.copyStatus()).toBe('');
    expect(component.image()?.url).toBe('/media/example.jpg');
  });
});
