import { MISA_CATEGORY_MAPPINGS, normalizeXlsxKey, type MisaProduct, type MisaVariant } from './xlsx-rows.ts';
import { allocateSlug } from './slugs.ts';
import { misaImageUrl } from './image-url.ts';
import { logServerError } from './safe-log.ts';

export const MISA_PROVIDER = 'xlsx:misa';
export const LEGACY_KIOTVIET_PROVIDER = 'xlsx:kiotviet';

export class MisaImportConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MisaImportConflictError';
  }
}

export class MisaInvalidImageUrlError extends Error {
  constructor() {
    super('Invalid Misa image URL');
    this.name = 'MisaInvalidImageUrlError';
  }
}

export class MisaApplyLimitError extends Error {
  constructor() {
    super('Misa import exceeds apply limits');
    this.name = 'MisaApplyLimitError';
  }
}

const MAX_MISA_GROUPS = 100;
const MAX_MISA_ROWS = 400;
const MAX_MISA_IMAGES = 1000;

function displayMisaBrandName(value: string): string {
  const normalized = value.normalize('NFC').trim();
  return normalized.toLocaleUpperCase('vi') === 'THÍCH MẶC ĐẸP' ? 'Thích Mặc Đẹp' : normalized;
}

export interface ExistingMisaProduct {
  id: string;
  sku: string | null;
  slug: string;
  customName: string | null;
  shortDescription: string | null;
  description: string | null;
  mappingCode?: string | null;
  identityAliases?: string[];
  sourceOwned?: boolean;
  name?: string | null;
  brandName?: string | null;
  priceMinor?: number | null;
}

export interface ExistingMisaVariant {
  id: string;
  productId: string;
  sku: string | null;
  customName: string | null;
  description: string | null;
  mappingCode?: string | null;
  name?: string | null;
  attributesJson?: string | null;
  priceMinor?: number | null;
}

export interface ExistingMisaCategory {
  id: string;
  name: string;
  slug: string;
}

export interface MisaCategoryDecision {
  code: string;
  name: string;
  existing: ExistingMisaCategory | null;
  id: string | null;
  slug: string | null;
}

export function planMisaCategoryAssignment(categoryId: string | null): {
  categoryId: string | null;
  replaceExistingLinks: true;
  ownershipNote: string;
} {
  return {
    categoryId,
    replaceExistingLinks: true,
    ownershipNote: 'Existing product-category links have no ownership provenance; Misa apply replaces links for imported products only.',
  };
}

/** Resolve the fixed Misa taxonomy against the complete category universe. */
export function planMisaCategories(
  existingCategories: readonly ExistingMisaCategory[],
  existingMappings: readonly { code: string; categoryId: string }[] = [],
): MisaCategoryDecision[] {
  const seenCodes = new Set<string>();
  return MISA_CATEGORY_MAPPINGS.map(([code, name]) => {
    const normalizedCode = normalizeXlsxKey(code);
    if (seenCodes.has(normalizedCode)) throw new MisaImportConflictError(`Conflicting Misa category code "${code}"`);
    seenCodes.add(normalizedCode);
    const matches = existingCategories.filter(category =>
      normalizeXlsxKey(category.name) === normalizeXlsxKey(name));
    if (matches.length > 1) throw new MisaImportConflictError(`Ambiguous existing Misa category name "${name}"`);
    const existing = matches[0] ?? null;
    const mapped = existingMappings.filter(mapping => normalizeXlsxKey(mapping.code) === normalizedCode);
    if (mapped.some(mapping => mapping.categoryId !== existing?.id)) {
      throw new MisaImportConflictError(`Conflicting existing Misa category mapping "${code}"`);
    }
    return { code, name, existing, id: existing?.id ?? null, slug: existing?.slug ?? null };
  });
}

export interface MisaProductDecision {
  source: MisaProduct;
  existing: ExistingMisaProduct | null;
  identity: string;
  preserved: { id: string | null; slug: string | null; customName: string | null; shortDescription: string | null; description: string | null };
  sourceValues: { sku: string; name: string; brandName: string | null; description: string; priceMinor: number | null };
  variants: Array<{
    sourceSku: string;
    existing: ExistingMisaVariant | null;
    preserved: { id: string | null; customName: string | null; description: string | null };
  }>;
}

