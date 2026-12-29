import { applyXlsxImport } from '../apps/api/src/services/xlsx-import.ts';
import { validateXlsxInput } from '../apps/api/src/services/xlsx-input.ts';
import { previewXlsxImport } from '../apps/api/src/services/xlsx-preview.ts';
import { applyMisaReconciliation, misaCatalogSnapshot } from '../apps/api/src/services/misa-reconcile.ts';
import { mapMisaProducts, validateMisaRows } from '../apps/api/src/services/xlsx-rows.ts';
import { previewMisaReconciliation } from '../apps/api/src/services/misa-preview.ts';

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function testSyntheticWorkbook(db: D1Database) {
  const rows: Record<string, string | boolean>[] = [];
  let imageNumber = 0;
  const addGood = (sku: string, name: string, category: string, size: string) => {
    const imageCount = rows.length < 10 ? 2 : 3;
    const urls = Array.from({ length: imageCount }, () =>
      `https://cdn-images.kiotviet.vn/synthetic-workbook-${++imageNumber}.jpg`);
    rows.push({
      'Loại hàng': 'Hàng hóa', 'Mã hàng': sku, 'Tên hàng': name,
      'Nhóm hàng(3 Cấp)': category, 'Thương hiệu': 'Synthetic Brand', 'Giá bán': '100000',
      'Đang kinh doanh': true, 'Được bán trực tiếp': true,
      'Hình ảnh (url1,url2...)': urls.join(','), 'Thuộc tính': size ? `SIZE: ${size}` : '',
    });
  };
  for (let group = 0; group < 55; group++) {
    for (const size of ['S', 'M', 'L']) {
      addGood(`SYNTH-G${group}-${size}`, `Synthetic group ${group}`, `Synthetic category ${group % 5}`, size);
    }
  }
  for (let item = 0; item < 18; item++) {
    addGood(`SYNTH-ONE${item}`, `Synthetic standalone ${item}`, `Synthetic category ${item % 5}`, '');
  }
  // Suffix-only size family infers dimensions when the attribute cell is blank.
  for (const size of ['S', 'M', 'L']) addGood(`SYNTH-QD2-${size}`, `Synthetic suffix family - ${size}`, 'Synthetic category 0', '');
  for (let service = 0; service < 2; service++) {
    rows.push({ 'Loại hàng': 'Dịch vụ', 'Mã hàng': `SYNTH-SERVICE${service}`, 'Thuộc tính': '' });
  }
  check(imageNumber === 548, 'synthetic URL count');
  const preview = await previewXlsxImport(db, rows);
  check(preview.errors.length === 0 && preview.skipped.length === 2, 'synthetic preview validation');
  check(preview.counts.rows === 188 && preview.counts.goods === 186 && preview.counts.services === 2 &&
    preview.counts.products === 74 && preview.counts.creates === 74 && preview.counts.updates === 0 &&
    preview.counts.images === 548, 'synthetic preview counts');
  const created = await applyXlsxImport(db, rows, preview.digest, preview.catalogSnapshot);
  check(created.created === 74 && created.updated === 0, 'synthetic create counts');
  const mappings = async () => (await db.prepare("SELECT sku, product_id, variant_id FROM xlsx_variant_mappings WHERE sku LIKE 'synth-%' ORDER BY sku").all<{ sku: string; product_id: string; variant_id: string }>()).results;
  const initial = await mappings();
  check(initial.length === 186 && new Set(initial.map(item => item.variant_id)).size === 186 &&
    new Set(initial.map(item => item.product_id)).size === 74, 'synthetic mapping counts');
  check(new Set(initial.filter(item => item.sku.startsWith('synth-qd2-')).map(item => item.product_id)).size === 1,
    'suffix-only S/M/L family not grouped');
  const inferred = await db.prepare("SELECT v.attributes_json, p.name FROM xlsx_variant_mappings m JOIN product_variants v ON v.id = m.variant_id JOIN products p ON p.id = m.product_id WHERE m.sku LIKE 'synth-qd2-%' ORDER BY m.sku").all<{ attributes_json: string; name: string }>();
  check(inferred.results.map(item => JSON.parse(item.attributes_json).size).sort().join(',') === 'L,M,S' &&
    inferred.results.every(item => item.name === 'Synthetic suffix family'), 'inferred sizes or group name not persisted');
  const partial = rows.filter(item => item['Mã hàng'] === 'SYNTH-QD2-M');
  const partialPreview = await previewXlsxImport(db, partial);
  check(partialPreview.errors.length > 0, 'unsafe partial inferred family accepted');
  let partialRejected = false;
  try { await applyXlsxImport(db, partial, partialPreview.digest, partialPreview.catalogSnapshot); } catch { partialRejected = true; }
  check(partialRejected, 'unsafe partial inferred family applied');
  check(new Set(initial.filter(item => item.sku.startsWith('synth-one')).map(item => item.product_id)).size === 18,
    'standalone products with similar labels were grouped');
  for (let group = 0; group < 55; group++) {
    const variants = initial.filter(item => item.sku.startsWith(`synth-g${group}-`));
    check(variants.length === 3 && new Set(variants.map(item => item.product_id)).size === 1, 'synthetic size grouping');
  }
  const counts = async () => db.prepare("SELECT (SELECT COUNT(*) FROM product_variants WHERE id IN (SELECT variant_id FROM xlsx_variant_mappings WHERE sku LIKE 'synth-%')) AS variants, (SELECT COUNT(*) FROM product_images WHERE product_id IN (SELECT product_id FROM xlsx_variant_mappings WHERE sku LIKE 'synth-%')) AS images").first<{ variants: number; images: number }>();
  const before = await counts();
  check(before?.variants === 186 && before.images === 548, 'synthetic persisted counts');
  const replayPreview = await previewXlsxImport(db, rows);
  check(replayPreview.errors.length === 0 && replayPreview.skipped.length === 2 &&
    replayPreview.counts.creates === 0 && replayPreview.counts.updates === 74 && replayPreview.counts.images === 548,
    'synthetic replay preview');
  const replay = await applyXlsxImport(db, rows, replayPreview.digest, replayPreview.catalogSnapshot);
  check(replay.created === 0 && replay.updated === 74, 'synthetic replay counts');
  check(JSON.stringify(initial) === JSON.stringify(await mappings()), 'synthetic replay identity changed');
  const after = await counts();
  check(after?.variants === 186 && after.images === 548, 'synthetic replay persisted counts');
}

