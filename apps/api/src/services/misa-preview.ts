import { mapMisaProducts, type ImportIssue, type MisaCell } from './xlsx-rows.ts';
import {
  misaCatalogSnapshot, planMisaReconciliation, loadMisaCatalogState, MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER,
  planMisaCategories,
} from './misa-reconcile.ts';
import { validateMisaRows } from './xlsx-rows.ts';
import { misaImageUrl } from './image-url.ts';

export type MisaChangeStatus = 'added' | 'updated' | 'deleted' | 'unchanged';
export interface MisaFieldChange {
  field: string;
  status: MisaChangeStatus;
  current: unknown;
  incoming: unknown;
  preserved?: boolean;
}
export interface MisaPreviewProduct {
  identity: string;
  productId: string | null;
  status: MisaChangeStatus;
  fields: MisaFieldChange[];
  variants: Array<{ identity: string; variantId: string | null; status: MisaChangeStatus; fields: MisaFieldChange[] }>;
}
export interface MisaServerPreview {
  catalogSnapshot: string;
  counts: Record<MisaChangeStatus, number>;
  products: MisaPreviewProduct[];
  categories: Array<{ name: string; categoryId: string | null; status: 'added' | 'unchanged' }>;
  staleCandidates: Array<{ productId: string; sku: string | null; reason: string; action: 'manual-review'; status: 'deleted' }>;
  errors: ImportIssue[];
  candidates: ImportIssue[];
}

const statusFor = (before: unknown, after: unknown, exists: boolean): MisaChangeStatus =>
  !exists ? 'added' : equalValue(before, after) ? 'unchanged' : 'updated';

function equalValue(before: unknown, after: unknown): boolean {
  return Object.is(before, after) || (
    Array.isArray(before) && Array.isArray(after) && before.length === after.length &&
    before.every((value, index) => Object.is(value, after[index]))
  );
}

function field(field: string, current: unknown, incoming: unknown, exists: boolean, preserved = false): MisaFieldChange {
  return { field, status: preserved ? 'unchanged' : statusFor(current, incoming, exists), current, incoming, ...(preserved ? { preserved: true } : {}) };
}

