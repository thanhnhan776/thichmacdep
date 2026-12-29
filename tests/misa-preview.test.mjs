import test from 'node:test';
import assert from 'node:assert/strict';
import { previewMisaReconciliation } from '../apps/api/src/services/misa-preview.ts';

const row = (code, name, parent = '', price = 125000) => {
  const cells = [];
  cells[0] = code; cells[1] = parent; cells[6] = name; cells[7] = 'NHH000001';
  cells[8] = 'piece'; cells[9] = price; cells[11] = 'Brand'; cells[25] = 'Description';
  cells[28] = '';
  return cells;
};

function database(products = [], variants = [], images = []) {
  return {
    prepare(sql) {
      return {
        bind() { return this; },
        async first() { return { snapshot: '{}' }; },
        async all() {
          if (sql.includes('FROM categories')) return { results: [
            { id: 'cat-jacket', name: 'Áo khoác' },
            { id: 'cat-old', name: 'Sơ mi' },
          ] };
          if (sql.includes('FROM product_category')) return { results: products
            .filter(item => item.categoryId)
            .map(item => ({ productId: item.id, categoryId: item.categoryId })) };
          if (sql.includes('FROM xlsx_product_images')) return { results: images };
          if (sql.includes('FROM products p') && !sql.includes('JOIN external_product_mappings')) return { results: products };
          if (sql.includes('FROM external_product_mappings WHERE provider')) return { results: products
            .filter(item => item.mappingCode)
            .map(item => ({ product_id: item.id, external_id: item.mappingCode, provider: 'xlsx:misa' })) };
          if (sql.includes('FROM product_variants v LEFT JOIN')) return { results: variants };
          if (sql.includes('FROM products p JOIN external_product_mappings')) return { results: products };
          if (sql.includes('FROM product_variants v')) return { results: variants };
          return { results: [] };
        },
      };
    },
  };
}
const product = (changes = {}) => ({
  id: 'p1', sku: 'P1', slug: 'p1', name: 'Item', brandName: 'Brand',
  priceMinor: 125000, customName: null, shortDescription: null,
  description: 'Existing editorial text', mappingCode: 'P1', categoryId: 'cat-jacket', ...changes,
});

test('preview classifies added, updated, unchanged, stale and excluded candidates', async () => {
  const result = await previewMisaReconciliation(database([
    product(),
    product({ id: 'stale', sku: 'OLD', mappingCode: 'OLD' }),
    product({ id: 'excluded', sku: 'PSDH', mappingCode: 'PSDH' }),
    product({ id: 'excluded-cktm', sku: 'CKTM', mappingCode: 'CKTM' }),
    product({ id: 'excluded-cpmh', sku: 'CPMH', mappingCode: 'CPMH' }),
  ]), [
    row('P1', 'Item'), row('NEW', 'New item'), row('PSDH', 'Shipping exchange fee'),
    row('CKTM', 'Synthetic excluded code'), row('CPMH', 'Synthetic excluded code'),
  ]);
  assert.equal(result.products[0].status, 'unchanged');
  assert.equal(result.products[0].fields.find(value => value.field === 'name').status, 'unchanged');
  assert.equal(result.products[1].status, 'added');
  assert.deepEqual(result.staleCandidates.map(value => [value.productId, value.reason, value.status]), [
    ['stale', 'absent-from-authoritative-input', 'deleted'],
    ['excluded', 'excluded-from-misa', 'deleted'],
    ['excluded-cktm', 'excluded-from-misa', 'deleted'],
    ['excluded-cpmh', 'excluded-from-misa', 'deleted'],
  ]);
  assert.equal(result.counts.added, 1);
  assert.equal(result.counts.unchanged, 1);
  assert.equal(result.counts.deleted, 4);
});

test('preview marks changed product and variant fields without changing preserved editorial fields', async () => {
  const result = await previewMisaReconciliation(database([product({ name: 'Old title', priceMinor: 100 })], [{
    id: 'v1', productId: 'p1', sku: 'P1-S', name: 'Old size', attributesJson: '{"size":"S"}',
    priceMinor: 100, customName: 'Editor size', description: 'Editor variant copy',
  }]), [row('P1', 'New title'), row('P1-S', 'New title - L', 'P1', 125000)]);
  const item = result.products[0];
  assert.equal(item.status, 'updated');
  assert.equal(item.fields.find(value => value.field === 'name').status, 'updated');
  assert.equal(item.fields.find(value => value.field === 'customName').status, 'unchanged');
  const productPrice = item.fields.find(value => value.field === 'priceMinor');
  assert.equal(productPrice.status, 'unchanged');
  assert.equal(productPrice.preserved, true);
  assert.equal(productPrice.incoming, 100);
  assert.equal(item.variants[0].status, 'updated');
  const variantSize = item.variants[0].fields.find(value => value.field === 'size');
  assert.equal(variantSize.status, 'unchanged');
  assert.equal(variantSize.preserved, true);
  assert.equal(variantSize.incoming, '{"size":"S"}');
  const variantPrice = item.variants[0].fields.find(value => value.field === 'priceMinor');
  assert.equal(variantPrice.status, 'unchanged');
  assert.equal(variantPrice.preserved, true);
  assert.equal(variantPrice.incoming, 100);
  assert.equal(item.variants[0].fields.find(value => value.field === 'customName').preserved, true);
});

