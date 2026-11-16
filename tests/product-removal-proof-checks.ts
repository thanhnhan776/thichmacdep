function assert(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

export async function checkProductRemovalProof(db: D1Database, now: Date): Promise<void> {
  const product = 'product-proof-test';
  const bucket = 'test-products-bucket';
  const timestamp = now.toISOString();
  await db.prepare('INSERT INTO products (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').bind(product, product, 'Proof', timestamp, timestamp).run();
  const keys = ['33333333-3333-4333-8333-333333333333.jpg', '44444444-4444-4444-8444-444444444444.jpg'];
  for (const [index, key] of keys.entries()) {
    const url = `https://images.example.test/${key}`;
    await db.prepare("INSERT INTO managed_uploads (bucket_id, object_key, source_url, state, created_at) VALUES (?, ?, ?, 'reserved', ?)").bind(bucket, key, url, timestamp).run();
    await db.prepare("UPDATE managed_uploads SET state = 'ready' WHERE bucket_id = ? AND object_key = ?").bind(bucket, key).run();
    await db.prepare('INSERT INTO product_images (id, product_id, source_url, r2_key, position, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)').bind(`proof-${index}`, product, url, key, timestamp, timestamp).run();
  }
  await db.prepare('INSERT INTO product_images (id, product_id, source_url, r2_key, position, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)').bind('proof-duplicate', product, `https://images.example.test/${keys[0]}`, keys[0], timestamp, timestamp).run();
  await db.prepare("INSERT INTO xlsx_product_images (product_id, source_url, image_id, position, created_by_xlsx) VALUES (?, 'https://cdn2-retail-images.kiotviet.vn/xlsx-link', 'proof-0', 0, 0)").bind(product).run();
  await db.batch([
    db.prepare("INSERT INTO image_cleanup_operations (id, product_id, image_id, created_at) VALUES ('product-proof-operation', ?, NULL, ?)").bind(product, timestamp),
    db.prepare("INSERT INTO product_removal_requests (operation_id, bucket_id) VALUES ('product-proof-operation', ?)").bind(bucket),
    db.prepare('DELETE FROM products WHERE id = ?').bind(product),
  ]);
  const snapshots = await db.prepare("SELECT image_id FROM product_removal_images WHERE operation_id = 'product-proof-operation'").all();
  const intents = await db.prepare("SELECT object_key FROM image_cleanup_intents WHERE operation_id = 'product-proof-operation'").all<{ object_key: string }>();
  assert(snapshots.results.length === 3, 'product deletion snapshots all images before cascade');
  assert(intents.results.length === 2 && keys.every(key => intents.results.some(row => row.object_key === key)), 'product deletion creates distinct owned intents after cascade');
  assert(!!await db.prepare("SELECT operation_id FROM product_removal_proofs WHERE operation_id = 'product-proof-operation' AND open = 0").first(), 'product removal proof is closed');
}
