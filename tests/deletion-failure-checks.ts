import { createAdminProductRoutes } from '../apps/api/src/routes/admin-products.ts';

function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

type Failure = 'before-batch' | 'after-batch' | 'finalize' | 'release';

function failingDatabase(db: D1Database, failure: Failure): D1Database {
  let injected = false;
  const failStatement = (statement: D1PreparedStatement): D1PreparedStatement => new Proxy(statement, {
    get(target, property) {
      if (property === 'bind') return (...args: unknown[]) => failStatement(target.bind(...args));
      if (property === 'run') return async () => {
        if (!injected) { injected = true; throw new Error(`injected ${failure}`); }
        return target.run();
      };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return new Proxy(db, {
    get(target, property) {
      if (property === 'prepare') return (sql: string) => {
        const statement = target.prepare(sql);
        const matches = failure === 'finalize' ? sql.startsWith('UPDATE image_cleanup_intents SET state') :
          failure === 'release' && sql.startsWith('UPDATE sync_runs SET status = ?');
        return matches ? failStatement(statement) : statement;
      };
      if (property === 'batch') return async (statements: D1PreparedStatement[]) => {
        if (!injected && failure === 'before-batch') { injected = true; throw new Error('injected before commit'); }
        const result = await target.batch(statements);
        if (!injected && failure === 'after-batch') { injected = true; throw new Error('injected lost commit response'); }
        return result;
      };
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export async function checkDeletionFailures(db: D1Database, token: string, csrf: string, now: Date): Promise<void> {
  const base = 'https://images.example.test/';
  const bucketId = 'test-products-bucket';
  const stamp = now.toISOString();
  const calls: string[] = [];
  let r2Failure = false;
  const bucket = { delete: async (key: string) => {
    const live = await db.prepare('SELECT id FROM product_images WHERE r2_key = ?').bind(key).first();
    assert(!live, 'R2 must never delete a key with a live reference');
    if (r2Failure) throw new Error('injected R2 failure');
    calls.push(key);
  } } as unknown as R2Bucket;
  const env = { DB: db, GOOGLE_CLIENT_ID: 'test-client', ADMIN_ORIGIN: 'https://admin.example.test',
    IMAGE_BUCKET_ID: bucketId, IMAGE_PUBLIC_BASE_URL: base, IMAGE_CLEANUP_ENABLED: 'true', IMAGES: bucket };
  const headers = { Cookie: `admin_session=${token}`, Origin: env.ADMIN_ORIGIN, 'X-CSRF-Token': csrf };
  const routes = createAdminProductRoutes({ clock: () => now });
  const request = (path: string, options = env) =>
    routes.request(`https://api.example.test${path}`, { method: 'DELETE', headers }, options);
  const fixture = async (name: string, kind: 'product' | 'gallery') => {
    const product = `fault-${name}-${kind}`;
    const image = `${product}-image`;
    const key = `${crypto.randomUUID()}.jpg`;
    const url = base + key;
    await db.prepare('INSERT INTO products (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(product, product, product, stamp, stamp).run();
    await db.prepare("INSERT INTO managed_uploads (bucket_id, object_key, source_url, state, created_at) VALUES (?, ?, ?, 'reserved', ?)").bind(bucketId, key, url, stamp).run();
    await db.prepare("UPDATE managed_uploads SET state = 'ready' WHERE bucket_id = ? AND object_key = ?").bind(bucketId, key).run();
    await db.prepare('INSERT INTO product_images (id, product_id, source_url, r2_key, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)').bind(image, product, url, key, stamp, stamp).run();
    return { product, image, key, path: kind === 'product' ? `/${product}` : `/${product}/images/${image}` };
  };
  for (const kind of ['product', 'gallery'] as const) {
    for (const failure of ['before-batch', 'after-batch', 'finalize', 'release'] as const) {
      const item = await fixture(failure, kind);
      const response = await request(item.path, { ...env, DB: failingDatabase(db, failure) });
      if (failure === 'before-batch') {
        assert(response.status === 503 && !!await db.prepare('SELECT id FROM product_images WHERE id = ?').bind(item.image).first(), `${kind}: failed commit leaves reference unchanged`);
        assert(!calls.includes(item.key), `${kind}: failed commit cannot delete R2`);
      }
      if (failure === 'after-batch') assert(response.status === 200 && calls.includes(item.key), `${kind}: lost commit response is resolved from proof`);
      if (failure === 'finalize') assert(response.status === 202 && calls.includes(item.key), `${kind}: failed finalization remains pending`);
      if (failure === 'release') {
        assert(response.status === 503 && !calls.includes(item.key), `${kind}: failed lock release is visible and prevents R2 deletion`);
        const blocked = await request(item.path);
        assert(blocked.status === 202, `${kind}: abandoned lock keeps cleanup pending`);
        await db.prepare("UPDATE sync_runs SET status = 'failed' WHERE id IN (SELECT id FROM image_cleanup_operations WHERE product_id = ?) AND status = 'running'").bind(item.product).run();
      }
      const retry = await request(item.path);
      assert(retry.status === 200, `${kind}: retry recovers ${failure}`);
    }
    const item = await fixture('concurrent', kind);
    const concurrent = await Promise.all([request(item.path), request(item.path)]);
    assert(concurrent.some(response => response.status === 200 || response.status === 202), `${kind}: concurrent deletion produces a recorded outcome`);
    assert(!await db.prepare('SELECT id FROM product_images WHERE id = ?').bind(item.image).first(), `${kind}: concurrent deletion leaves no reference to the removed object`);
  }
  const retained = await fixture('retained-lock', 'gallery');
  await db.prepare("INSERT INTO product_images (id, product_id, source_url, position, created_at, updated_at) VALUES ('retained-lock-external', ?, 'https://cdn2-retail-images.kiotviet.vn/retained-lock', 0, ?, ?)")
    .bind(retained.product, stamp, stamp).run();
  const retainedPath = `/${retained.product}/images/retained-lock-external`;
  assert((await request(retainedPath, { ...env, DB: failingDatabase(db, 'release') })).status === 503, 'retained gallery lock release failure is visible');
  const retainedRetry = await request(retainedPath);
  const retainedBody = await retainedRetry.json() as { outcome: string; pending: number; retained: number };
  assert(retainedRetry.status === 202 && retainedBody.outcome === 'cleanup_pending' && retainedBody.pending === 0 && retainedBody.retained === 1,
    'retained gallery retry reports outstanding lock rather than success');
  await db.prepare("UPDATE sync_runs SET status = 'failed' WHERE id IN (SELECT id FROM image_cleanup_operations WHERE product_id = ?) AND status = 'running'").bind(retained.product).run();
  assert((await request(retainedPath)).status === 200, 'retained gallery succeeds after lock recovery');
  const product = await fixture('disabled-retry', 'product');
  const gallery = await fixture('disabled-retry', 'gallery');
  r2Failure = true;
  assert((await request(product.path)).status === 202, 'product cleanup failure is pending');
  assert((await request(gallery.path)).status === 202, 'gallery cleanup failure is pending');
  r2Failure = false;
  const disabled = { ...env, IMAGE_CLEANUP_ENABLED: 'false' };
  const [productRetry, galleryRetry] = await Promise.all([request(product.path, disabled), request(gallery.path, disabled)]);
  assert(productRetry.status === 202 && galleryRetry.status === 202 && !calls.includes(product.key) && !calls.includes(gallery.key),
    `disabled retry must report pending without R2 deletion (product ${productRetry.status}, gallery ${galleryRetry.status})`);
}
