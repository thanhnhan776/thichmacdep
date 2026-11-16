import { managedImageKey } from './managed-image-key';

type Environment = {
  DB: D1Database;
  IMAGES?: R2Bucket;
  IMAGE_BUCKET_ID?: string;
  IMAGE_PUBLIC_BASE_URL?: string;
  IMAGE_ALLOW_LOCAL?: string;
  IMAGE_CLEANUP_ENABLED?: string;
};
type Result = { status: 200 | 202; body: { ok: true; outcome: 'removed' | 'cleanup_pending'; operationId: string; completed: number; pending: number; retained: number } }
  | { status: 404 | 409 | 503; body: { error: { code: string; message: string } } };
type Operation = { id: string; lockStatus: string | null; retained: number };
type Intent = { bucketId: string; objectKey: string; sourceUrl: string; state: string };
const unknown: Result = { status: 503, body: { error: { code: 'UNKNOWN_OUTCOME', message: 'Outcome unknown; retry or contact an operator.' } } };
const conflict: Result = { status: 409, body: { error: { code: 'CONFLICT', message: 'Catalog is busy.' } } };
const missing: Result = { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Product not found' } } };

async function operation(db: D1Database, productId: string): Promise<Operation | null> {
  return db.prepare(`SELECT o.id, run.status AS lockStatus,
    (SELECT COUNT(DISTINCT source_url) FROM product_removal_images WHERE operation_id = o.id)
      - (SELECT COUNT(*) FROM image_cleanup_intents WHERE operation_id = o.id) AS retained
    FROM image_cleanup_operations o JOIN product_removal_proofs p ON p.operation_id = o.id
      AND p.product_id = o.product_id AND p.open = 0
    JOIN product_removal_requests r ON r.operation_id = o.id
    LEFT JOIN sync_runs run ON run.id = o.id
    WHERE o.product_id = ? AND o.image_id IS NULL ORDER BY o.created_at DESC, o.id DESC LIMIT 1`)
    .bind(productId).first<Operation>();
}

async function finish(env: Environment, op: Operation): Promise<Result> {
  const rows = await env.DB.prepare(`SELECT i.bucket_id AS bucketId, i.object_key AS objectKey,
    u.source_url AS sourceUrl, i.state FROM image_cleanup_intents i
    JOIN product_removal_requests r ON r.operation_id = i.operation_id AND r.bucket_id = i.bucket_id
    JOIN product_removal_proofs p ON p.operation_id = r.operation_id AND p.open = 0
    JOIN managed_uploads u ON u.bucket_id = i.bucket_id AND u.object_key = i.object_key
      AND u.owner_product_id = p.product_id AND u.state = 'retired'
    WHERE i.operation_id = ? AND EXISTS (SELECT 1 FROM product_removal_images s
      WHERE s.operation_id = i.operation_id AND s.source_url = u.source_url AND s.r2_key = u.object_key)`)
    .bind(op.id).all<Intent>();
  const count = await env.DB.prepare('SELECT COUNT(*) AS count FROM image_cleanup_intents WHERE operation_id = ?')
    .bind(op.id).first<{ count: number }>();
  if (!count || count.count !== rows.results.length) return unknown;
  let completed = 0;
  let pending = 0;
  for (const row of rows.results) {
    if (row.state === 'complete') { completed++; continue; }
    if (row.state !== 'pending' || op.lockStatus === 'running' || env.IMAGE_CLEANUP_ENABLED !== 'true' ||
        !env.IMAGES || row.bucketId !== env.IMAGE_BUCKET_ID ||
        managedImageKey(row.sourceUrl, env.IMAGE_PUBLIC_BASE_URL, env.IMAGE_ALLOW_LOCAL === 'true') !== row.objectKey) {
      pending++; continue;
    }
    try {
      await env.IMAGES.delete(row.objectKey);
      await env.DB.prepare("UPDATE image_cleanup_intents SET state = 'complete', last_error = NULL WHERE operation_id = ? AND bucket_id = ? AND object_key = ? AND state = 'pending'")
        .bind(op.id, row.bucketId, row.objectKey).run();
      completed++;
    } catch { pending++; }
  }
  const waiting = pending > 0 || op.lockStatus === 'running';
  return { status: waiting ? 202 : 200, body: { ok: true, outcome: waiting ? 'cleanup_pending' : 'removed',
    operationId: op.id, completed, pending, retained: op.retained } };
}

export async function existingProductRemoval(env: Environment, productId: string): Promise<Result | null> {
  try {
    const previous = await operation(env.DB, productId);
    return previous ? await finish(env, previous) : null;
  } catch {
    return unknown;
  }
}

export async function removeProduct(env: Environment, productId: string): Promise<Result> {
  const db = env.DB;
  try {
    const previous = await operation(db, productId);
    if (previous) return await finish(env, previous);
    if (!env.IMAGE_BUCKET_ID?.trim() || env.IMAGE_BUCKET_ID !== env.IMAGE_BUCKET_ID.trim()) return unknown;
    const id = crypto.randomUUID();
    try {
      await db.prepare("INSERT INTO sync_runs (id, provider, trigger_type, started_at, status) VALUES (?, 'xlsx:kiotviet', 'admin', ?, 'running')")
        .bind(id, new Date().toISOString()).run();
    } catch { return conflict; }
    let committed = false;
    let error: Result = unknown;
    try {
      if (!await db.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first()) {
        error = missing;
      } else {
        await db.batch([
          db.prepare('INSERT INTO image_cleanup_operations (id, product_id, image_id, created_at) VALUES (?, ?, NULL, ?)').bind(id, productId, new Date().toISOString()),
          db.prepare('INSERT INTO product_removal_requests (operation_id, bucket_id) VALUES (?, ?)').bind(id, env.IMAGE_BUCKET_ID),
          db.prepare('DELETE FROM products WHERE id = ?').bind(productId),
        ]);
        committed = true;
      }
    } catch { committed = !!await operation(db, productId); }
    try {
      const released = await db.prepare("UPDATE sync_runs SET status = ?, completed_at = ? WHERE id = ? AND status = 'running'")
        .bind(committed ? 'completed' : 'failed', new Date().toISOString(), id).run();
      if (!released.meta.changes) return unknown;
    } catch { return unknown; }
    if (!committed) return error;
    const stored = await operation(db, productId);
    return stored ? await finish(env, stored) : unknown;
  } catch { return unknown; }
}