async function testSlugs(db: D1Database) {
  await db.prepare("INSERT INTO products (id, slug, name, created_at, updated_at) VALUES ('slug-custom-product', 'ao-dai', 'Custom', 'now', 'now')").run();
  await db.prepare("INSERT INTO categories (id, slug, name, created_at, updated_at) VALUES ('slug-custom-category', 'thoi-trang', 'Custom', 'now', 'now')").run();
  const row = {
    'Loại hàng': 'Hàng hóa', 'Mã hàng': 'SLUG-ONE', 'Tên hàng': 'Áo dài',
    'Nhóm hàng(3 Cấp)': 'Thời trang', 'Giá bán': '100',
    'Đang kinh doanh': true, 'Được bán trực tiếp': true, 'Thuộc tính': '',
    'Hình ảnh (url1,url2...)': 'https://cdn-images.kiotviet.vn/slug-test.jpg',
  };
  const rows = [row, { ...row, 'Mã hàng': 'SLUG-TWO' }, { ...row, 'Mã hàng': 'SLUG-THREE', 'Nhóm hàng(3 Cấp)': 'Thoi trang' }];
  const apply = async (input: typeof rows) => {
    const preview = await previewXlsxImport(db, input);
    check(preview.errors.length === 0, 'slug test preview failed');
    await applyXlsxImport(db, input, preview.digest, preview.catalogSnapshot);
  };
  await apply(rows);
  const products = async () => (await db.prepare("SELECT m.external_id, p.slug FROM external_product_mappings m JOIN products p ON p.id = m.product_id WHERE m.provider = 'xlsx:kiotviet' AND m.external_id LIKE 'slug-%' ORDER BY m.external_id").all<{ external_id: string; slug: string }>()).results;
  const before = await products();
  check(before.map(item => item.slug).sort().join(',') === 'ao-dai-2,ao-dai-3,ao-dai-4', 'batch product slugs incorrect');
  const categories = await db.prepare("SELECT c.slug, COUNT(*) AS count FROM categories c JOIN product_category pc ON pc.category_id = c.id JOIN external_product_mappings m ON m.product_id = pc.product_id WHERE m.external_id LIKE 'slug-%' GROUP BY c.id ORDER BY c.slug").all<{ slug: string; count: number }>();
  check(categories.results.length === 2 && categories.results[0].slug === 'thoi-trang-2' && categories.results[0].count === 2 && categories.results[1].slug === 'thoi-trang-3', 'category slug reservation incorrect');
  await apply(rows.map(item => ({ ...item, 'Tên hàng': 'Tên khác' })));
  check(JSON.stringify(before) === JSON.stringify(await products()), 'product slug changed on reimport');
}

