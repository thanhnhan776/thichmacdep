import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { vi } from 'vitest';
import * as XLSX from 'xlsx';
import { AdminApi, type ImportPreview, type MisaPreview } from './admin-api';
import { AdminImport } from './admin-import';
import type { XlsxCell, XlsxRowValues } from './xlsx-parser';
import { routes } from './app.routes';

const misaPreview: MisaPreview = {
  catalogSnapshot: 'b'.repeat(64),
  counts: { added: 1, updated: 0, deleted: 0, unchanged: 0 },
  products: [], staleCandidates: [], errors: [], candidates: [],
};

describe('admin import API', () => {
  let api: AdminApi;
  let http: HttpTestingController;
  const rows: XlsxRowValues[] = [{ 'Mã hàng': 'synthetic-sku' }, { 'Mã hàng': null }, { 'Mã hàng': 'another-sku' }];
  const preview: ImportPreview = {
    digest: 'a'.repeat(64), catalogSnapshot: 'b'.repeat(64),
    counts: { rows: 3, goods: 2, services: 0, unknown: 1, products: 1, creates: 1, updates: 0, images: 2 },
    errors: [], skipped: [],
  };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    api = TestBed.inject(AdminApi);
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => http.verify());

  it('fetches public sign-in configuration from the same origin', async () => {
    const pending = api.config();
    const request = http.expectOne('/api/admin/auth/config');
    expect(request.request.method).toBe('GET');
    request.flush({ googleClientId: 'public-test-client' });
    expect(await pending).toEqual({ googleClientId: 'public-test-client' });
  });

  it('requests a challenge with a JSON POST', async () => {
    const pending = api.challenge();
    const request = http.expectOne('/api/admin/auth/challenge');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({});
    expect(request.request.detectContentTypeHeader()).toBe('application/json');
    expect(request.request.withCredentials).toBe(true);
    request.flush({ nonce: 'synthetic' });
    expect(await pending).toEqual({ nonce: 'synthetic' });
  });

  it('sends preview and explicitly applies the exact preview tokens with CSRF', async () => {
    const pendingPreview = api.preview(rows, 'csrf-synthetic');
    const request = http.expectOne('/api/admin/import/preview');
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.headers.get('X-CSRF-Token')).toBe('csrf-synthetic');
    expect(request.request.body).toEqual({ rows });
    request.flush(preview);
    expect(await pendingPreview).toEqual(preview);
    const pendingApply = api.apply(rows, preview, 'csrf-synthetic');
    const apply = http.expectOne('/api/admin/import/apply');
    expect(apply.request.headers.get('X-CSRF-Token')).toBe('csrf-synthetic');
    expect(apply.request.body).toEqual({ rows, digest: preview.digest, catalogSnapshot: preview.catalogSnapshot });
    apply.flush({ created: 1, updated: 0 });
    expect(await pendingApply).toEqual({ created: 1, updated: 0 });
  });

  it('sends logout with credentials and CSRF', async () => {
    const pending = api.logout('csrf-synthetic');
    const request = http.expectOne('/api/admin/auth/logout');
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.headers.get('X-CSRF-Token')).toBe('csrf-synthetic');
    request.flush({ ok: true });
    await pending;
  });

  it('adds an administrator with credentials and CSRF', async () => {
    const pending = api.addAdmin('new@gmail.com', 'csrf-synthetic');
    const request = http.expectOne('/api/admin/users');
    expect(request.request.method).toBe('POST');
    expect(request.request.withCredentials).toBe(true);
    expect(request.request.headers.get('X-CSRF-Token')).toBe('csrf-synthetic');
    expect(request.request.body).toEqual({ email: 'new@gmail.com' });
    request.flush({ ok: true });
    await pending;
  });
});

