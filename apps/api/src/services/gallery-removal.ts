import { managedImageKey } from './managed-image-key';

type Environment = {
  DB: D1Database;
  IMAGES?: R2Bucket;
  IMAGE_BUCKET_ID?: string;
  IMAGE_PUBLIC_BASE_URL?: string;
  IMAGE_ALLOW_LOCAL?: string;
  IMAGE_CLEANUP_ENABLED?: string;
};
type Outcome = { ok: true; outcome: 'removed' | 'cleanup_pending'; operationId: string; completed: number; pending: number; retained: number };
type Response = { status: 200 | 202; body: Outcome } | { status: 404 | 409 | 503; body: { error: { code: string; message: string } } };
type RecordRow = { id: string; state: string | null; bucketId: string | null; objectKey: string | null; sourceUrl: string; lockStatus: string | null };
const unknown: Response = { status: 503, body: { error: { code: 'UNKNOWN_OUTCOME', message: 'Outcome unknown; retry this removal or contact an operator.' } } };
const conflict: Response = { status: 409, body: { error: { code: 'CONFLICT', message: 'Catalog is busy or image is managed by XLSX.' } } };
const missing: Response = { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };

async function record(db: D1Database, productId: string, imageId: string): Promise<RecordRow | null> {
  return db.prepare(`SELECT o.id, i.state, i.bucket_id AS bucketId, i.object_key AS objectKey,
    p.source_url AS sourceUrl, s.status AS lockStatus
    FROM image_cleanup_operations o
    JOIN gallery_removal_proofs p ON p.operation_id = o.id AND p.open = 0
      AND p.product_id = o.product_id AND p.image_id = o.image_id
    JOIN gallery_removal_requests r ON r.operation_id = o.id
    LEFT JOIN image_cleanup_intents i ON i.operation_id = o.id
    LEFT JOIN sync_runs s ON s.id = o.id
    WHERE o.product_id = ? AND o.image_id = ? ORDER BY o.created_at DESC, o.id DESC LIMIT 1`)
    .bind(productId, imageId).first<RecordRow>();
}

async function outcome(env: Environment, row: RecordRow): Promise<Response> {
  const pending = (): Response => ({ status: 202, body: { ok: true, outcome: 'cleanup_pending', operationId: row.id, completed: 0, pending: row.state === 'pending' ? 1 : 0, retained: row.state ? 0 : 1 } });
  if (row.lockStatus === 'running') return pending();
  if (!row.state) return { status: 200, body: { ok: true, outcome: 'removed', operationId: row.id, completed: 0, pending: 0, retained: 1 } };
  if (row.state === 'complete') return { status: 200, body: { ok: true, outcome: 'removed', operationId: row.id, completed: 1, pending: 0, retained: 0 } };
  if (row.state !== 'pending' || !env.IMAGES || env.IMAGE_CLEANUP_ENABLED !== 'true' ||
      !row.bucketId || row.bucketId !== env.IMAGE_BUCKET_ID || !row.objectKey ||
      managedImageKey(row.sourceUrl, env.IMAGE_PUBLIC_BASE_URL, env.IMAGE_ALLOW_LOCAL === 'true') !== row.objectKey) return pending();
  const authorized = await env.DB.prepare(`SELECT 1 FROM managed_uploads u
    JOIN gallery_removal_proofs p ON p.operation_id = ? AND p.open = 0
    JOIN gallery_removal_requests r ON r.operation_id = p.operation_id AND r.bucket_id = u.bucket_id
    JOIN image_cleanup_intents i ON i.operation_id = p.operation_id AND i.bucket_id = u.bucket_id AND i.object_key = u.object_key
    WHERE u.bucket_id = ? AND u.object_key = ? AND u.state = 'retired' AND u.owner_product_id = p.product_id
      AND p.source_url = u.source_url AND p.r2_key = u.object_key AND i.state = 'pending'`)
    .bind(row.id, row.bucketId, row.objectKey).first();
  if (!authorized) return pending();
  try {
    await env.IMAGES.delete(row.objectKey);
    await env.DB.prepare("UPDATE image_cleanup_intents SET state = 'complete', last_error = NULL WHERE operation_id = ? AND state = 'pending'")
      .bind(row.id).run();
    return { status: 200, body: { ok: true, outcome: 'removed', operationId: row.id, completed: 1, pending: 0, retained: 0 } };
  } catch {
    return pending();
  }
}

export async function existingGalleryRemoval(env: Environment, productId: string, imageId: string): Promise<Response | null> {
  try {
    const previous = await record(env.DB, productId, imageId);
    return previous ? await outcome(env, previous) : null;
  } catch {
    return unknown;
  }
}

export async function removeGalleryImage(env: Environment, productId: string, imageId: string): Promise<Response> {
  const db = env.DB;
  try {
    const previous = await record(db, productId, imageId);
    if (previous) return await outcome(env, previous);
    if (!env.IMAGE_BUCKET_ID?.trim() || env.IMAGE_BUCKET_ID !== env.IMAGE_BUCKET_ID.trim()) return unknown;
    const id = crypto.randomUUID();
    try {
      await db.prepare("INSERT INTO sync_runs (id, provider, trigger_type, started_at, status) VALUES (?, 'xlsx:kiotviet', 'admin', ?, 'running')")
        .bind(id, new Date().toISOString()).run();
    } catch { return conflict; }
    let committed = false;
    let error: Response = unknown;
    try {
      if (!await db.prepare('SELECT id FROM product_images WHERE id = ? AND product_id = ?').bind(imageId, productId).first()) {
        error = missing;
      } else if (await db.prepare('SELECT image_id FROM xlsx_product_images WHERE image_id = ?').bind(imageId).first()) {
        error = conflict;
      } else {
        await db.batch([
          db.prepare('INSERT INTO image_cleanup_operations (id, product_id, image_id, created_at) VALUES (?, ?, ?, ?)').bind(id, productId, imageId, new Date().toISOString()),
          db.prepare('INSERT INTO gallery_removal_requests (operation_id, bucket_id) VALUES (?, ?)').bind(id, env.IMAGE_BUCKET_ID),
          db.prepare('DELETE FROM product_images WHERE id = ? AND product_id = ?').bind(imageId, productId),
        ]);
        committed = true;
      }
    } catch {
      // A failed or lost batch response is not proof that the batch rolled back.
      committed = !!await record(db, productId, imageId);
    }
    try {
      const released = await db.prepare("UPDATE sync_runs SET status = ?, completed_at = ? WHERE id = ? AND status = 'running'")
        .bind(committed ? 'completed' : 'failed', new Date().toISOString(), id).run();
      if (!released.meta.changes) return unknown;
    } catch { return unknown; }
    if (!committed) return error;
    const stored = await record(db, productId, imageId);
    return stored ? await outcome(env, stored) : unknown;
  } catch {
    return unknown;
  }
}