async function testMisaReconciliation(db: D1Database) {
  const productId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  const staleId = crypto.randomUUID();
  const suffix = crypto.randomUUID().slice(0, 8);
  const parentCode = `MISA-${suffix}`;
  const childCode = `${parentCode}-S`;
  await db.prepare(`INSERT INTO products
    (id, sku, slug, name, custom_name, short_description, description, brand_name, price_minor, created_at, updated_at)
    VALUES (?, ?, ?, 'Old imported name', 'Editorial title', 'Editorial teaser', 'Editorial description', 'Old brand', 100, 'now', 'now')`)
    .bind(productId, parentCode, `misa-${suffix}`).run();
  await db.prepare(`INSERT INTO external_product_mappings
    (id, provider, external_id, product_id, created_at, updated_at) VALUES (?, 'xlsx:kiotviet', ?, ?, 'now', 'now')`)
    .bind(crypto.randomUUID(), `legacy-${suffix}`, productId).run();
  await db.prepare(`INSERT INTO website_product_settings
    (product_id, seo_title, is_hidden, created_at, updated_at) VALUES (?, 'Website title', 1, 'now', 'now')`).bind(productId).run();
  await db.prepare(`INSERT INTO product_variants
    (id, product_id, sku, name, custom_name, description, attributes_json, price_minor, is_active)
    VALUES (?, ?, ?, 'Old variant', 'Editorial size', 'Variant editorial copy', '{"size":"XL"}', 100, 1)`)
    .bind(variantId, productId, childCode).run();
  await db.prepare('INSERT INTO xlsx_variant_mappings (sku, product_id, variant_id) VALUES (?, ?, ?)')
    .bind(childCode.toLowerCase(), productId, variantId).run();
  const oldImageId = crypto.randomUUID();
  const assignedOldImageId = crypto.randomUUID();
  const otherProductId = crypto.randomUUID();
  await db.prepare(`INSERT INTO products (id, slug, name, created_at, updated_at) VALUES (?, ?, 'Other owner', 'now', 'now')`)
    .bind(otherProductId, `misa-other-${suffix}`).run();
  await db.prepare(`INSERT INTO product_images (id, product_id, source_url, position, created_at, updated_at)
    VALUES (?, ?, 'https://cdn-images.kiotviet.vn/obsolete.jpg', 0, 'now', 'now'),
           (?, ?, 'https://cdn-images.kiotviet.vn/shared.jpg', 1, 'now', 'now')`)
    .bind(oldImageId, productId, assignedOldImageId, productId).run();
  await db.prepare(`INSERT INTO xlsx_product_images (product_id, source_url, image_id, position, created_by_xlsx)
    VALUES (?, 'https://cdn-images.kiotviet.vn/obsolete.jpg', ?, 0, 1),
           (?, 'https://cdn-images.kiotviet.vn/shared.jpg', ?, 1, 1),
           (?, 'https://cdn-images.kiotviet.vn/shared.jpg', ?, 0, 0)`)
    .bind(productId, oldImageId, productId, assignedOldImageId, otherProductId, assignedOldImageId).run();
  await db.prepare('INSERT INTO product_variant_images (variant_id, image_id, position) VALUES (?, ?, 0)')
    .bind(variantId, assignedOldImageId).run();
  await db.prepare(`INSERT INTO products (id, sku, slug, name, created_at, updated_at) VALUES (?, 'PSDH', ?, 'Old fee', 'now', 'now')`)
    .bind(staleId, `misa-fee-${suffix}`).run();
  await db.prepare(`INSERT INTO external_product_mappings
    (id, provider, external_id, product_id, created_at, updated_at) VALUES (?, 'xlsx:kiotviet', 'PSDH', ?, 'now', 'now')`)
    .bind(crypto.randomUUID(), staleId).run();
  const preservedCategoryId = `misa-category-${suffix}`;
  const priorCategoryId = `misa-prior-category-${suffix}`;
  await db.prepare(`INSERT INTO categories (id, name, slug, is_active, created_at, updated_at)
    VALUES (?, ' áo khoác ', ?, 1, 'now', 'now'), (?, 'Prior category', ?, 1, 'now', 'now')`)
    .bind(preservedCategoryId, `misa-category-url-${suffix}`, priorCategoryId, `misa-prior-url-${suffix}`).run();
  await db.prepare('INSERT INTO product_category (product_id, category_id) VALUES (?, ?)')
    .bind(productId, priorCategoryId).run();

  // The prior XLSX test leaves an intentionally synthetic managed-looking key.
  // Clear that fixture-only value so cleanup proof creation sees an unambiguous catalog.
  await db.prepare("UPDATE product_images SET r2_key = NULL WHERE r2_key = 'keep'").run();
  const retiredOwnerId = crypto.randomUUID();
  const retiredKey = `${crypto.randomUUID()}.jpg`;
  const retiredUrl = `https://managed.example.test/${retiredKey}`;
  const retiredImageId = crypto.randomUUID();
  const retiredOperationId = crypto.randomUUID();
  await db.prepare(`INSERT INTO products (id, slug, name, created_at, updated_at)
    VALUES (?, ?, 'Synthetic managed image owner', 'now', 'now')`)
    .bind(retiredOwnerId, `misa-retired-owner-${suffix}`).run();
  await db.prepare(`INSERT INTO managed_uploads (bucket_id, object_key, source_url, state, created_at)
    VALUES ('misa-regression-bucket', ?, ?, 'reserved', 'now')`).bind(retiredKey, retiredUrl).run();
  await db.prepare("UPDATE managed_uploads SET state = 'ready' WHERE bucket_id = 'misa-regression-bucket' AND object_key = ?")
    .bind(retiredKey).run();
  await db.prepare(`INSERT INTO product_images
    (id, product_id, source_url, r2_key, position, created_at, updated_at)
    VALUES (?, ?, ?, ?, 0, 'now', 'now')`)
    .bind(retiredImageId, retiredOwnerId, retiredUrl, retiredKey).run();
  await db.batch([
    db.prepare('INSERT INTO image_cleanup_operations (id, product_id, image_id, created_at) VALUES (?, ?, ?, ?)')
      .bind(retiredOperationId, retiredOwnerId, retiredImageId, 'now'),
    db.prepare('INSERT INTO gallery_removal_requests (operation_id, bucket_id) VALUES (?, ?)')
      .bind(retiredOperationId, 'misa-regression-bucket'),
    db.prepare('DELETE FROM product_images WHERE id = ?').bind(retiredImageId),
  ]);
  const retiredSetup = await db.prepare(`SELECT u.state, u.owner_product_id AS ownerProductId,
    p.open AS proofOpen, p.source_url AS proofUrl, p.r2_key AS proofKey,
    r.bucket_id AS requestBucket, i.state AS intentState
    FROM managed_uploads u
    LEFT JOIN gallery_removal_proofs p ON p.operation_id = ?
    LEFT JOIN gallery_removal_requests r ON r.operation_id = ?
    LEFT JOIN image_cleanup_intents i ON i.operation_id = ?
    WHERE u.bucket_id = 'misa-regression-bucket' AND u.object_key = ?`)
    .bind(retiredOperationId, retiredOperationId, retiredOperationId, retiredKey)
    .first<{ state: string; ownerProductId: string | null; proofOpen: number | null; proofUrl: string | null; proofKey: string | null; requestBucket: string | null; intentState: string | null }>();
  check(retiredSetup?.state === 'retired',
    `Misa regression setup did not retire a managed upload: ${JSON.stringify(retiredSetup)}`);

  const parent = Array(29).fill(null);
  Object.assign(parent, { 0: parentCode, 6: 'Misa authoritative name', 7: 'NHH000001', 9: 250000, 11: 'THÍCH MẶC ĐẸP', 28: 'https://images.misa.vn/synthetic.jpg' });
  const child = Array(29).fill(null);
  Object.assign(child, { 0: childCode, 1: parentCode, 6: 'Misa authoritative name - S', 9: 250000, 28: 'https://images.misa.vn/child.jpg' });
  const validation = validateMisaRows([parent, child]);
  check(validation.errors.length === 0, 'Misa synthetic input validation');
  const mapped = mapMisaProducts(validation.records);
  check(mapped.errors.length === 0, 'Misa synthetic mapping');
  // Arrange: the existing product currently links to a different category.
  // Act: preview the authoritative Misa category before applying it.
  const categoryPreview = await previewMisaReconciliation(db, [parent, child]);
  const previewCategory = categoryPreview.products.find(item => item.productId === productId)
    ?.fields.find(field => field.field === 'category');
  // Assert: preview exposes the exact relationship replacement before writes.
  check(previewCategory?.status === 'updated' &&
    JSON.stringify(previewCategory.current) === JSON.stringify(['Prior category']) &&
    JSON.stringify(previewCategory.incoming) === JSON.stringify(['Áo khoác']),
  'Misa category preview did not report the incoming relationship change');
  const snapshot = await misaCatalogSnapshot(db, mapped.products);
  const lockRunId = crypto.randomUUID();
  await db.prepare("INSERT INTO sync_runs (id, provider, trigger_type, started_at, status) VALUES (?, 'xlsx:kiotviet', 'admin', 'now', 'running')")
    .bind(lockRunId).run();
  let sharedLockConflict = false;
  try { await applyMisaReconciliation(db, mapped.products, snapshot, ['PSDH']); }
  catch (error) { sharedLockConflict = String(error).includes('Unable to acquire Misa import lock'); }
  check(sharedLockConflict && !await db.prepare("SELECT id FROM sync_runs WHERE provider = 'xlsx:misa' AND status = 'running'").first(),
    'Misa apply did not honor the shared catalog lock');
  await db.prepare("UPDATE sync_runs SET status = 'completed', completed_at = 'now' WHERE id = ?").bind(lockRunId).run();
  const legacyLockId = crypto.randomUUID();
  await db.prepare("INSERT INTO sync_runs (id, provider, trigger_type, started_at, status) VALUES (?, 'xlsx:misa', 'admin', 'now', 'running')")
    .bind(legacyLockId).run();
  let legacyLockConflict = false;
  try { await applyMisaReconciliation(db, mapped.products, snapshot, ['PSDH']); }
  catch (error) { legacyLockConflict = String(error).includes('Unable to acquire Misa import lock'); }
  check(legacyLockConflict, 'Misa apply did not honor a legacy Misa lock');
  await db.prepare("UPDATE sync_runs SET status = 'completed', completed_at = 'now' WHERE id = ?").bind(legacyLockId).run();
  const result = await applyMisaReconciliation(db, mapped.products, snapshot, ['PSDH']);
  check(result.created === 0 && result.updated === 1, 'Misa matched update counts');
  check(result.staleCandidates.some(candidate => candidate.productId === staleId && candidate.reason === 'excluded-from-misa'),
    'excluded legacy record not surfaced as candidate');
  const product = await db.prepare(`SELECT id, slug, name, custom_name, short_description, description, brand_name, price_minor
    FROM products WHERE id = ?`).bind(productId).first<{ id: string; slug: string; name: string; custom_name: string; short_description: string; description: string; brand_name: string; price_minor: number }>();
  check(product?.id === productId && product.slug === `misa-${suffix}` && product.name === 'Misa authoritative name' &&
    product.custom_name === 'Editorial title' && product.short_description === 'Editorial teaser' &&
    product.description === 'Editorial description' && product.brand_name === 'Thích Mặc Đẹp' && product.price_minor === 100,
  'Misa source ownership or identity preservation failed');
  const newParentCode = `MISA-NEW-${suffix}`;
  const newChildCode = `${newParentCode}-M`;
  const newParent = Array(29).fill(null);
  Object.assign(newParent, { 0: newParentCode, 6: 'New Misa item', 7: 'NHH000002', 9: 360000, 11: 'Misa brand' });
  const newChild = Array(29).fill(null);
  Object.assign(newChild, { 0: newChildCode, 1: newParentCode, 6: 'New Misa item - M', 7: 'NHH000002', 9: 360000 });
  const newMapped = mapMisaProducts(validateMisaRows([newParent, newChild]).records).products;
  const newSnapshot = await misaCatalogSnapshot(db, newMapped);
  const newResult = await applyMisaReconciliation(db, newMapped, newSnapshot);
  const createdProduct = await db.prepare('SELECT id, price_minor FROM products WHERE sku = ?')
    .bind(newParentCode).first<{ id: string; price_minor: number }>();
  const createdVariant = await db.prepare('SELECT price_minor, attributes_json FROM product_variants WHERE sku = ?')
    .bind(newChildCode).first<{ price_minor: number; attributes_json: string }>();
  check(newResult.created === 1 && createdProduct?.price_minor === 360000 && createdVariant?.price_minor === 360000 &&
    createdVariant.attributes_json === '{"size":"M"}',
    'Misa prices were not applied to new product and variant records');
  const noImageProductId = crypto.randomUUID();
  const noImageCode = `MISA-NO-IMAGE-${suffix}`;
  const legacyImageId = crypto.randomUUID();
  const legacyImageUrl = 'https://cdn-images.kiotviet.vn/legacy-no-misa-image.jpg';
  await db.prepare(`INSERT INTO products (id, sku, slug, name, price_minor, created_at, updated_at)
    VALUES (?, ?, ?, 'Legacy image product', 100, 'now', 'now')`)
    .bind(noImageProductId, noImageCode, `misa-no-image-${suffix}`).run();
  await db.prepare(`INSERT INTO external_product_mappings
    (id, provider, external_id, product_id, created_at, updated_at) VALUES (?, 'xlsx:kiotviet', ?, ?, 'now', 'now')`)
    .bind(crypto.randomUUID(), noImageCode, noImageProductId).run();
  await db.prepare(`INSERT INTO product_images (id, product_id, source_url, position, created_at, updated_at)
    VALUES (?, ?, ?, 0, 'now', 'now')`).bind(legacyImageId, noImageProductId, legacyImageUrl).run();
  await db.prepare(`INSERT INTO xlsx_product_images (product_id, source_url, image_id, position, created_by_xlsx)
    VALUES (?, ?, ?, 0, 1)`).bind(noImageProductId, legacyImageUrl, legacyImageId).run();
  const noImageRow = Array(29).fill(null);
  Object.assign(noImageRow, { 0: noImageCode, 6: 'Legacy image product', 7: 'NHH000001', 9: 250000 });
  const noImageMapped = mapMisaProducts(validateMisaRows([noImageRow]).records).products;
  const noImagePreview = await previewMisaReconciliation(db, [noImageRow]);
  const noImageField = noImagePreview.products.find(item => item.productId === noImageProductId)
    ?.fields.find(field => field.field === 'images');
  check(noImageField?.status === 'unchanged' && noImageField.preserved === true,
    'Misa preview did not mark legacy images as preserved when no Misa image is provided');
  await applyMisaReconciliation(db, noImageMapped, noImagePreview.catalogSnapshot);
  check(!!await db.prepare('SELECT 1 FROM product_images WHERE id = ?').bind(legacyImageId).first() &&
    !!await db.prepare('SELECT 1 FROM xlsx_product_images WHERE product_id = ? AND image_id = ?')
      .bind(noImageProductId, legacyImageId).first(),
  'Misa apply removed legacy images when no Misa image is provided');
  // Arrange: prior links have no ownership provenance; confirmed imported-product reconciliation replaces them.
  // Assert: normalized-name category matching preserves stable category identity and slug.
  const categoryLink = await db.prepare(`SELECT c.id, c.name, c.slug FROM product_category pc
    JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = ?`).bind(productId)
    .first<{ id: string; name: string; slug: string }>();
  check(categoryLink?.id === preservedCategoryId && categoryLink.name === 'Áo khoác' &&
    categoryLink.slug === `misa-category-url-${suffix}`, 'Misa category reuse or link replacement failed');
  check(!await db.prepare('SELECT 1 FROM product_category WHERE product_id = ? AND category_id = ?')
    .bind(productId, priorCategoryId).first(), 'prior imported category link was not replaced');
  const createdCategory = await db.prepare(`SELECT c.id, c.slug FROM external_category_mappings m
    JOIN categories c ON c.id = m.category_id WHERE m.provider = 'xlsx:misa' AND m.external_id = 'nhh000002'`)
    .first<{ id: string; slug: string }>();
  check(!!createdCategory?.id && !!createdCategory.slug, 'missing Misa category was not created and mapped');
  check(!await db.prepare('SELECT 1 FROM product_category WHERE product_id = ? AND category_id = ?')
    .bind(otherProductId, preservedCategoryId).first(), 'category reconciliation changed another product');
  // Arrange: an unknown source category code is not guessed from its display text.
  const unknownCategoryRow = [...parent];
  unknownCategoryRow[7] = 'NHH999999';
  // Act: validate the source category mapping.
  const unknownValidation = validateMisaRows([unknownCategoryRow]);
  // Assert: unsafe unknown categories are rejected before apply.
  check(unknownValidation.errors.length > 0, 'unknown Misa category code was accepted');

  // Arrange: create a duplicate normalized category label in the complete D1 category universe.
  await db.prepare(`INSERT INTO categories (id, name, slug, is_active, created_at, updated_at)
    VALUES (?, 'ÁO KHOÁC', ?, 1, 'now', 'now')`)
    .bind(`misa-ambiguous-category-${suffix}`, `misa-ambiguous-url-${suffix}`).run();
  const ambiguousSnapshot = await misaCatalogSnapshot(db, mapped.products);
  // Act: apply must fail closed before executing category or product writes.
  let ambiguousRejected = false;
  try { await applyMisaReconciliation(db, mapped.products, ambiguousSnapshot); }
  catch (error) { ambiguousRejected = String(error).includes('Ambiguous existing Misa category name'); }
  // Assert: ambiguous category matching blocks the whole apply.
  check(ambiguousRejected, 'ambiguous Misa category was applied');
  await db.prepare('DELETE FROM categories WHERE id = ?').bind(`misa-ambiguous-category-${suffix}`).run();

  // Arrange: persist a contradictory code-to-category mapping.
  await db.prepare(`UPDATE external_category_mappings SET category_id = ?
    WHERE provider = 'xlsx:misa' AND external_id = 'nhh000001'`).bind(priorCategoryId).run();
  const conflictingSnapshot = await misaCatalogSnapshot(db, mapped.products);
  // Act: attempt apply against the conflicting mapping.
  let conflictRejected = false;
  try { await applyMisaReconciliation(db, mapped.products, conflictingSnapshot); }
  catch (error) { conflictRejected = String(error).includes('Conflicting existing Misa category mapping'); }
  // Assert: category mapping conflicts block apply.
  check(conflictRejected, 'conflicting Misa category mapping was applied');
  await db.prepare(`DELETE FROM external_category_mappings WHERE provider = 'xlsx:misa' AND external_id = 'nhh000001'`)
    .run();
  const variant = await db.prepare('SELECT id, name, custom_name, description, attributes_json, price_minor FROM product_variants WHERE id = ?')
    .bind(variantId).first<{ id: string; name: string; custom_name: string; description: string; attributes_json: string; price_minor: number }>();
  check(variant?.id === variantId && variant.name === 'Misa authoritative name - S' &&
    variant.custom_name === 'Editorial size' && variant.description === 'Variant editorial copy' &&
    variant.attributes_json === '{"size":"XL"}' && variant.price_minor === 100,
  'Misa variant ownership failed');
  const settings = await db.prepare('SELECT seo_title, is_hidden FROM website_product_settings WHERE product_id = ?')
    .bind(productId).first<{ seo_title: string; is_hidden: number }>();
  check(settings?.seo_title === 'Website title' && settings.is_hidden === 1, 'Misa apply changed website settings');
  check(!!await db.prepare('SELECT 1 FROM external_product_mappings WHERE provider = ? AND external_id = ? AND product_id = ?')
    .bind('xlsx:misa', parentCode.toLowerCase(), productId).first(), 'Misa identity mapping not written');
  check(!!await db.prepare('SELECT 1 FROM product_images WHERE product_id = ? AND source_url = ?')
    .bind(productId, 'https://images.misa.vn/synthetic.jpg').first(), 'validated Misa image not written');
  check(!!await db.prepare('SELECT 1 FROM product_images WHERE product_id = ? AND source_url = ?')
    .bind(productId, 'https://images.misa.vn/child.jpg').first(), 'child Misa image not written');
  const parentImage = await db.prepare('SELECT id FROM product_images WHERE product_id = ? AND source_url = ?')
    .bind(productId, 'https://images.misa.vn/synthetic.jpg').first<{ id: string }>();
  const childImage = await db.prepare('SELECT id FROM product_images WHERE product_id = ? AND source_url = ?')
    .bind(productId, 'https://images.misa.vn/child.jpg').first<{ id: string }>();
  check(parentImage && childImage, 'Misa image IDs missing before reorder regression');
  await db.prepare('UPDATE product_images SET position = CASE WHEN id = ? THEN 0 ELSE 1 END WHERE product_id = ?')
    .bind(childImage.id, productId).run();
  await db.prepare('UPDATE xlsx_product_images SET position = CASE WHEN image_id = ? THEN 0 ELSE 1 END WHERE product_id = ?')
    .bind(childImage.id, productId).run();
  const reorderedPreview = await previewMisaReconciliation(db, [parent, child]);
  check(reorderedPreview.products[0]?.fields.find(field => field.field === 'images')?.status === 'updated',
    'Misa preview missed image order change');
  await applyMisaReconciliation(db, mapped.products, reorderedPreview.catalogSnapshot);
  const orderedMisaImages = await db.prepare(`SELECT i.id, i.source_url, i.position, x.position AS owned_position
    FROM product_images i JOIN xlsx_product_images x ON x.image_id = i.id
    WHERE i.product_id = ? AND x.product_id = ? ORDER BY i.position`).bind(productId, productId)
    .all<{ id: string; source_url: string; position: number; owned_position: number }>();
  check(orderedMisaImages.results.map(image => image.source_url).join(',') ===
    'https://images.misa.vn/synthetic.jpg,https://images.misa.vn/child.jpg' &&
    orderedMisaImages.results.map(image => image.owned_position).join(',') === '0,1' &&
    orderedMisaImages.results.find(image => image.source_url === 'https://images.misa.vn/synthetic.jpg')?.id === parentImage.id &&
    orderedMisaImages.results.find(image => image.source_url === 'https://images.misa.vn/child.jpg')?.id === childImage.id,
  'Misa apply did not restore parent/child order or preserve image IDs');
  check(!await db.prepare('SELECT 1 FROM product_images WHERE id = ?').bind(oldImageId).first(), 'obsolete unreferenced XLSX image retained');
  check(!!await db.prepare('SELECT 1 FROM product_images WHERE id = ?').bind(assignedOldImageId).first(), 'variant-assigned image was deleted');
  check(!!await db.prepare('SELECT 1 FROM xlsx_product_images WHERE product_id = ? AND image_id = ?')
    .bind(otherProductId, assignedOldImageId).first(), 'other ownership link was deleted');
  const emptyParent = Array(29).fill(null);
  Object.assign(emptyParent, { 0: parentCode, 6: 'Misa authoritative name', 9: 250000, 11: 'Misa brand' });
  const emptyChild = Array(29).fill(null);
  Object.assign(emptyChild, { 0: childCode, 1: parentCode, 6: 'Misa authoritative name - S', 9: 250000 });
  const emptyMapped = mapMisaProducts(validateMisaRows([emptyParent, emptyChild]).records).products;
  await applyMisaReconciliation(db, emptyMapped, await misaCatalogSnapshot(db, emptyMapped));
  check(!!await db.prepare('SELECT 1 FROM xlsx_product_images WHERE product_id = ? AND source_url LIKE ?')
    .bind(productId, 'https://images.misa.vn/%').first(), 'empty Misa input removed source-owned image links');
  check(!!await db.prepare('SELECT 1 FROM product_images WHERE product_id = ? AND source_url = ?')
    .bind(productId, 'https://images.misa.vn/synthetic.jpg').first(), 'empty Misa input removed existing Misa image');
  check(!!await db.prepare('SELECT 1 FROM product_images WHERE id = ?').bind(assignedOldImageId).first(),
    'empty Misa input removed variant-assigned image');
  check(!!await db.prepare('SELECT 1 FROM products WHERE id = ?').bind(staleId).first(), 'stale record was silently deleted');
}

