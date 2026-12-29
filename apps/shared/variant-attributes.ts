export interface VariantAttribute {
  label: string;
  value: string;
}

export interface VariantAttributeSource {
  name?: string | null;
  sku?: string | null;
  attributesJson?: string | null;
}

const RECOGNIZED_GARMENT_SIZE = /^(?:XXXS|XXS|XS|S|M|L|XL|XXL|XXXL|[2-9]XL)$/iu;

export function parseVariantAttributes(attributesJson: string | null | undefined): VariantAttribute[] {
  if (!attributesJson) return [];
  try {
    const attributes: unknown = JSON.parse(attributesJson);
    if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return [];
    return Object.entries(attributes).flatMap(([rawLabel, rawValue]) => {
      const label = rawLabel.trim();
      const value = typeof rawValue === 'string' || typeof rawValue === 'number' && Number.isFinite(rawValue)
        ? String(rawValue).trim()
        : '';
      return label && value ? [{ label, value }] : [];
    });
  } catch { return []; }
}

/** Derive a missing size from legacy verbose variant names like "Áo dài Hoa Hồng (M)". */
export function inferVariantSize(source: VariantAttributeSource): string | null {
  const name = typeof source.name === 'string' ? source.name.trim() : '';
  const sku = typeof source.sku === 'string' ? source.sku.trim() : '';
  const nameMatch = /^(.*?)\s*(?:\(\s*([^()]+?)\s*\)|[-–—]\s*([^\s\-–—]+))\s*$/u.exec(name);
  const nameCandidate = (nameMatch?.[2] ?? nameMatch?.[3] ?? '').trim();
  const skuCandidate = (/(?:^|[-–—])([^\-–—\s]+)$/u.exec(sku)?.[1] ?? '').trim();
  if (nameCandidate) {
    if (RECOGNIZED_GARMENT_SIZE.test(nameCandidate)) return nameCandidate;
    if (skuCandidate && skuCandidate.toLocaleLowerCase() === nameCandidate.toLocaleLowerCase()) return nameCandidate;
  }
  if (!nameCandidate && skuCandidate && RECOGNIZED_GARMENT_SIZE.test(skuCandidate)) return skuCandidate;
  return null;
}

export function variantAttributes(source: VariantAttributeSource): VariantAttribute[] {
  const attributes = parseVariantAttributes(source.attributesJson);
  if (attributes.some(attribute => attribute.label.toLocaleLowerCase() === 'size')) return attributes;
  const size = inferVariantSize(source);
  return size ? [...attributes, { label: 'size', value: size }] : attributes;
}

/** Return attributes JSON with an inferred size added only when no size is present. */
export function attributesJsonWithInferredSize(source: VariantAttributeSource): string | null {
  const existing = parseVariantAttributes(source.attributesJson);
  if (existing.some(attribute => attribute.label.toLocaleLowerCase() === 'size')) return source.attributesJson ?? null;
  const size = inferVariantSize(source);
  if (!size) return source.attributesJson ?? null;
  try {
    const parsed: unknown = JSON.parse(source.attributesJson ?? '');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return JSON.stringify({ ...(parsed as Record<string, unknown>), size });
    }
  } catch { /* Missing or malformed attributes are replaced with the inferred size. */ }
  return JSON.stringify({ size });
}
