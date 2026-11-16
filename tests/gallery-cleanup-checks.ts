import { createAdminProductRoutes } from '../apps/api/src/routes/admin-products.ts';

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export async function checkGalleryCleanup(db: D1Database, token: string, csrf: string, now: Date): Promise<void> {
  const productId = 'gallery-cleanup-product';
  const base = 'https://images.example.test/';
  const bucketId = 'test-products-bucket';
  const deleted: string[] = [];
  let failDelete = false;
  const bucket = {
    head: async () => ({}),
    delete: async (key: string) => { if (failDelete) throw new Error('R2 unavailable'); deleted.push(key); },
  } as unknown as R2Bucket;
  const bindings = { DB: db, GOOGLE_CLIENT_ID: 'test-client', ADMIN_ORIGIN: 'https://admin.example.test',
    IMAGE_PUBLIC_BASE_URL: base, IMAGE_BUCKET_ID: bucketId, IMAGE_CLEANUP_ENABLED: 'true', IMAGES: bucket };
  const headers = { Cookie: `admin_session=${token}`, Origin: bindings.ADMIN_ORIGIN, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' };
  const routes = createAdminProductRoutes({ clock: () => now });
  const request = (path: string, method = 'DELETE', env = bindings, requestHeaders = headers) =>
    routes.request(`https://api.example.test${path}`, { method, headers: requestHeaders }, env);
  const stamp = now.toISOString();
  await db.prepare('INSERT INTO products (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(productId, productId, 'Cleanup', stamp, stamp).run();
  const add = async (imageId: string, key: string) => {
    const url = base + key;
    await db.prepare("INSERT INTO managed_uploads (bucket_id, object_key, source_url, state, created_at) VALUES (?, ?, ?, 'reserved', ?)").bind(bucketId, key, url, stamp).run();
    await db.prepare("UPDATE managed_uploads SET state = 'ready' WHERE bucket_id = ? AND object_key = ?").bind(bucketId, key).run();
    await db.prepare('INSERT INTO product_images (id, product_id, source_url, r2_key, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)').bind(imageId, productId, url, key, stamp, stamp).run();
  };
  const path = (id: string) => `/${productId}/images/${id}`;
  const firstKey = '11111111-1111-4111-8111-111111111111.jpg';
  await add('gallery-cleanup-first', firstKey);
  assert((await request(path('gallery-cleanup-first'), 'DELETE', bindings, { ...headers, 'X-CSRF-Token': '' })).status === 403, 'cleanup requires CSRF');
  const first = await request(path('gallery-cleanup-first'));
  const firstBody = await first.json() as { outcome: string; operationId: string; completed: number };
  assert(first.status === 200 && firstBody.outcome === 'removed' && firstBody.completed === 1 && deleted.join() === firstKey, 'verified gallery upload is removed');
  const duplicate = await request(path('gallery-cleanup-first'));
  assert(duplicate.status === 200 && (await duplicate.json() as { operationId: string }).operationId === firstBody.operationId && deleted.length === 1, 'duplicate returns original completed result');
  const failedKey = '22222222-2222-4222-8222-222222222222.jpg';
  await add('gallery-cleanup-failed', failedKey);
  failDelete = true;
  const failed = await request(path('gallery-cleanup-failed'));
  const failedBody = await failed.json() as { outcome: string; operationId: string };
  assert(failed.status === 202 && failedBody.outcome === 'cleanup_pending', 'R2 failure reports pending');
  assert(!await db.prepare("SELECT id FROM product_images WHERE id = 'gallery-cleanup-failed'").first(), 'pending removal remains removed');
  const unavailable = await request(path('gallery-cleanup-failed'), 'DELETE', { ...bindings, IMAGE_PUBLIC_BASE_URL: 'https://changed.example.test/' });
  assert(unavailable.status === 202 && deleted.length === 1, 'changed configuration prevents deletion');
  failDelete = false;
  const retry = await request(path('gallery-cleanup-failed'));
  assert(retry.status === 200 && (await retry.json() as { operationId: string }).operationId === failedBody.operationId && deleted.includes(failedKey), 'retry completes same intent');
  await db.prepare("INSERT INTO product_images (id, product_id, source_url, position, created_at, updated_at) VALUES ('gallery-external', ?, 'https://cdn2-retail-images.kiotviet.vn/external.jpg', 0, ?, ?)").bind(productId, stamp, stamp).run();
  const external = await request(path('gallery-external'));
  assert(external.status === 200 && (await external.json() as { retained: number }).retained === 1 && deleted.join() === `${firstKey},${failedKey}`, 'external image is retained');
  assert((await request(path('missing'))).status === 404, 'missing image does not authorize cleanup');
}
