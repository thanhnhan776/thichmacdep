import test from 'node:test';
import assert from 'node:assert/strict';
import { mapMisaProducts } from '../apps/api/src/services/xlsx-rows.ts';
import { applyMisaReconciliation, MisaApplyLimitError, planMisaCategoryAssignment, planMisaCategories, planMisaReconciliation } from '../apps/api/src/services/misa-reconcile.ts';

const record = (row, code, parentCode = '', changes = {}) => ({
  row, code, parentCode, name: changes.name ?? 'Synthetic item',
  categoryCode: 'NHH000001', categoryName: 'Áo khoác',
  unit: 'piece', price: changes.price ?? 125000, brand: changes.brand ?? 'Example brand',
  description: changes.description ?? 'Misa description', images: '',
});

test('matches Misa code while preserving database identity and editorial product/variant fields', () => {
  const source = mapMisaProducts([
    record(3, 'DRESS', '', { name: 'Misa Dress', price: 240000 }),
    record(4, 'DRESS-S', 'DRESS', { name: 'Misa Dress - S' }),
  ]).products;
  const plan = planMisaReconciliation(source, [{
    id: 'product-1', sku: 'DRESS', mappingCode: 'dress', slug: 'kept-url',
    customName: 'Editorial title', shortDescription: 'Editorial teaser',
    description: 'Editorial description', websiteSettings: { isHidden: true },
  }], [{
    id: 'variant-1', productId: 'product-1', sku: 'DRESS-S',
    customName: 'Small editorial label', description: 'Variant editorial copy',
  }]);
  const decision = plan.products[0];
  assert.equal(decision.preserved.id, 'product-1');
  assert.equal(decision.preserved.slug, 'kept-url');
  assert.equal(decision.preserved.customName, 'Editorial title');
  assert.equal(decision.preserved.shortDescription, 'Editorial teaser');
  assert.equal(decision.preserved.description, 'Editorial description');
  assert.equal(decision.sourceValues.name, 'Misa Dress');
  assert.equal(decision.sourceValues.priceMinor, 240000);
  assert.equal(decision.variants[0].preserved.id, 'variant-1');
  assert.equal(decision.variants[0].preserved.customName, 'Small editorial label');
  assert.equal(decision.variants[0].preserved.description, 'Variant editorial copy');
});

test('normalizes the exact Misa brand label without changing other brand casing', () => {
  const source = mapMisaProducts([
    record(3, 'BRAND-1', '', { brand: 'THÍCH MẶC ĐẸP' }),
    record(4, 'BRAND-2', '', { brand: 'Brand Studio' }),
  ]).products;
  const plan = planMisaReconciliation(source, [], []);
  assert.equal(plan.products[0].sourceValues.brandName, 'Thích Mặc Đẹp');
  assert.equal(plan.products[1].sourceValues.brandName, 'Brand Studio');
});

test('rejects duplicate Misa identities and conflicting variant ownership', () => {
  const source = mapMisaProducts([record(3, 'PARENT'), record(4, 'CHILD', 'PARENT')]).products;
  assert.throws(() => planMisaReconciliation([source[0], source[0]], [], []), /Duplicate Misa product identity/);
  assert.throws(() => planMisaReconciliation(source, [
    { id: 'p1', sku: 'PARENT', slug: 'one', customName: null, shortDescription: null, description: null },
  ], [
    { id: 'v1', productId: 'other-product', sku: 'CHILD', customName: null, description: null },
  ]), /different product/);
});

test('returns explicit manual-review candidates for excluded and absent legacy catalog records', () => {
  const source = mapMisaProducts([record(3, 'CURRENT')]).products;
  const result = planMisaReconciliation(source, [
    { id: 'current', sku: 'CURRENT', slug: 'current', customName: null, shortDescription: null, description: null },
    { id: 'fee', sku: 'PSDH', slug: 'fee', customName: null, shortDescription: null, description: null },
    { id: 'old', sku: 'OLD-LEGACY', slug: 'old', customName: null, shortDescription: null, description: null },
  ], [], ['PSDH']);
  assert.deepEqual(result.staleCandidates, [
    { productId: 'fee', sku: 'PSDH', reason: 'excluded-from-misa', action: 'manual-review' },
    { productId: 'old', sku: 'OLD-LEGACY', reason: 'absent-from-authoritative-input', action: 'manual-review' },
  ]);
});

test('ambiguous existing Misa keys fail closed instead of selecting a record', () => {
  const source = mapMisaProducts([record(3, 'DUP')]).products;
  assert.throws(() => planMisaReconciliation(source, [
    { id: 'p1', sku: 'DUP', slug: 'one', customName: null, shortDescription: null, description: null },
    { id: 'p2', sku: 'dup', slug: 'two', customName: null, shortDescription: null, description: null },
  ], []), /Ambiguous Misa product identity/);
});

test('category resolution retains a unique normalized-name match and rejects ambiguity or mapping conflicts', () => {
  const matched = planMisaCategories([
    { id: 'category-1', name: ' ÁO KHOÁC ', slug: 'editorial-category-url' },
  ]);
  assert.equal(matched[0].id, 'category-1');
  assert.equal(matched[0].slug, 'editorial-category-url');
  assert.throws(() => planMisaCategories([
    { id: 'category-1', name: 'Áo khoác', slug: 'one' },
    { id: 'category-2', name: ' áo khoác ', slug: 'two' },
  ]), /Ambiguous existing Misa category name/);
  assert.throws(() => planMisaCategories([
    { id: 'category-1', name: 'Áo khoác', slug: 'one' },
  ], [{ code: 'nhh000001', categoryId: 'other-category' }]), /Conflicting existing Misa category mapping/);
});

test('category relationship plan explicitly replaces links only under approved imported-source semantics', () => {
  assert.deepEqual(planMisaCategoryAssignment('category-1'), {
    categoryId: 'category-1',
    replaceExistingLinks: true,
    ownershipNote: 'Existing product-category links have no ownership provenance; Misa apply replaces links for imported products only.',
  });
  assert.equal(planMisaCategoryAssignment(null).categoryId, null);
});

test('apply rejects oversized Misa batches before touching the database', async () => {
  const products = mapMisaProducts(Array.from({ length: 101 }, (_, index) =>
    record(index + 3, `LIMIT-${index}`))).products;
  await assert.rejects(
    applyMisaReconciliation({ prepare() { throw new Error('database must not be reached'); } }, products, '0'.repeat(64)),
    MisaApplyLimitError,
  );
});