export default {
  async fetch(_request: Request, { DB: db }: { DB: D1Database }): Promise<Response> {
    try {
      const row = {
        'Loại hàng': 'Hàng hóa', 'Mã hàng': 'DEMO-M', 'Tên hàng': 'Example',
        'Nhóm hàng(3 Cấp)': 'Category', 'Thương hiệu': 'Brand', 'Giá bán': '100',
        'Đang kinh doanh': true, 'Được bán trực tiếp': true,
        'Hình ảnh (url1,url2...)': 'https://cdn-images.kiotviet.vn/example.jpg', 'Thuộc tính': 'SIZE: M',
      };
      const rows = [row, { ...row, 'Mã hàng': 'DEMO-L', 'Thuộc tính': 'SIZE: L' },
        { ...row, 'Mã hàng': 'OTHER', 'Thuộc tính': '' }];
      const digest = (await validateXlsxInput(rows)).digest;
      const snapshot = async (input: unknown) => (await previewXlsxImport(db, input)).catalogSnapshot;
      const created = await applyXlsxImport(db, rows, digest, await snapshot(rows));
      check(created.created === 2 && created.updated === 0, 'create counts');
      const mappings = await db.prepare('SELECT sku, product_id, variant_id FROM xlsx_variant_mappings ORDER BY sku').all<{ sku: string; product_id: string; variant_id: string }>();
      check(mappings.results.length === 3 && mappings.results[0].product_id === mappings.results[1].product_id, 'grouping');
      const productId = mappings.results[0].product_id;
      const baseline = await snapshot(rows);
      check(baseline === await snapshot(rows), 'unchanged snapshot differs');
      await db.prepare('UPDATE product_variants SET is_active = 1 - is_active WHERE id = ?').bind(mappings.results[0].variant_id).run();
      check(baseline !== await snapshot(rows), 'variant change did not invalidate snapshot');
      await db.prepare('UPDATE product_variants SET is_active = 1 - is_active WHERE id = ?').bind(mappings.results[0].variant_id).run();
      check(baseline === await snapshot(rows), 'restored variant changed snapshot');
      await db.prepare("INSERT INTO website_product_settings (product_id, seo_title, is_hidden, created_at, updated_at) VALUES (?, 'Owner', 1, 'now', 'now')").bind(productId).run();
      await db.prepare("UPDATE product_images SET r2_key = 'keep' WHERE product_id = ?").bind(productId).run();
      // Arrange: editorial names on both an imported product and one variant.
      await db.prepare("UPDATE products SET custom_name = 'Owner product' WHERE id = ?").bind(productId).run();
      await db.prepare("UPDATE product_variants SET custom_name = 'Owner variant' WHERE id = ?").bind(mappings.results[0].variant_id).run();
      const beforeDescription = await previewXlsxImport(db, rows);
      await db.prepare('UPDATE product_variants SET description = ? WHERE id = ?').bind('Editorial variant', mappings.results[0].variant_id).run();
      let descriptionStale = false;
      try { await applyXlsxImport(db, rows, beforeDescription.digest, beforeDescription.catalogSnapshot); } catch (error) { descriptionStale = String(error).includes('stale'); }
      check(descriptionStale, 'variant description change accepted stale preview');
      const replay = await applyXlsxImport(db, rows, digest, await snapshot(rows));
      check(replay.updated === 2 && replay.created === 0, 'replay counts');
      // Assert: reimport preserves overrides without changing provider names.
      const customNames = await db.prepare('SELECT p.name AS product_name, p.custom_name AS product_custom, v.custom_name AS variant_custom FROM products p JOIN product_variants v ON v.product_id = p.id WHERE p.id = ? AND v.id = ?')
        .bind(productId, mappings.results[0].variant_id).first<{ product_name: string; product_custom: string | null; variant_custom: string | null }>();
      check(customNames?.product_name === 'Example' && customNames.product_custom === 'Owner product' && customNames.variant_custom === 'Owner variant', 'reimport must preserve custom names');
      const editorialVariant = await db.prepare('SELECT description FROM product_variants WHERE id = ?').bind(mappings.results[0].variant_id).first<{ description: string | null }>();
      check(editorialVariant?.description === 'Editorial variant', 'reimport changed variant description');
      const again = await db.prepare('SELECT sku, product_id, variant_id FROM xlsx_variant_mappings ORDER BY sku').all();
      check(JSON.stringify(mappings.results) === JSON.stringify(again.results), 'identity changed');
      const image = await db.prepare('SELECT COUNT(*) AS count, MIN(r2_key) AS r2 FROM product_images WHERE product_id = ?').bind(productId).first<{ count: number; r2: string }>();
      check(image?.count === 1 && image.r2 === 'keep', 'image replay');
      const assignedImage = await db.prepare('SELECT id FROM product_images WHERE product_id = ?').bind(productId).first<{ id: string }>();
      check(assignedImage, 'image to assign missing');
      const beforeAssignment = await previewXlsxImport(db, rows);
      await db.prepare('INSERT INTO product_variant_images (variant_id, image_id, position) VALUES (?, ?, ?)').bind(mappings.results[0].variant_id, assignedImage.id, 0).run();
      let assignmentStale = false;
      try { await applyXlsxImport(db, rows, beforeAssignment.digest, beforeAssignment.catalogSnapshot); } catch (error) { assignmentStale = String(error).includes('stale'); }
      check(assignmentStale, 'variant image assignment accepted stale preview');
      const assignedSnapshot = await snapshot(rows);
      await db.prepare('UPDATE product_variant_images SET position = 1 WHERE variant_id = ? AND image_id = ?').bind(mappings.results[0].variant_id, assignedImage.id).run();
      check(assignedSnapshot !== await snapshot(rows), 'variant image order did not invalidate snapshot');
      const settings = await db.prepare('SELECT seo_title, is_hidden FROM website_product_settings WHERE product_id = ?').bind(productId).first<{ seo_title: string; is_hidden: number }>();
      check(settings?.seo_title === 'Owner' && settings.is_hidden === 1, 'website settings changed');
      const editorialUrl = 'https://cdn-images.kiotviet.vn/editorial.jpg';
      const newUrl = 'https://cdn-images.kiotviet.vn/replacement.jpg';
      await db.prepare("INSERT INTO product_images (id, product_id, source_url, position, alt_text, created_at, updated_at) VALUES ('editorial-image', ?, ?, 42, 'Editorial', 'now', 'now')").bind(productId, editorialUrl).run();
      const imageRows = [{ ...row, 'Hình ảnh (url1,url2...)': `${newUrl},${editorialUrl}` }];
      await applyXlsxImport(db, imageRows, (await validateXlsxInput(imageRows)).digest, await snapshot(imageRows));
      const images = await db.prepare('SELECT id, source_url, position, alt_text FROM product_images WHERE product_id = ? ORDER BY id').bind(productId).all<{ id: string; source_url: string; position: number; alt_text: string | null }>();
      check(images.results.length === 3 && images.results.some(item => item.id === assignedImage.id) && images.results.some(item => item.id === 'editorial-image' && item.position === 42 && item.alt_text === 'Editorial'), 'replacement removed assigned image or changed editorial image');
      check(!!await db.prepare('SELECT 1 FROM product_variant_images WHERE variant_id = ? AND image_id = ? AND position = 1').bind(mappings.results[0].variant_id, assignedImage.id).first(), 'reimport removed variant image assignment');
      check(!await db.prepare('SELECT 1 FROM xlsx_product_images WHERE product_id = ? AND image_id = ?').bind(productId, assignedImage.id).first(), 'omitted image retained XLSX ownership');
      await db.prepare('UPDATE product_images SET position = CASE WHEN source_url = ? THEN 0 WHEN source_url = ? THEN 1 ELSE 2 END WHERE product_id = ?').bind(newUrl, editorialUrl, productId).run();
      const reversed = [{ ...row, 'Hình ảnh (url1,url2...)': `${editorialUrl},${newUrl}` }];
      await applyXlsxImport(db, reversed, (await validateXlsxInput(reversed)).digest, await snapshot(reversed));
      const reorderedImages = await db.prepare('SELECT source_url, position FROM product_images WHERE product_id = ? ORDER BY position').bind(productId).all<{ source_url: string; position: number }>();
      check(reorderedImages.results[0]?.source_url === newUrl && reorderedImages.results[1]?.source_url === editorialUrl, 'reimport changed manual image order');
      const ownership = await db.prepare('SELECT source_url, position, created_by_xlsx FROM xlsx_product_images WHERE product_id = ? ORDER BY position').bind(productId).all<{ source_url: string; position: number; created_by_xlsx: number }>();
      check(ownership.results.length === 2 && ownership.results[0].source_url === editorialUrl && ownership.results[0].created_by_xlsx === 0 && ownership.results[1].source_url === newUrl && ownership.results[1].created_by_xlsx === 1, 'image reorder or ownership incorrect');
      const extraUrl = 'https://cdn-images.kiotviet.vn/extra.jpg';
      const withExtra = [{ ...row, 'Hình ảnh (url1,url2...)': `${editorialUrl},${extraUrl},${newUrl}` }];
      await applyXlsxImport(db, withExtra, (await validateXlsxInput(withExtra)).digest, await snapshot(withExtra));
      const extraImage = await db.prepare('SELECT position FROM product_images WHERE product_id = ? AND source_url = ?').bind(productId, extraUrl).first<{ position: number }>();
      check(extraImage?.position === 3, 'new image not appended after existing images');
      const onlyNew = [{ ...row, 'Hình ảnh (url1,url2...)': newUrl }];
      await applyXlsxImport(db, onlyNew, (await validateXlsxInput(onlyNew)).digest, await snapshot(onlyNew));
      check(!!await db.prepare("SELECT id FROM product_images WHERE id = 'editorial-image' AND position = 1").first(), 'removed editorial image');
      const inactiveSubset = [{ ...row, 'Đang kinh doanh': false }];
      await applyXlsxImport(db, inactiveSubset, (await validateXlsxInput(inactiveSubset)).digest, await snapshot(inactiveSubset));
      const productStatus = await db.prepare('SELECT is_active FROM products WHERE id = ?').bind(productId).first<{ is_active: number }>();
      check(productStatus?.is_active === 1, 'partial inactive variant hid active product');
      const subset = [rows[0]];
      await applyXlsxImport(db, subset, (await validateXlsxInput(subset)).digest, await snapshot(subset));
      const active = await db.prepare('SELECT COUNT(*) AS count FROM product_variants WHERE is_active = 1').first<{ count: number }>();
      check(active?.count === 3, 'absent variant deactivated');
      for (const [input, hash] of [[subset, digest], [[{ ...row, 'Giá bán': -1 }], (await validateXlsxInput([{ ...row, 'Giá bán': -1 }])).digest]] as const) {
        let failed = false;
        try { await applyXlsxImport(db, input, hash, await snapshot(input)); } catch { failed = true; }
        check(failed, 'invalid or stale input accepted');
      }
      const conflict = [{ ...row, 'Mã hàng': 'DEMO-M', 'Thuộc tính': '' }];
      let failed = false;
      try { await applyXlsxImport(db, conflict, (await validateXlsxInput(conflict)).digest, await snapshot(conflict)); } catch { failed = true; }
      check(failed, 'reassignment accepted');
      const groupedToStandalone = [{ ...row, 'Mã hàng': 'DEMO', 'Thuộc tính': '' }];
      const standaloneToGrouped = [{ ...row, 'Mã hàng': 'OTHER-M', 'Thuộc tính': 'SIZE: M' }];
      const categoryChange = [{ ...row, 'Nhóm hàng(3 Cấp)': 'Different' }];
      await db.prepare("INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES ('editorial', 'Editorial', 'editorial', 'now', 'now')").run();
      await db.prepare("INSERT INTO product_category (product_id, category_id) VALUES (?, 'editorial')").bind(productId).run();
      for (const input of [groupedToStandalone, standaloneToGrouped, categoryChange]) {
        let rejected = false;
        try { await applyXlsxImport(db, input, (await validateXlsxInput(input)).digest, await snapshot(input)); } catch { rejected = true; }
        check(rejected, 'ambiguous model or category change accepted');
      }
      const links = await db.prepare('SELECT category_id FROM product_category WHERE product_id = ?').bind(productId).all();
      check(links.results.length === 2 && links.results.some(link => link.category_id === 'editorial'), 'category relationships changed');
      const stale = await snapshot(subset);
      await db.prepare("UPDATE products SET name = 'Changed' WHERE id = ?").bind(productId).run();
      let staleRejected = false;
      try { await applyXlsxImport(db, subset, (await validateXlsxInput(subset)).digest, stale); } catch (error) { staleRejected = String(error).includes('stale'); }
      check(staleRejected, 'changed product accepted stale preview');
      const unaffected = await snapshot(subset);
      const other = [rows[2]];
      await applyXlsxImport(db, other, (await validateXlsxInput(other)).digest, await snapshot(other));
      check(unaffected === await snapshot(subset), 'unrelated import invalidated snapshot');
      const staleAfterImport = await snapshot(subset);
      await applyXlsxImport(db, subset, (await validateXlsxInput(subset)).digest, await snapshot(subset));
      staleRejected = false;
      try { await applyXlsxImport(db, subset, (await validateXlsxInput(subset)).digest, staleAfterImport); } catch (error) { staleRejected = String(error).includes('stale'); }
      check(staleRejected, 'intervening import accepted stale preview');
      await db.prepare("INSERT INTO products (id, slug, name, created_at, updated_at) VALUES ('legacy', 'legacy', 'Legacy', 'now', 'now')").run();
      await db.prepare("INSERT INTO external_product_mappings (id, provider, external_id, product_id, created_at, updated_at) VALUES ('legacy-map', 'xlsx:kiotviet', 'legacy', 'legacy', 'now', 'now')").run();
      const legacy = [{ ...row, 'Mã hàng': 'LEGACY-M' }];
      let legacyRejected = false;
      try { await applyXlsxImport(db, legacy, (await validateXlsxInput(legacy)).digest, await snapshot(legacy)); } catch { legacyRejected = true; }
      check(legacyRejected, 'mapping with unknown grouping accepted');
      const count = await db.prepare('SELECT COUNT(*) AS count FROM products').first<{ count: number }>();
      check(count?.count === 3, 'failed import mutated catalog');
      const externalProduct = [{ ...row, 'Mã hàng': 'EXTERNAL-M' }];
      const beforeExternal = await snapshot(externalProduct);
      await db.prepare("INSERT INTO products (id, sku, slug, name, created_at, updated_at) VALUES ('outside', ' external ', 'outside', 'Outside', 'now', 'now')").run();
      check(beforeExternal !== await snapshot(externalProduct), 'external product collision did not invalidate snapshot');
      const externalVariant = [{ ...row, 'Mã hàng': 'VARIANT-M' }];
      const beforeVariant = await snapshot(externalVariant);
      await db.prepare("INSERT INTO product_variants (id, product_id, sku, name) VALUES ('outside-variant', 'outside', ' VaRiAnT-m ', 'Outside variant')").run();
      check(beforeVariant !== await snapshot(externalVariant), 'external variant collision did not invalidate snapshot');
      for (const [input, staleSnapshot] of [[externalProduct, beforeExternal], [externalVariant, beforeVariant]] as const) {
        const preview = await previewXlsxImport(db, input);
        check(preview.errors.some(error => error.column === 'Mã hàng'), 'external SKU collision missing from preview');
        const hash = (await validateXlsxInput(input)).digest;
        for (const token of [staleSnapshot, preview.catalogSnapshot]) {
          let rejected = false;
          try { await applyXlsxImport(db, input, hash, token); } catch { rejected = true; }
          check(rejected, 'external SKU collision accepted');
        }
      }
      const after = await db.prepare('SELECT COUNT(*) AS count FROM products').first<{ count: number }>();
      const variantsAfter = await db.prepare('SELECT COUNT(*) AS count FROM product_variants').first<{ count: number }>();
      check(after?.count === 4 && variantsAfter?.count === 4, 'collision import mutated catalog');
      await testSyntheticWorkbook(db);
      await testSlugs(db);
      await testMisaReconciliation(db);
      return Response.json({ ok: true });
    } catch (error) {
      return Response.json({ error: String(error) }, { status: 500 });
    }
  },
};