test('preview exposes Misa parent and child image URLs against XLSX-owned links', async () => {
  const parent = row('P1', 'Item');
  parent[28] = 'https://images.misa.vn/parent.jpg';
  const child = row('P1-S', 'Item - S', 'P1');
  child[28] = 'https://images.misa.vn/child.jpg';
  const result = await previewMisaReconciliation(database([product()], [], [
    { productId: 'p1', sourceUrl: 'https://cdn-images.kiotviet.vn/old.jpg' },
  ]), [parent, child]);
  const images = result.products[0].fields.find(value => value.field === 'images');
  assert.equal(images.status, 'updated');
  assert.deepEqual(images.current, ['https://cdn-images.kiotviet.vn/old.jpg']);
  assert.deepEqual(images.incoming, ['https://images.misa.vn/parent.jpg', 'https://images.misa.vn/child.jpg']);
});

test('preview preserves existing images when the Misa product has no image URLs', async () => {
  const existingImage = 'https://cdn-images.kiotviet.vn/legacy-product.jpg';
  const result = await previewMisaReconciliation(database([product()], [], [
    { productId: 'p1', sourceUrl: existingImage },
  ]), [row('P1', 'Item')]);
  const images = result.products[0].fields.find(value => value.field === 'images');
  assert.equal(images.status, 'unchanged');
  assert.equal(images.preserved, true);
  assert.deepEqual(images.current, [existingImage]);
  assert.deepEqual(images.incoming, [existingImage]);
});

test('preview sees unowned SKU identity conflicts instead of proposing an unsafe create', async () => {
  const unowned = product({ id: 'unowned', sku: 'P1', mappingCode: null, sourceOwned: false });
  const result = await previewMisaReconciliation(database([unowned]), [row('P1', 'Item')]);
  assert.equal(result.products.length, 0);
  assert.match(result.errors[0].reason, /unowned product/);
});

test('preview reports mapped category labels and category relationship changes', async () => {
  const result = await previewMisaReconciliation(database([
    product({ categoryId: 'cat-old' }),
  ]), [row('P1', 'Item')]);
  const category = result.products[0].fields.find(value => value.field === 'category');
  assert.deepEqual(category.current, ['Sơ mi']);
  assert.deepEqual(category.incoming, ['Áo khoác']);
  assert.equal(category.status, 'updated');
  assert.equal(JSON.stringify(result).includes('NHH000001'), false);
});

test('preview maps the exact Misa brand to title case', async () => {
  const parent = row('P1', 'Item');
  parent[11] = 'THÍCH MẶC ĐẸP';
  const result = await previewMisaReconciliation(database([product({ brandName: 'Old brand' })]), [parent]);
  const brand = result.products[0].fields.find(value => value.field === 'brandName');
  assert.equal(brand.incoming, 'Thích Mặc Đẹp');
  assert.equal(brand.status, 'updated');
});

test('preview visibly blocks ambiguous mapped category labels', async () => {
  const db = database();
  const originalPrepare = db.prepare;
  db.prepare = (sql) => {
    const statement = originalPrepare(sql);
    if (sql.includes('FROM categories')) statement.all = async () => ({ results: [
      { id: 'cat-a', name: 'Áo khoác' }, { id: 'cat-b', name: 'Áo khoác' },
    ] });
    return statement;
  };
  const result = await previewMisaReconciliation(db, [row('P1', 'Item')]);
  assert.equal(result.products.length, 0);
  assert.match(result.errors[0].reason, /ambiguous/i);
  assert.equal(JSON.stringify(result).includes('NHH000001'), false);
});

test('Misa workbook category header contract uses Nhóm hàng hóa', async () => {
  const { readFile } = await import('node:fs/promises');
  const parser = await readFile(new URL('../apps/storefront/src/app/xlsx-parser.ts', import.meta.url), 'utf8');
  const contract = await readFile(new URL('../docs/xlsx-import-contract.md', import.meta.url), 'utf8');
  assert.match(parser, /\[7, 'Nhóm hàng hóa'\]/);
  assert.match(contract, /H \| Nhóm hàng hóa/);
  assert.doesNotMatch(contract, /H \| Mã nhóm hàng/);
});