function decisionSourceVariants(decision: MisaProductDecision): readonly MisaVariant[] {
  return decision.source.variants.length
    ? decision.source.variants
    : [{
      row: decision.source.parent.row,
      sku: decision.source.parent.code,
      name: decision.source.parent.name,
      size: null,
    }];
}

export interface MisaStaleCandidate {
  productId: string;
  sku: string | null;
  reason: 'excluded-from-misa' | 'absent-from-authoritative-input';
  action: 'manual-review';
}

/**
 * Build a deterministic reconciliation plan without mutating the catalog.
 * A Misa code mapping wins; SKU fallback is only used when unique. Conflicting
 * mappings fail closed. Website settings are intentionally not part of writes.
 */
export function planMisaReconciliation(
  incoming: readonly MisaProduct[],
  existingProducts: readonly ExistingMisaProduct[],
  existingVariants: readonly ExistingMisaVariant[],
  excludedCodes: readonly string[] = [],
): { products: MisaProductDecision[]; staleCandidates: MisaStaleCandidate[] } {
  const incomingKeys = new Set(incoming.map(product => normalizeXlsxKey(product.key)));
  const incomingVariantKeys = new Set(incoming.flatMap(product =>
    (product.variants.length ? product.variants.map(variant => variant.sku) : [product.parent.code]).map(normalizeXlsxKey)));
  const productIndex = uniqueIndex(existingProducts, row => [row.mappingCode, row.sku, ...(row.identityAliases ?? [])], 'product', incomingKeys);
  const variantIndex = uniqueIndex(existingVariants, row => [row.mappingCode, row.sku], 'variant', incomingVariantKeys);
  const decisions: MisaProductDecision[] = [];
  const matchedIds = new Set<string>();
  for (const source of incoming) {
    const identity = normalizeXlsxKey(source.key);
    const existing = productIndex.get(identity) ?? null;
    if (existing?.sourceOwned === false && normalizeXlsxKey(existing.sku ?? '') === identity) {
      throw new MisaImportConflictError('Misa SKU matches an unowned product');
    }
    if (existing && matchedIds.has(existing.id)) throw new MisaImportConflictError('Ambiguous Misa product identity');
    if (existing) matchedIds.add(existing.id);
    decisions.push({
      source,
      existing,
      identity,
      preserved: {
        id: existing?.id ?? null,
        slug: existing?.slug ?? null,
        customName: existing?.customName ?? null,
        shortDescription: existing?.shortDescription ?? null,
        description: existing?.description ?? null,
      },
      sourceValues: {
        sku: source.parent.code,
        name: source.parent.name,
        brandName: source.parent.brand ? displayMisaBrandName(source.parent.brand) : null,
        description: source.parent.description,
        priceMinor: source.parent.price,
      },
      variants: (source.variants.length ? source.variants : [{
        row: source.parent.row, sku: source.parent.code, name: source.parent.name, size: null,
      }]).map(variant => {
        const match = variantIndex.get(normalizeXlsxKey(variant.sku)) ?? null;
        if (match && (!existing || match.productId !== existing.id)) throw new MisaImportConflictError('Misa variant maps to a different product');
        return {
          sourceSku: variant.sku,
          existing: match,
          preserved: { id: match?.id ?? null, customName: match?.customName ?? null, description: match?.description ?? null },
        };
      }),
    });
  }
  const excluded = new Set(excludedCodes.map(normalizeXlsxKey));
  const staleCandidates = existingProducts
    .filter(product => product.sourceOwned !== false && (product.mappingCode ?? product.sku) && !matchedIds.has(product.id))
    .map(product => {
      const code = normalizeXlsxKey(product.mappingCode ?? product.sku ?? '');
      return {
        productId: product.id,
        sku: product.sku,
        reason: excluded.has(code) ? 'excluded-from-misa' as const : 'absent-from-authoritative-input' as const,
        action: 'manual-review' as const,
      };
    });
  // Duplicate incoming identity must never choose one row or existing entity.
  if (incomingKeys.size !== incoming.length) throw new MisaImportConflictError('Duplicate Misa product identity');
  return { products: decisions, staleCandidates };
}

