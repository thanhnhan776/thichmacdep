/** Case and accent folding without discarding Unicode letters or punctuation. */
export function normalizeCustomName(value: string): string {
  return value.replace(/[đĐ]/g, 'd').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}
