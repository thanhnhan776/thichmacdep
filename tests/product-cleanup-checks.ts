import { createAdminProductRoutes } from '../apps/api/src/routes/admin-products.ts';

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export async function checkProductCleanup(db: D1Database, token: string, csrf: string, now: Date): Promise<void> {
  const productId = 'product-cleanup-test';
  const bucketId = 'test-products-bucket';
  const base = 'https://images.example.test/';
  const stamp = now.toISOString();
  const keys = ['55555555-5555-4555-8555-555555555555.jpg', '66666666-6666-4666-8666-666666666666.jpg'];
  const deleted: string[] = [];
  let fail = true;
  const bucket = { delete: async (key: string) => {
    if (fail && key === keys[1]) throw new Error('temporary R2 failure');
    deleted.push(key);
  } } as unknown as R2Bucket;
  const env = { DB: db, GOOGLE_CLIENT_ID: 'test-client', ADMIN_ORIGIN: 'https://admin.example.test',
    IMAGE_BUCKET_ID: bucketId, IMAGE_PUBLIC_BASE_URL: base, IMAGE_CLEANUP_ENABLED: 'true', IMAGES: bucket };
  const headers = { Cookie: `admin_session=${token}`, Origin: env.ADMIN_ORIGIN, 'X-CSRF-Token': csrf };
  const routes = createAdminProductRoutes({ clock: () => now });
  const request = (bindings = env, requestHeaders = headers) =>
    routes.request(`https://api.example.test/${productId}`, { method: 'DELETE', headers: requestHeaders }, bindings);
  await db.prepare('INSERT INTO products (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(productId, productId, 'Cleanup', stamp, stamp).run();
  for (const [index, key] of keys.entries()) {
    const url = base + key;
    await db.prepare("INSERT INTO managed_uploads (bucket_id, object_key, source_url, state, created_at) VALUES (?, ?, ?, 'reserved', ?)").bind(bucketId, key, url, stamp).run();
    await db.prepare("UPDATE managed_uploads SET state = 'ready' WHERE bucket_id = ? AND object_key = ?").bind(bucketId, key).run();
    await db.prepare('INSERT INTO product_images (id, product_id, source_url, r2_key, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)').bind(`cleanup-product-${index}`, productId, url, key, stamp, stamp).run();
  }
  await db.prepare("INSERT INTO product_images (id, product_id, source_url, position, created_at, updated_at) VALUES ('cleanup-product-external', ?, 'https://cdn2-retail-images.kiotviet.vn/external', 0, ?, ?)").bind(productId, stamp, stamp).run();
  assert((await request(env, { ...headers, 'X-CSRF-Token': '' })).status === 403, 'product cleanup requires CSRF');
  const response = await request();
  const pending = await response.json() as { outcome: string; operationId: string; pending: number; completed: number; retained: number };
  assert(response.status === 202 && pending.outcome === 'cleanup_pending' && pending.completed === 1 && pending.pending === 1 && pending.retained === 1, 'partial cleanup is reported accurately');
  assert(!await db.prepare('SELECT id FROM products WHERE id = ?').bind(productId).first(), 'product is removed despite pending cleanup');
  const changed = await request({ ...env, IMAGE_PUBLIC_BASE_URL: 'https://changed.example.test/' });
  assert(changed.status === 202 && deleted.join() === keys[0], 'changed configuration leaves pending key untouched');
  fail = false;
  const retried = await request();
  const result = await retried.json() as typeof pending;
  assert(retried.status === 200 && result.operationId === pending.operationId && result.completed === 2 && result.pending === 0 && deleted.join() === keys.join(), 'retry completes remaining key without repeating completed key');
  const repeated = await request();
  assert(repeated.status === 200 && deleted.join() === keys.join(), 'completed operation is idempotent');
}