function uniqueIndex<T extends { id: string }>(
  rows: readonly T[],
  identityOf: (row: T) => readonly (string | null | undefined)[],
  kind: string,
  relevantKeys: ReadonlySet<string>,
): Map<string, T> {
  const result = new Map<string, T>();
  for (const row of rows) {
    for (const raw of identityOf(row)) {
      if (!raw) continue;
      const key = normalizeXlsxKey(raw);
      if (!relevantKeys.has(key)) continue;
      const prior = result.get(key);
       if (prior && prior.id !== row.id) throw new MisaImportConflictError(`Ambiguous Misa ${kind} identity`);
      result.set(key, row);
    }
  }
  return result;
}

export interface MisaApplyResult {
  created: number;
  updated: number;
  staleCandidates: MisaStaleCandidate[];
}

/** Snapshot all Misa/legacy-owned records and editorial fields the apply preserves. */
export async function misaCatalogSnapshot(db: D1Database, products: readonly MisaProduct[]): Promise<string> {
  const records = await db.prepare(`
    SELECT json_object(
      'products', (SELECT json_group_array(value) FROM (
        SELECT json_array(p.id, p.sku, p.slug, p.name, p.custom_name, p.short_description, p.description,
          p.brand_name, p.price_minor, p.is_active, m.provider, m.external_id)
        AS value FROM products p LEFT JOIN external_product_mappings m ON m.product_id = p.id
        WHERE m.provider IN (?, ?) OR EXISTS (
          SELECT 1 FROM external_product_mappings own WHERE own.product_id = p.id AND own.provider IN (?, ?))
        ORDER BY value)),
      'identityCandidates', (SELECT json_group_array(value) FROM (
        SELECT json_array(p.id, p.sku, m.provider, m.external_id) AS value
        FROM products p LEFT JOIN external_product_mappings m ON m.product_id = p.id
        ORDER BY value)),
      'variantIdentityCandidates', (SELECT json_group_array(value) FROM (
        SELECT json_array(v.id, v.product_id, v.sku, m.sku) AS value
        FROM product_variants v LEFT JOIN xlsx_variant_mappings m ON m.variant_id = v.id
        ORDER BY value)),
      'variants', (SELECT json_group_array(value) FROM (
        SELECT json_array(v.id, v.product_id, v.sku, v.name, v.custom_name, v.description, v.attributes_json, v.price_minor, v.is_active)
        AS value FROM product_variants v WHERE v.product_id IN (
          SELECT product_id FROM external_product_mappings WHERE provider IN (?, ?)) ORDER BY value)),
      'settings', (SELECT json_group_array(value) FROM (
        SELECT json_array(w.product_id, w.seo_title, w.seo_description, w.marketing_description, w.is_featured, w.display_order, w.is_hidden)
        AS value FROM website_product_settings w WHERE w.product_id IN (
          SELECT product_id FROM external_product_mappings WHERE provider IN (?, ?)) ORDER BY value)),
       'images', (SELECT json_group_array(value) FROM (
         SELECT json_array(i.id, i.product_id, i.source_url, i.r2_key, i.alt_text, i.position)
         AS value FROM product_images i WHERE i.product_id IN (
           SELECT product_id FROM external_product_mappings WHERE provider IN (?, ?)) ORDER BY value)),
       'imageOwnership', (SELECT json_group_array(value) FROM (
         SELECT json_array(x.product_id, x.source_url, x.image_id, x.position, x.created_by_xlsx)
          AS value FROM xlsx_product_images x WHERE x.product_id IN (
            SELECT product_id FROM external_product_mappings WHERE provider IN (?, ?)) OR x.image_id IN (
            SELECT i.id FROM product_images i WHERE i.product_id IN (
              SELECT product_id FROM external_product_mappings WHERE provider IN (?, ?))) ORDER BY value)),
       'variantImageAssignments', (SELECT json_group_array(value) FROM (
          SELECT json_array(a.variant_id, a.image_id, a.position) AS value
          FROM product_variant_images a WHERE a.variant_id IN (
            SELECT v.id FROM product_variants v WHERE v.product_id IN (
              SELECT product_id FROM external_product_mappings WHERE provider IN (?, ?))) ORDER BY value)),
       'categories', (SELECT json_group_array(value) FROM (
         SELECT json_array(id, name, slug, parent_id, is_active) AS value FROM categories ORDER BY value)),
       'misaCategoryMappings', (SELECT json_group_array(value) FROM (
         SELECT json_array(external_id, category_id) AS value FROM external_category_mappings
         WHERE provider = ? ORDER BY value)),
       'misaProductCategories', (SELECT json_group_array(value) FROM (
         SELECT json_array(pc.product_id, pc.category_id) AS value FROM product_category pc
         WHERE pc.product_id IN (SELECT product_id FROM external_product_mappings
           WHERE provider IN (?, ?)) ORDER BY value))
      ) AS snapshot`)
    .bind(MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER, MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER,
      MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER, MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER,
       MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER, MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER,
         MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER, MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER, MISA_PROVIDER,
         MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER).first<{ snapshot: string }>();
  const source = JSON.stringify(products);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([records?.snapshot ?? '{}', source])));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Load the same complete identity universe for preview and confirmed apply. */
