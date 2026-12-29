import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mapMisaProducts, validateMisaCategoryMappings, validateMisaRows,
} from '../apps/api/src/services/xlsx-rows.ts';

const misaRow = (changes = {}) => {
  const row = Array(29).fill(null);
  Object.assign(row, {
    0: 'SYN-001', 1: 'PARENT-001', 6: 'Synthetic item', 7: 'NHH000001',
    8: 'piece', 9: '125000', 11: 'Example brand', 25: 'Synthetic description',
    28: 'https://images.example.test/synthetic.jpg',
  });
  for (const [column, value] of Object.entries(changes)) row[Number(column)] = value;
  return row;
};

test('maps Misa header columns from row 2 schema', () => {
  const result = validateMisaRows([misaRow()]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.records[0].row, 3);
  assert.deepEqual(result.records[0], {
    row: 3, code: 'SYN-001', parentCode: 'PARENT-001', name: 'Synthetic item',
    categoryCode: 'NHH000001', categoryName: 'Áo khoác', unit: 'piece', price: 125000, brand: 'Example brand',
    description: 'Synthetic description', images: 'https://images.example.test/synthetic.jpg',
  });
});

test('ignores blank records and rejects duplicate and malformed records with source rows', () => {
  const result = validateMisaRows([Array(29).fill(null), misaRow(), misaRow(), misaRow({ 0: '', 6: '' })]);
  assert.ok(result.errors.some(issue => issue.row === 5 && issue.column === 'A' && issue.reason.includes('Duplicate')));
  assert.ok(result.errors.some(issue => issue.row === 6 && issue.column === 'A'));
  assert.ok(result.errors.some(issue => issue.row === 6 && issue.column === 'G'));
});

test('flags fee and incomplete cleanup candidates without silently dropping other records', () => {
  const result = validateMisaRows([
    misaRow({ 0: 'PSDH', 6: 'Shipping exchange fee' }),
    misaRow({ 0: 'SYN-002', 7: '', 8: '', 9: null }),
  ]);
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0].code, 'SYN-002');
  assert.equal(result.skipped.length, 1);
  assert.ok(result.candidates.some(issue => issue.reason.includes('fee candidate')));
  assert.ok(result.candidates.some(issue => issue.reason.includes('Missing category')));
});

test('excludes exact CKTM and CPMH codes as visible candidates without affecting other products', () => {
  const result = validateMisaRows([
    misaRow({ 0: 'CKTM', 7: 'UNKNOWN-CATEGORY', 9: 'invalid' }),
    misaRow({ 0: ' cpmh ' }),
    misaRow({ 0: 'SYN-OTHER' }),
  ]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.records.map(record => record.code), ['SYN-OTHER']);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.skipped.length, 2);
  assert.ok(result.candidates.every(issue => issue.reason.includes('Configured Misa non-product code')));
});

const record = (row, code, parentCode = '', name = code) => ({
  row, code, parentCode, name, categoryCode: 'NHH000001', categoryName: 'Áo khoác', unit: 'piece',
  price: 1000, brand: 'Example', description: '', images: '',
});

test('resolves the seven exact Misa category codes to customer-facing names', () => {
  const pairs = [
    ['NHH000001', 'Áo khoác'], ['NHH000002', 'Sơ mi'], ['NHH000003', 'Áo kiểu'],
    ['NHH000004', 'Chân váy'], ['NHH000005', 'Quần dài'], ['NHH000006', 'Áo dài'],
    ['NHH000007', 'Đầm'],
  ];
  const result = validateMisaRows(pairs.map(([code], index) =>
    misaRow({ 0: `CATEGORY-${index}`, 7: code })));
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.records.map(({ categoryCode, categoryName }) => [categoryCode, categoryName]), pairs);
  assert.equal(result.records[0].categoryCode, 'NHH000001');
  assert.equal(result.records[0].categoryName, 'Áo khoác');
});

test('rejects unknown and ambiguous normalized category mapping inputs visibly', () => {
  const unknown = validateMisaRows([misaRow({ 7: 'NHH999999' })]);
  assert.match(unknown.errors[0].reason, /Unknown Misa category code "NHH999999"/);
  const duplicate = validateMisaCategoryMappings([
    ['NHH000001', 'Áo khoác'], [' nhh000001 ', 'Áo kiểu'],
  ]);
  assert.match(duplicate.errors[0], /Duplicate normalized Misa category code/);
});

test('rejects conflicting parent and child category codes with row context', () => {
  const result = mapMisaProducts([
    { ...record(3, 'PARENT'), categoryCode: 'NHH000001', categoryName: 'Áo khoác' },
    { ...record(4, 'CHILD', 'PARENT'), categoryCode: 'NHH000002', categoryName: 'Sơ mi' },
  ]);
  assert.equal(result.products.length, 0);
  assert.match(result.errors[0].reason, /Child category code .* conflicts with parent .*parent row 3/);
});

test('maps explicit parent references and matching size names without joining unrelated products', () => {
  const result = mapMisaProducts([
    record(3, 'DRESS', '', 'Synthetic Dress'),
    record(4, 'DRESS-S', 'dress', 'Synthetic Dress - S'),
    record(5, 'DRESS-M', 'DRESS', 'Synthetic Dress - M'),
    record(6, 'DRESS-LIKE', '', 'Synthetic Dress - L'),
  ]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.products.length, 2);
  assert.equal(result.products[0].key, 'DRESS');
  assert.deepEqual(result.products[0].variants.map(({ sku, size }) => [sku, size]), [['DRESS-S', 'S'], ['DRESS-M', 'M']]);
  assert.equal(result.products[1].variants.length, 0);
});

test('reports missing parents, self-reference, duplicate codes, and duplicate inferred sizes', () => {
  const missing = mapMisaProducts([record(3, 'CHILD', 'NO-PARENT', 'Thing - S')]);
  assert.match(missing.errors[0].reason, /Parent code .* not found/);
  const self = mapMisaProducts([record(3, 'SELF', 'SELF')]);
  assert.match(self.errors[0].reason, /cannot reference itself/);
  const collision = mapMisaProducts([record(3, 'PARENT'), record(4, 'parent')]);
  assert.match(collision.errors[0].reason, /code collision/);
  const sizes = mapMisaProducts([
    record(3, 'P', '', 'Synthetic Dress'),
    record(4, 'P-S1', 'P', 'Synthetic Dress - S'),
    record(5, 'P-S2', 'P', 'Synthetic Dress - s'),
  ]);
  assert.match(sizes.errors[0].reason, /duplicate size/);
  assert.deepEqual(sizes.products, []);
});
