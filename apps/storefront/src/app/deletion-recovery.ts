export const DELETION_RECOVERY_KEY = 'admin-deletion-recovery-v1';
export const DELETION_RECOVERY_PREFIX = 'admin-deletion-recovery-v2:';
export type DeletionRecovery = { recordId: string; kind: 'product' | 'gallery'; productId: string; imageId?: string; status: 'uncertain' | 'pending' | 'review'; operationId?: string };

const ID = /^[A-Za-z0-9_-]{1,200}$/;

export function validRecovery(value: unknown): value is DeletionRecovery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  if (Object.keys(item).some(key => !['recordId', 'kind', 'productId', 'imageId', 'status', 'operationId'].includes(key))) return false;
  if (typeof item['recordId'] !== 'string' || !ID.test(item['recordId'])) return false;
  if (typeof item['productId'] !== 'string' || !ID.test(item['productId'])) return false;
  if (item['kind'] === 'product' ? item['imageId'] !== undefined : item['kind'] !== 'gallery' || typeof item['imageId'] !== 'string' || !ID.test(item['imageId'])) return false;
  if (item['status'] !== 'uncertain' && item['status'] !== 'pending' && item['status'] !== 'review') return false;
  return item['operationId'] === undefined || (typeof item['operationId'] === 'string' && ID.test(item['operationId']));
}

export function loadRecovery(): DeletionRecovery[] {
  try {
    const storage = globalThis.localStorage;
    if (!storage) return [];
    const legacy = storage.getItem(DELETION_RECOVERY_KEY);
    if (legacy) {
      const value: unknown = (() => { try { return JSON.parse(legacy); } catch { return null; } })();
      if (Array.isArray(value)) {
        for (const old of value) {
          const candidate = { ...old, recordId: `legacy-${crypto.randomUUID()}` };
          if (validRecovery(candidate)) putRecovery(candidate);
        }
        storage.removeItem(DELETION_RECOVERY_KEY);
      }
    }
    const items: DeletionRecovery[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(DELETION_RECOVERY_PREFIX)) continue;
      try {
        const item: unknown = JSON.parse(storage.getItem(key) ?? 'null');
        if (validRecovery(item) && key === DELETION_RECOVERY_PREFIX + item.recordId) items.push(item);
      } catch { /* Ignore malformed records. */ }
    }
    return items;
  } catch { return []; }
}

export function putRecovery(item: DeletionRecovery): void {
  if (!validRecovery(item) || !globalThis.localStorage) throw new Error('Recovery storage unavailable');
  globalThis.localStorage.setItem(DELETION_RECOVERY_PREFIX + item.recordId, JSON.stringify(item));
}

export function removeRecovery(item: DeletionRecovery): void {
  if (!validRecovery(item) || !globalThis.localStorage) throw new Error('Recovery storage unavailable');
  globalThis.localStorage.removeItem(DELETION_RECOVERY_PREFIX + item.recordId);
}

export function recoveryTarget(item: DeletionRecovery): string {
  const product = encodeURIComponent(item.productId);
  return `/api/admin/products/${product}${item.kind === 'gallery' ? `/images/${encodeURIComponent(item.imageId!)}` : ''}`;
}