export async function loadMisaCatalogState(db: D1Database): Promise<{
  products: ExistingMisaProduct[];
  variants: ExistingMisaVariant[];
  categories: ExistingMisaCategory[];
  categoryMappings: Array<{ code: string; categoryId: string }>;
}> {
  const products = (await db.prepare(`SELECT p.id, p.sku, p.slug, p.custom_name AS customName,
    p.short_description AS shortDescription, p.description, p.name, p.brand_name AS brandName,
    p.price_minor AS priceMinor FROM products p`)
    .all<ExistingMisaProduct>()).results;
  const mappings = (await db.prepare(`SELECT product_id, external_id, provider
    FROM external_product_mappings WHERE provider IN (?, ?)`)
    .bind(MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER)
    .all<{ product_id: string; external_id: string; provider: string }>()).results;
  const withIdentity = products.map(product => {
    const ownedMappings = mappings.filter(mapping => mapping.product_id === product.id);
    return {
      ...product,
      mappingCode: ownedMappings.find(mapping => mapping.provider === MISA_PROVIDER)?.external_id ?? null,
      identityAliases: ownedMappings.map(mapping => mapping.external_id),
      sourceOwned: ownedMappings.length > 0,
    };
  });
  const variants = (await db.prepare(`SELECT v.id, v.product_id AS productId, v.sku,
    v.custom_name AS customName, v.description, v.name, v.attributes_json AS attributesJson,
    v.price_minor AS priceMinor, m.sku AS mappingCode
    FROM product_variants v LEFT JOIN xlsx_variant_mappings m ON m.variant_id = v.id`)
    .all<ExistingMisaVariant>()).results;
  const categories = (await db.prepare('SELECT id, name, slug FROM categories ORDER BY id')
    .all<ExistingMisaCategory>()).results;
  const categoryMappings = (await db.prepare(`SELECT external_id AS code, category_id AS categoryId
    FROM external_category_mappings WHERE provider = ? ORDER BY external_id`).bind(MISA_PROVIDER)
    .all<{ code: string; categoryId: string }>()).results;
  return { products: withIdentity, variants, categories, categoryMappings };
}

/**
 * Confirmed Misa apply. Existing legacy KiotViet mappings are retained; a Misa
 * mapping is added only after a unique code/SKU match. Stale records are reported,
 * never deleted. Editorial fields and website settings are deliberately omitted
 * from UPDATE statements.
 */
