-- Product snapshots and proofs are written by trusted D1 transactions only.
CREATE TABLE product_removal_requests (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES image_cleanup_operations(id),
  bucket_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE product_removal_images (
  operation_id TEXT NOT NULL REFERENCES product_removal_requests(operation_id),
  image_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  r2_key TEXT,
  PRIMARY KEY (operation_id, image_id)
);
--> statement-breakpoint
CREATE TABLE product_removal_proofs (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES product_removal_requests(operation_id),
  product_id TEXT NOT NULL,
  open INTEGER NOT NULL DEFAULT 1 CHECK (open IN (0, 1))
);
--> statement-breakpoint
CREATE TRIGGER product_removal_request_guard BEFORE INSERT ON product_removal_requests BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM image_cleanup_operations o JOIN products p ON p.id = o.product_id
    WHERE o.id = NEW.operation_id AND o.image_id IS NULL AND NEW.bucket_id <> ''
  ) THEN RAISE(ABORT, 'product target missing') END;
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_request_immutable BEFORE UPDATE ON product_removal_requests BEGIN
  SELECT RAISE(ABORT, 'product requests are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_request_no_delete BEFORE DELETE ON product_removal_requests BEGIN
  SELECT RAISE(ABORT, 'product requests are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_images_immutable BEFORE UPDATE ON product_removal_images BEGIN
  SELECT RAISE(ABORT, 'product snapshots are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_images_no_delete BEFORE DELETE ON product_removal_images BEGIN
  SELECT RAISE(ABORT, 'product snapshots are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_proof_guard BEFORE INSERT ON product_removal_proofs BEGIN
  SELECT CASE WHEN NEW.open <> 1 OR NOT EXISTS (
    SELECT 1 FROM product_removal_requests r JOIN image_cleanup_operations o ON o.id = r.operation_id
    WHERE r.operation_id = NEW.operation_id AND o.product_id = NEW.product_id AND o.image_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM products WHERE id = NEW.product_id)
  ) THEN RAISE(ABORT, 'invalid product proof') END;
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_proof_immutable BEFORE UPDATE ON product_removal_proofs BEGIN
  SELECT CASE WHEN OLD.open <> 1 OR NEW.open <> 0 OR NEW.operation_id <> OLD.operation_id
    OR NEW.product_id <> OLD.product_id THEN RAISE(ABORT, 'product proofs are immutable') END;
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_proof_no_delete BEFORE DELETE ON product_removal_proofs BEGIN
  SELECT RAISE(ABORT, 'product proofs are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_snapshot BEFORE DELETE ON products BEGIN
  INSERT INTO product_removal_images (operation_id, image_id, source_url, r2_key)
    SELECT r.operation_id, i.id, i.source_url, i.r2_key FROM product_removal_requests r
    JOIN image_cleanup_operations o ON o.id = r.operation_id
    JOIN product_images i ON i.product_id = OLD.id
    WHERE o.product_id = OLD.id AND o.image_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM product_removal_proofs p WHERE p.operation_id = r.operation_id);
END;
--> statement-breakpoint
CREATE VIEW product_cleanup_eligible AS
SELECT DISTINCT p.operation_id, u.bucket_id, u.object_key
FROM product_removal_proofs p
JOIN product_removal_requests r ON r.operation_id = p.operation_id
JOIN product_removal_images s ON s.operation_id = p.operation_id
JOIN managed_uploads u ON u.bucket_id = r.bucket_id AND u.object_key = s.r2_key
  AND u.source_url = s.source_url AND u.owner_product_id = p.product_id AND u.state = 'ready'
WHERE p.open = 1
  AND NOT (u.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
    OR u.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
    OR u.source_url GLOB 'https://cdn-images.kiotviet.vn/*')
  AND NOT EXISTS (SELECT 1 FROM product_images i WHERE i.source_url = u.source_url OR i.r2_key = u.object_key)
  AND NOT EXISTS (SELECT 1 FROM xlsx_product_images x WHERE x.source_url = u.source_url)
  AND NOT EXISTS (
    SELECT 1 FROM product_images i WHERE NOT (
      (i.r2_key IS NULL AND (i.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR i.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR i.source_url GLOB 'https://cdn-images.kiotviet.vn/*'))
      OR EXISTS (SELECT 1 FROM managed_safe_peers peer WHERE peer.target_bucket = u.bucket_id
        AND peer.target_key = u.object_key AND peer.peer_url = i.source_url
        AND (i.r2_key IS NULL OR i.r2_key = peer.peer_key))
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM xlsx_product_images x WHERE NOT (
      x.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR x.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR x.source_url GLOB 'https://cdn-images.kiotviet.vn/*'
      OR EXISTS (SELECT 1 FROM managed_safe_peers peer WHERE peer.target_bucket = u.bucket_id
        AND peer.target_key = u.object_key AND peer.peer_url = x.source_url)
    )
  );
--> statement-breakpoint
DROP TRIGGER image_cleanup_gallery_proof_required;
--> statement-breakpoint
CREATE TRIGGER image_cleanup_removal_proof_required BEFORE INSERT ON image_cleanup_intents BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM gallery_removal_proofs p JOIN gallery_removal_requests r ON r.operation_id = p.operation_id
    JOIN managed_uploads u ON u.bucket_id = r.bucket_id AND u.object_key = p.r2_key
      AND u.source_url = p.source_url AND u.owner_product_id = p.product_id
    WHERE p.operation_id = NEW.operation_id AND p.open = 1 AND u.bucket_id = NEW.bucket_id AND u.object_key = NEW.object_key
  ) AND NOT EXISTS (
    SELECT 1 FROM product_cleanup_eligible e WHERE e.operation_id = NEW.operation_id
      AND e.bucket_id = NEW.bucket_id AND e.object_key = NEW.object_key
  ) THEN RAISE(ABORT, 'removal proof required') END;
END;
--> statement-breakpoint
CREATE TRIGGER product_removal_capture AFTER DELETE ON products BEGIN
  INSERT INTO product_removal_proofs (operation_id, product_id)
    SELECT r.operation_id, OLD.id FROM product_removal_requests r
    JOIN image_cleanup_operations o ON o.id = r.operation_id
    WHERE o.product_id = OLD.id AND o.image_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM product_removal_proofs p WHERE p.operation_id = r.operation_id);
  INSERT INTO image_cleanup_intents (operation_id, bucket_id, object_key, state)
    SELECT e.operation_id, e.bucket_id, e.object_key, 'pending' FROM product_cleanup_eligible e
    JOIN product_removal_proofs p ON p.operation_id = e.operation_id WHERE p.product_id = OLD.id;
  UPDATE product_removal_proofs SET open = 0 WHERE product_id = OLD.id AND open = 1;
END;