/** Read-only comparison of parsed Misa input with mapped catalog state. */
export async function previewMisaReconciliation(db: D1Database, rows: readonly (readonly MisaCell[])[]): Promise<MisaServerPreview> {
  const validation = validateMisaRows(rows);
  const mapped = mapMisaProducts(validation.records);
  const errors = [...validation.errors, ...mapped.errors];
  for (const product of mapped.products) for (const url of product.imageUrls) {
    if (!misaImageUrl(url)) errors.push({ row: product.parent.row, column: 'AC', reason: 'Invalid Misa image URL' });
  }
  if (errors.length) return { catalogSnapshot: await misaCatalogSnapshot(db, mapped.products), counts: { added: 0, updated: 0, deleted: 0, unchanged: 0 }, products: [], categories: [], staleCandidates: [], errors, candidates: validation.candidates };
  const state = await loadMisaCatalogState(db);
  const categoryRows = state.categories;
  const categoryLinks = (await db.prepare(`SELECT product_id AS productId, category_id AS categoryId
    FROM product_category ORDER BY product_id, category_id`).all<{ productId: string; categoryId: string }>()).results;
  const imageOwnership = (await db.prepare(`SELECT product_id AS productId, source_url AS sourceUrl
    FROM xlsx_product_images WHERE product_id IN (
      SELECT product_id FROM external_product_mappings WHERE provider IN (?, ?))
    ORDER BY product_id, position, source_url`)
    .bind(MISA_PROVIDER, LEGACY_KIOTVIET_PROVIDER)
    .all<{ productId: string; sourceUrl: string }>()).results;
  const excludedCodes = validation.candidates.flatMap(candidate => {
    if (candidate.row === null) return [];
    const source = rows[candidate.row - 3];
    return Array.isArray(source) && typeof source[0] === 'string' ? [source[0]] : [];
  });
  let plan: ReturnType<typeof planMisaReconciliation>;
  let categories: ReturnType<typeof planMisaCategories>;
  try {
    plan = planMisaReconciliation(mapped.products, state.products, state.variants, excludedCodes);
    categories = planMisaCategories(state.categories, state.categoryMappings);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Misa reconciliation conflict';
    return {
      catalogSnapshot: await misaCatalogSnapshot(db, mapped.products),
      counts: { added: 0, updated: 0, deleted: 0, unchanged: 0 }, products: [], categories: [], staleCandidates: [],
      errors: [{ row: null, column: 'identity', reason }], candidates: validation.candidates,
    };
  }
  const products = plan.products.map(decision => {
    const exists = decision.existing !== null;
    const currentImages = imageOwnership
      .filter(image => image.productId === decision.existing?.id)
      .map(image => image.sourceUrl);
    const incomingImages = [...new Set(decision.source.imageUrls
      .map(url => misaImageUrl(url))
      .filter((url): url is string => url !== null))];
    const preserveImages = exists && incomingImages.length === 0;
    const fields = [
      field('category', categoryLinks.filter(link => link.productId === decision.existing?.id).map(link =>
        categoryRows.find(category => category.id === link.categoryId)?.name ?? '').filter(Boolean),
      decision.source.parent.categoryName ? [decision.source.parent.categoryName] : [], exists),
      field('sku', decision.existing?.sku ?? null, decision.sourceValues.sku, exists),
      field('name', decision.existing?.name ?? null, decision.sourceValues.name, exists),
      field('brandName', decision.existing?.brandName ?? null, decision.sourceValues.brandName, exists),
      field('priceMinor', decision.existing?.priceMinor ?? null,
        exists ? decision.existing?.priceMinor ?? null : decision.sourceValues.priceMinor, exists, exists),
      field('description', decision.preserved.description, decision.sourceValues.description, exists, exists),
      field('slug', decision.preserved.slug, decision.preserved.slug, exists, exists),
      field('customName', decision.preserved.customName, decision.preserved.customName, exists, exists),
      field('shortDescription', decision.preserved.shortDescription, decision.preserved.shortDescription, exists, exists),
      field('images', currentImages, preserveImages ? currentImages : incomingImages, exists, preserveImages),
    ];
    const variants = decision.variants.map(item => {
      const sourceVariant = (decision.source.variants.length ? decision.source.variants : [{
        row: decision.source.parent.row, sku: decision.source.parent.code, name: decision.source.parent.name, size: null,
      }]).find(variant => variant.sku === item.sourceSku);
      const variantExists = item.existing !== null;
      const variantFields = [
        field('sku', item.existing?.sku ?? null, item.sourceSku, variantExists),
        field('name', item.existing?.name ?? null, sourceVariant?.name ?? '', variantExists),
        field('size', item.existing?.attributesJson ?? null,
          variantExists ? item.existing?.attributesJson ?? null : sourceVariant?.size == null ? null : JSON.stringify({ size: sourceVariant.size }),
          variantExists, variantExists),
        field('priceMinor', item.existing?.priceMinor ?? null,
          variantExists ? item.existing?.priceMinor ?? null : decision.source.parent.price, variantExists, variantExists),
        field('customName', item.preserved.customName, item.preserved.customName, variantExists, variantExists),
        field('description', item.preserved.description, item.preserved.description, variantExists, variantExists),
      ];
      return { identity: item.sourceSku, variantId: item.existing?.id ?? null,
        status: !variantExists ? 'added' as const : variantFields.some(value => value.status === 'updated') ? 'updated' as const : 'unchanged' as const, fields: variantFields };
    });
    return { identity: decision.identity, productId: decision.existing?.id ?? null,
      status: !exists ? 'added' as const : fields.some(value => value.status === 'updated') || variants.some(value => value.status === 'updated') ? 'updated' as const : 'unchanged' as const,
      fields, variants };
  });
  const counts = { added: 0, updated: 0, deleted: plan.staleCandidates.length, unchanged: 0 };
  for (const product of products) counts[product.status]++;
  return {
    catalogSnapshot: await misaCatalogSnapshot(db, mapped.products), counts, products,
    categories: categories.map(category => ({
      name: category.name, categoryId: category.id,
      status: category.existing ? 'unchanged' : 'added',
    })),
    staleCandidates: plan.staleCandidates.map(candidate => ({ ...candidate, status: 'deleted' })),
    errors: [], candidates: validation.candidates,
  };
}