export async function applyMisaReconciliation(
  db: D1Database,
  incoming: readonly MisaProduct[],
  expectedSnapshot: string,
  excludedCodes: readonly string[] = [],
): Promise<MisaApplyResult> {
  const rowCount = incoming.reduce((total, product) => total + 1 + product.variants.length, 0);
  const imageCount = new Set(incoming.flatMap(product => product.imageUrls.map(url => url.trim()))).size;
  if (incoming.length > MAX_MISA_GROUPS || rowCount > MAX_MISA_ROWS || imageCount > MAX_MISA_IMAGES) {
    throw new MisaApplyLimitError();
  }
  const validatedImages = new Map<string, string[]>();
  for (const product of incoming) {
    validatedImages.set(normalizeXlsxKey(product.key), [...new Set(product.imageUrls.map(value => {
      const valid = misaImageUrl(value);
      if (!valid) throw new MisaInvalidImageUrlError();
      return valid;
    }))]);
  }
  if (!/^[a-f0-9]{64}$/.test(expectedSnapshot) || await misaCatalogSnapshot(db, incoming) !== expectedSnapshot) {
    throw new MisaImportConflictError('Misa preview stale');
  }
  const state = await loadMisaCatalogState(db);
  const plan = planMisaReconciliation(incoming, state.products, state.variants, excludedCodes);
  const categoryPlan = planMisaCategories(state.categories, state.categoryMappings);
  const [mappingResult, ownershipResult] = await Promise.all([
    db.prepare('SELECT sku, product_id AS productId, variant_id AS variantId FROM xlsx_variant_mappings')
      .all<{ sku: string; productId: string; variantId: string }>(),
    db.prepare(`SELECT product_id AS productId, source_url AS sourceUrl, image_id AS imageId, created_by_xlsx AS createdByXlsx
      FROM xlsx_product_images`).all<{ productId: string; sourceUrl: string; imageId: string; createdByXlsx: number }>(),
  ]);
  const variantMappings = new Map(mappingResult.results.map(row => [row.sku, row]));
  const imageOwnership = new Map<string, Array<{ sourceUrl: string; imageId: string; createdByXlsx: number }>>();
  for (const row of ownershipResult.results) {
    const owned = imageOwnership.get(row.productId) ?? [];
    owned.push({ sourceUrl: row.sourceUrl, imageId: row.imageId, createdByXlsx: row.createdByXlsx });
    imageOwnership.set(row.productId, owned);
  }
  for (const decision of plan.products) {
    const variants = decisionSourceVariants(decision);
    for (const item of decision.variants) {
      const sourceVariant = variants.find(variant => normalizeXlsxKey(variant.sku) === normalizeXlsxKey(item.sourceSku));
      if (!sourceVariant) throw new MisaImportConflictError('Misa variant source mismatch');
      const mapped = variantMappings.get(normalizeXlsxKey(sourceVariant.sku));
      if (mapped && (!decision.existing || mapped.productId !== decision.existing.id ||
          !item.existing || mapped.variantId !== item.existing.id)) {
        throw new MisaImportConflictError('Misa variant maps to a different product');
      }
    }
  }
  const now = new Date().toISOString();
  const runId = crypto.randomUUID();
  try {
    await db.prepare("INSERT INTO sync_runs (id, provider, trigger_type, started_at, status) VALUES (?, ?, 'admin', ?, 'running')")
      .bind(runId, LEGACY_KIOTVIET_PROVIDER, now).run();
  } catch {
    throw new MisaImportConflictError('Unable to acquire Misa import lock');
  }
  try {
    const legacyLock = await db.prepare("SELECT id FROM sync_runs WHERE provider = ? AND status = 'running' LIMIT 1")
      .bind(MISA_PROVIDER).first<{ id: string }>();
    if (legacyLock) throw new MisaImportConflictError('Unable to acquire Misa import lock');
    // Recheck after taking the shared catalog lock to avoid applying a stale confirmation.
    if (await misaCatalogSnapshot(db, incoming) !== expectedSnapshot) {
      throw new MisaImportConflictError('Misa preview stale');
    }
    const usedSlugs = new Set((await db.prepare('SELECT slug FROM products').all<{ slug: string }>()).results.map(row => row.slug));
    const statements: D1PreparedStatement[] = [];
    const categoryIds = new Map<string, string>();
    const usedCategorySlugs = new Set(state.categories.map(category => category.slug));
    for (const category of categoryPlan) {
      const id = category.id ?? crypto.randomUUID();
      const slug = category.slug ?? allocateSlug(category.name, usedCategorySlugs);
      usedCategorySlugs.add(slug);
      categoryIds.set(normalizeXlsxKey(category.code), id);
      statements.push(category.existing
        ? db.prepare('UPDATE categories SET name = ?, updated_at = ?, last_synced_at = ? WHERE id = ?')
          .bind(category.name, now, now, id)
        : db.prepare(`INSERT INTO categories (id, name, slug, is_active, created_at, updated_at, last_synced_at)
            VALUES (?, ?, ?, 1, ?, ?, ?)`)
          .bind(id, category.name, slug, now, now, now));
      statements.push(db.prepare(`INSERT INTO external_category_mappings (id, provider, external_id, category_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(provider, external_id) DO UPDATE SET category_id = excluded.category_id, updated_at = excluded.updated_at`)
        .bind(crypto.randomUUID(), MISA_PROVIDER, normalizeXlsxKey(category.code), id, now, now));
    }
    let created = 0;
    let updated = 0;
    const seenIds = new Set<string>();
    for (const decision of plan.products) {
      const existing = decision.existing;
      const id = existing?.id ?? crypto.randomUUID();
      if (seenIds.has(id)) throw new MisaImportConflictError('Ambiguous Misa product identity');
      seenIds.add(id);
      const first = decision.source.parent;
      if (existing) {
        updated++;
        statements.push(db.prepare(`UPDATE products SET sku = ?, name = ?, brand_name = ?,
          is_active = 1, last_synced_at = ?, updated_at = ? WHERE id = ?`)
          .bind(decision.sourceValues.sku, decision.sourceValues.name, decision.sourceValues.brandName, now, now, id));
        statements.push(db.prepare(`INSERT INTO external_product_mappings (id, provider, external_id, product_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(provider, external_id) DO NOTHING`)
          .bind(crypto.randomUUID(), MISA_PROVIDER, decision.identity, id, now, now));
      } else {
        created++;
        const slug = allocateSlug(first.name, usedSlugs);
        usedSlugs.add(slug);
        statements.push(db.prepare(`INSERT INTO products (id, sku, slug, name, description, brand_name, price_minor, is_active, last_synced_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`)
          .bind(id, first.code, slug, first.name, first.description || null, decision.sourceValues.brandName,
            decision.sourceValues.priceMinor, now, now, now));
        statements.push(db.prepare(`INSERT INTO external_product_mappings (id, provider, external_id, product_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), MISA_PROVIDER, decision.identity, id, now, now));
      }
      const variants = decisionSourceVariants(decision);
      for (const item of decision.variants) {
        const variantId = item.existing?.id ?? crypto.randomUUID();
        const sourceVariant = variants.find(variant => normalizeXlsxKey(variant.sku) === normalizeXlsxKey(item.sourceSku));
        if (!sourceVariant) throw new MisaImportConflictError('Misa variant source mismatch');
        const attributes = sourceVariant.size === null ? null : JSON.stringify({ size: sourceVariant.size });
        if (item.existing) {
          statements.push(db.prepare(`UPDATE product_variants SET sku = ?, name = ?, is_active = 1
            WHERE id = ? AND product_id = ?`).bind(sourceVariant.sku, sourceVariant.name, variantId, id));
        } else {
          statements.push(db.prepare(`INSERT INTO product_variants (id, product_id, sku, name, attributes_json, price_minor, is_active)
            VALUES (?, ?, ?, ?, ?, ?, 1)`).bind(variantId, id, sourceVariant.sku, sourceVariant.name, attributes, first.price));
        }
        const key = normalizeXlsxKey(sourceVariant.sku);
        const mapped = variantMappings.get(key);
        if (mapped && (mapped.productId !== id || mapped.variantId !== variantId)) {
          throw new MisaImportConflictError('Misa variant maps to a different product');
        }
        statements.push(db.prepare(`INSERT INTO xlsx_variant_mappings (sku, product_id, variant_id) VALUES (?, ?, ?)
          ON CONFLICT(sku) DO NOTHING`).bind(key, id, variantId));
      }
      const categoryName = decision.source.parent.categoryName;
      const categoryCode = normalizeXlsxKey(decision.source.parent.categoryCode);
      const assignment = planMisaCategoryAssignment(categoryName ? categoryIds.get(categoryCode) ?? null : null);
      if (assignment.categoryId) {
        // Existing product-category links have no owner provenance. The approved Misa
        // migration treats imported catalog links as source-owned and replaces them.
        statements.push(db.prepare('DELETE FROM product_category WHERE product_id = ?').bind(id));
        statements.push(db.prepare('INSERT INTO product_category (product_id, category_id) VALUES (?, ?)')
          .bind(id, assignment.categoryId));
      }
      const imageUrls = validatedImages.get(decision.identity) ?? [];
      if (imageUrls.length > 0) {
        const priorOwned = imageOwnership.get(id) ?? [];
        const desired = new Set(imageUrls);
        for (const owned of priorOwned) {
          if (desired.has(owned.sourceUrl)) continue;
          statements.push(db.prepare('DELETE FROM xlsx_product_images WHERE product_id = ? AND source_url = ?')
            .bind(id, owned.sourceUrl));
          if (owned.createdByXlsx) statements.push(db.prepare(`DELETE FROM product_images WHERE id = ? AND r2_key IS NULL
            AND NOT EXISTS (SELECT 1 FROM xlsx_product_images WHERE image_id = ?)
            AND NOT EXISTS (SELECT 1 FROM product_variant_images WHERE image_id = ?)`)
            .bind(owned.imageId, owned.imageId, owned.imageId));
        }
        for (const [position, url] of imageUrls.entries()) {
          const imageId = crypto.randomUUID();
          statements.push(db.prepare(`INSERT INTO product_images (id, product_id, source_url, position, created_at, updated_at)
            SELECT ?, ?, ?, COALESCE((SELECT MAX(position) + 1 FROM product_images WHERE product_id = ?), 0), ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM product_images WHERE product_id = ? AND source_url = ?)`)
            .bind(imageId, id, url, id, now, now, id, url));
          statements.push(db.prepare(`INSERT INTO xlsx_product_images (product_id, source_url, image_id, position, created_by_xlsx)
            SELECT ?, ?, id, ?, id = ? FROM product_images WHERE product_id = ? AND source_url = ?
            ORDER BY id = ? DESC, id LIMIT 1 ON CONFLICT(product_id, source_url) DO NOTHING`)
            .bind(id, url, position, imageId, id, url, imageId));
          statements.push(db.prepare(`UPDATE product_images SET position = ?, updated_at = ?
            WHERE product_id = ? AND source_url = ?`)
            .bind(position, now, id, url));
          statements.push(db.prepare(`UPDATE xlsx_product_images SET position = ?
            WHERE product_id = ? AND source_url = ?`).bind(position, id, url));
        }
      }
    }
    statements.push(db.prepare("UPDATE sync_runs SET status = 'completed', completed_at = ?, created_count = ?, updated_count = ? WHERE id = ? AND status = 'running'")
      .bind(now, created, updated, runId));
    await db.batch(statements);
    return { created, updated, staleCandidates: plan.staleCandidates };
  } catch (error) {
    try {
      const released = await db.prepare("UPDATE sync_runs SET status = 'failed', completed_at = ?, failed_count = 1, error_summary = 'Misa import failed' WHERE id = ? AND status = 'running'")
        .bind(new Date().toISOString(), runId).run();
      if (released.meta.changes !== 1) {
        logServerError('Misa import lock release did not match a running run', new Error('run not updated'), { runId });
      }
    } catch (releaseError) {
      logServerError('Misa import lock release failed', releaseError, { runId });
    }
    throw error;
  }
}