describe('admin import screen', () => {
  it.each([
    ['admin', 'home'],
    ['admin/products', 'products'],
    ['admin/import', 'import'],
    ['admin/administrators', 'administrators'],
  ])('maps /%s to the %s area', (path, section) => {
    const route = routes.find(candidate => candidate.path === path);
    expect(route?.component).toBe(AdminImport);
    expect(route?.data?.['section']).toBe(section);
  });

  it('shows navigation and only the selected area for an authenticated administrator', async () => {
    const api = { session: vi.fn().mockResolvedValue({ user: { id: 'test', email: 'test@gmail.com' }, csrfToken: 'synthetic' }) };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [
      { provide: AdminApi, useValue: api },
      { provide: ActivatedRoute, useValue: { snapshot: { data: { section: 'administrators' } } } },
    ] });
    const fixture = TestBed.createComponent(AdminImport);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('a[href="/admin/import"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('a[href="/admin/products"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('a[href="/admin/administrators"][aria-current="page"]')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('#admin-email')).toBeTruthy();
    expect(fixture.nativeElement.querySelector('#workbook')).toBeNull();
  });

  it('shows sign-in instead of protected areas when the session is unauthorized', async () => {
    const api = { session: vi.fn().mockRejectedValue(new HttpErrorResponse({ status: 401 })) };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [
      { provide: AdminApi, useValue: api },
      { provide: ActivatedRoute, useValue: { snapshot: { data: { section: 'administrators' } } } },
    ] });
    const fixture = TestBed.createComponent(AdminImport);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Đăng nhập bằng Google');
    expect(fixture.nativeElement.querySelector('nav')).toBeNull();
    expect(fixture.nativeElement.querySelector('#admin-email')).toBeNull();
  });

  it('shows the add-admin form only for a signed-in administrator and reports success', async () => {
    const api = { session: vi.fn().mockResolvedValue({ user: { id: 'test', email: 'test@gmail.com' }, csrfToken: 'synthetic' }), addAdmin: vi.fn().mockResolvedValue({ ok: true }) };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [{ provide: AdminApi, useValue: api }] });
    const fixture = TestBed.createComponent(AdminImport);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.section.set('administrators');
    fixture.detectChanges();
    const input = fixture.nativeElement.querySelector('#admin-email') as HTMLInputElement;
    expect(input).toBeTruthy();
    input.value = 'new@gmail.com';
    await fixture.componentInstance.addAdmin(input.value, input);
    expect(api.addAdmin).toHaveBeenCalledWith('new@gmail.com', 'synthetic');
    expect(input.value).toBe('');
    expect(fixture.componentInstance.adminMessage()).toContain('Đã thêm quản trị viên');
    fixture.componentInstance.state.set('signed-out');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#admin-email')).toBeNull();
  });
  it('does not load Google or request a challenge when configuration is missing', async () => {
    const api = { config: vi.fn().mockResolvedValue({ googleClientId: '' }), challenge: vi.fn() };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [{ provide: AdminApi, useValue: api }] });
    const fixture = TestBed.createComponent(AdminImport);
    await fixture.componentInstance.signIn();
    expect(fixture.componentInstance.message()).toBe('Chưa cấu hình đăng nhập Google.');
    expect(api.challenge).not.toHaveBeenCalled();
  });

  it('initializes Google with the public server configuration and challenge', async () => {
    const api = { config: vi.fn().mockResolvedValue({ googleClientId: 'public-test-client' }), challenge: vi.fn().mockResolvedValue({ nonce: 'test-nonce' }) };
    const initialize = vi.fn(), renderButton = vi.fn();
    window.google = { accounts: { id: { initialize, renderButton } } };
    const container = document.createElement('div');
    container.id = 'google-signin';
    document.body.appendChild(container);
    try {
      TestBed.configureTestingModule({ imports: [AdminImport], providers: [{ provide: AdminApi, useValue: api }] });
      const fixture = TestBed.createComponent(AdminImport);
      await fixture.componentInstance.signIn();
      expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ client_id: 'public-test-client', nonce: 'test-nonce' }));
      expect(renderButton).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ locale: 'vi' }));
    } finally { container.remove(); delete window.google; }
  });
  it('shows validation errors and prevents applying an invalid preview', async () => {
    const api = { session: vi.fn().mockResolvedValue({ user: { id: 'test', email: 'test@example.com' }, csrfToken: 'synthetic' }), misaApply: vi.fn() };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [{ provide: AdminApi, useValue: api }] });
    const fixture = TestBed.createComponent(AdminImport);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.state.set('ready');
    fixture.componentInstance.preview.set({
      ...misaPreview,
      errors: [{ row: 2, column: 'Mã hàng', reason: 'Invalid value' }],
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Giá trị không hợp lệ');
    const button = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
      .find(element => element.textContent?.includes('Áp dụng đối chiếu Misa'));
    expect(button?.disabled).toBe(true);
    await fixture.componentInstance.apply();
    expect(api.misaApply).not.toHaveBeenCalled();
  });

  it('sends parsed Misa rows including blanks to both operations and resets the file input', async () => {
    const api = { session: vi.fn().mockResolvedValue({ user: { id: 'test', email: 'test@example.com' }, csrfToken: 'synthetic' }),
      misaPreview: vi.fn().mockResolvedValue(misaPreview), misaApply: vi.fn().mockResolvedValue({ created: 2, updated: 0 }) };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [{ provide: AdminApi, useValue: api }] });
    const fixture = TestBed.createComponent(AdminImport);
    fixture.detectChanges();
    await fixture.whenStable();
    const headers = Array.from({ length: 29 }, (_, index) => `Column ${index}`);
    headers[0] = 'Mã hàng hóa'; headers[1] = 'Mã hàng hóa cha'; headers[6] = 'Tên hàng hóa';
    headers[7] = 'Nhóm hàng hóa'; headers[8] = 'Đơn vị tính'; headers[9] = 'Giá bán';
    headers[11] = 'Thương hiệu'; headers[25] = 'Mô tả'; headers[28] = 'Link ảnh hàng hóa';
    const book = XLSX.utils.book_new();
    const productRow = (code: string): XlsxCell[] => {
      const values: XlsxCell[] = Array(29).fill(null);
      values[0] = code; values[6] = `Synthetic ${code}`; values[7] = 'CAT'; values[8] = 'piece'; values[9] = 1000;
      return values;
    };
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Misa products'], headers, productRow('one'), [], productRow('two')]), 'Products');
    const file = new Blob([XLSX.write(book, { bookType: 'xlsx', type: 'array' })]);
    const input = document.createElement('input');
    Object.defineProperty(input, 'files', { value: [file] });
    input.value = 'synthetic';
    await fixture.componentInstance.selectFile({ target: input } as unknown as Event);
    expect(input.value).toBe('');
    const rows = api.misaPreview.mock.calls[0][0] as XlsxCell[][];
    expect(rows).toHaveLength(3);
    expect(rows.map(row => row[0])).toEqual(['one', null, 'two']);
    expect(rows[1]).toHaveLength(29);
    await fixture.componentInstance.apply();
    expect(api.misaApply).toHaveBeenCalledWith(rows, misaPreview, 'synthetic');
  });

  it('requires explicit review confirmation for stale product candidates before apply', async () => {
    const api = {
      session: vi.fn().mockResolvedValue({ user: { id: 'test', email: 'test@example.com' }, csrfToken: 'synthetic' }),
      misaApply: vi.fn().mockResolvedValue({ created: 0, updated: 1 }),
    };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [{ provide: AdminApi, useValue: api }] });
    const fixture = TestBed.createComponent(AdminImport);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.state.set('ready');
    fixture.componentInstance.preview.set({
      ...misaPreview,
      staleCandidates: [{
        productId: 'stale-product', sku: 'OLD-SYNTH', reason: 'absent-from-authoritative-input',
        action: 'manual-review', status: 'deleted',
      }],
    });
    (fixture.componentInstance as unknown as { rows: XlsxCell[][] }).rows = [[]];
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('OLD-SYNTH');
    expect(fixture.componentInstance.canApply(fixture.componentInstance.preview()!)).toBe(false);
    await fixture.componentInstance.apply();
    expect(api.misaApply).not.toHaveBeenCalled();
    const checkbox = fixture.nativeElement.querySelector('.confirm-deletions input') as HTMLInputElement;
    checkbox.checked = true;
    checkbox.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.componentInstance.canApply(fixture.componentInstance.preview()!)).toBe(true);
    await fixture.componentInstance.apply();
    expect(api.misaApply).toHaveBeenCalledWith([[]], expect.anything(), 'synthetic');
  });

  it.each([
    ['rows', 401, 'dòng (401/400)'],
    ['products', 101, 'nhóm sản phẩm (101/100)'],
    ['images', 1001, 'ảnh (1.001/1.000)'],
  ] as const)('blocks an import exceeding the %s limit', async (field, value, message) => {
    const api = { session: vi.fn().mockResolvedValue({ user: { id: 'test', email: 'test@example.com' }, csrfToken: 'synthetic' }), misaApply: vi.fn() };
    TestBed.configureTestingModule({ imports: [AdminImport], providers: [{ provide: AdminApi, useValue: api }] });
    const fixture = TestBed.createComponent(AdminImport);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.componentInstance.state.set('ready');
    fixture.componentInstance.preview.set({
      ...misaPreview,
      products: field === 'products' ? Array.from({ length: value }, (_, index) => ({
        identity: `synthetic-${index}`, productId: null, status: 'added', fields: [], variants: [],
      })) : [],
    });
    const testRows: XlsxCell[][] = field === 'rows' ? Array.from({ length: value }, () => Array(29).fill(null)) :
      field === 'images' ? [[...Array(28).fill(null), Array.from({ length: value }, (_, index) => `https://images.misa.vn/${index}.jpg`).join(';')]] :
      [[]];
    (fixture.componentInstance as unknown as { rows: XlsxCell[][] }).rows = testRows;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(message);
    expect(fixture.nativeElement.textContent).toContain('chia nhỏ hoặc giảm dữ liệu');
    const button = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>).find(element => element.textContent?.includes('Áp dụng đối chiếu Misa'));
    expect(button?.disabled).toBe(true);
    await fixture.componentInstance.apply();
    expect(api.misaApply).not.toHaveBeenCalled();
  });
});
