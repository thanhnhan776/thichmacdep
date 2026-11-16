-- These records are created by a trusted D1 batch. Direct database writers
-- must not fabricate or modify cleanup records.
CREATE TABLE gallery_removal_requests (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES image_cleanup_operations(id),
  bucket_id TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE gallery_removal_proofs (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES gallery_removal_requests(operation_id),
  product_id TEXT NOT NULL,
  image_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  r2_key TEXT,
  open INTEGER NOT NULL DEFAULT 1 CHECK (open IN (0, 1))
);
--> statement-breakpoint
CREATE TRIGGER gallery_request_guard BEFORE INSERT ON gallery_removal_requests BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM image_cleanup_operations o JOIN product_images i
      ON i.id = o.image_id AND i.product_id = o.product_id
    WHERE o.id = NEW.operation_id AND NEW.bucket_id <> ''
  ) THEN RAISE(ABORT, 'gallery target missing') END;
END;
--> statement-breakpoint
CREATE TRIGGER gallery_request_immutable BEFORE UPDATE ON gallery_removal_requests BEGIN
  SELECT RAISE(ABORT, 'gallery requests are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER gallery_request_no_delete BEFORE DELETE ON gallery_removal_requests BEGIN
  SELECT RAISE(ABORT, 'gallery requests are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER gallery_proof_guard BEFORE INSERT ON gallery_removal_proofs BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM gallery_removal_requests r JOIN image_cleanup_operations o ON o.id = r.operation_id
    WHERE r.operation_id = NEW.operation_id AND o.product_id = NEW.product_id AND o.image_id = NEW.image_id
      AND NEW.open = 1 AND NOT EXISTS (SELECT 1 FROM product_images i WHERE i.id = NEW.image_id)
  ) THEN RAISE(ABORT, 'invalid gallery proof') END;
END;
--> statement-breakpoint
CREATE TRIGGER gallery_proof_immutable BEFORE UPDATE ON gallery_removal_proofs BEGIN
  SELECT CASE WHEN OLD.open <> 1 OR NEW.open <> 0 OR NEW.operation_id <> OLD.operation_id
    OR NEW.product_id <> OLD.product_id OR NEW.image_id <> OLD.image_id
    OR NEW.source_url <> OLD.source_url OR NEW.r2_key IS NOT OLD.r2_key
    THEN RAISE(ABORT, 'gallery proofs are immutable') END;
END;
--> statement-breakpoint
CREATE TRIGGER gallery_proof_no_delete BEFORE DELETE ON gallery_removal_proofs BEGIN
  SELECT RAISE(ABORT, 'gallery proofs are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER gallery_delete_xlsx_guard BEFORE DELETE ON product_images
WHEN EXISTS (
  SELECT 1 FROM gallery_removal_requests r JOIN image_cleanup_operations o ON o.id = r.operation_id
  WHERE o.image_id = OLD.id AND o.product_id = OLD.product_id
    AND NOT EXISTS (SELECT 1 FROM gallery_removal_proofs p WHERE p.operation_id = r.operation_id)
) AND EXISTS (SELECT 1 FROM xlsx_product_images x WHERE x.image_id = OLD.id) BEGIN
  SELECT RAISE(ABORT, 'xlsx image ownership');
END;
--> statement-breakpoint
CREATE TRIGGER gallery_delete_capture AFTER DELETE ON product_images BEGIN
  INSERT INTO gallery_removal_proofs (operation_id, product_id, image_id, source_url, r2_key)
    SELECT o.id, OLD.product_id, OLD.id, OLD.source_url, OLD.r2_key
    FROM image_cleanup_operations o JOIN gallery_removal_requests r ON r.operation_id = o.id
    WHERE o.product_id = OLD.product_id AND o.image_id = OLD.id
      AND NOT EXISTS (SELECT 1 FROM gallery_removal_proofs p WHERE p.operation_id = o.id);
  INSERT INTO image_cleanup_intents (operation_id, bucket_id, object_key, state)
    SELECT p.operation_id, u.bucket_id, u.object_key, 'pending'
    FROM gallery_removal_proofs p
    JOIN gallery_removal_requests r ON r.operation_id = p.operation_id
    JOIN managed_uploads u ON u.bucket_id = r.bucket_id AND u.object_key = p.r2_key
      AND u.source_url = p.source_url AND u.owner_product_id = p.product_id AND u.state = 'ready'
    WHERE p.product_id = OLD.product_id AND p.image_id = OLD.id AND p.open = 1
      AND NOT EXISTS (SELECT 1 FROM image_cleanup_intents z WHERE z.operation_id = p.operation_id)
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
  UPDATE gallery_removal_proofs SET open = 0
    WHERE product_id = OLD.product_id AND image_id = OLD.id AND open = 1;
END;
--> statement-breakpoint
CREATE TRIGGER image_cleanup_gallery_proof_required BEFORE INSERT ON image_cleanup_intents BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM gallery_removal_proofs p JOIN gallery_removal_requests r ON r.operation_id = p.operation_id
    JOIN managed_uploads u ON u.bucket_id = r.bucket_id AND u.object_key = p.r2_key
      AND u.source_url = p.source_url AND u.owner_product_id = p.product_id
    WHERE p.operation_id = NEW.operation_id AND p.open = 1 AND u.bucket_id = NEW.bucket_id AND u.object_key = NEW.object_key
  ) THEN RAISE(ABORT, 'gallery removal proof required') END;
END;
