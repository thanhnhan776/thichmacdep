import { normalizeCustomName } from '../apps/shared/search-normalization.ts';

type Query = (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
const BATCH_SIZE = 100;

/** Rows with a NULL search value are the resumable work queue. */
export async function backfill(query: Query): Promise<number> {
  let total = 0;
  while (true) {
    const rows = await query('SELECT id, custom_name FROM products WHERE custom_name IS NOT NULL AND custom_name_search IS NULL ORDER BY id LIMIT ?', [BATCH_SIZE]);
    if (!rows.length) return total;
    const values = rows.map(row => ({ id: row.id, name: row.custom_name, search: normalizeCustomName(row.custom_name as string) }));
    await query(`UPDATE products SET custom_name_search = (SELECT json_extract(value, '$.search') FROM json_each(?) WHERE json_extract(value, '$.id') = products.id)
      WHERE custom_name_search IS NULL AND EXISTS (SELECT 1 FROM json_each(?) WHERE json_extract(value, '$.id') = products.id AND json_extract(value, '$.name') = products.custom_name)`,
      [JSON.stringify(values), JSON.stringify(values)]);
    total += rows.length;
  }
}
