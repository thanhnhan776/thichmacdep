-- Extend the alias fence and cleanup proof predicates to trusted Misa image hosts.
-- Misa hosts are independent external services, like the trusted KiotViet hosts.
DROP TRIGGER IF EXISTS managed_alias_intent_guard;
--> statement-breakpoint
DROP TRIGGER IF EXISTS managed_alias_image_insert;
--> statement-breakpoint
DROP TRIGGER IF EXISTS managed_alias_image_update;
--> statement-breakpoint
DROP TRIGGER IF EXISTS managed_alias_xlsx_insert;
--> statement-breakpoint
DROP TRIGGER IF EXISTS managed_alias_xlsx_update;
--> statement-breakpoint
DROP TRIGGER IF EXISTS gallery_delete_capture;
--> statement-breakpoint
DROP VIEW IF EXISTS product_cleanup_eligible;
--> statement-breakpoint
CREATE TRIGGER managed_alias_intent_guard BEFORE INSERT ON image_cleanup_intents BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.bucket_id = NEW.bucket_id AND t.object_key = NEW.object_key
      AND (lower(t.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(t.source_url) GLOB 'https://misa.vn/*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(t.source_url), 9), '/') = instr(substr(lower(t.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(t.source_url), 9, 1) <> '.'
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(t.source_url, '#') = 0
      ))
  ) OR EXISTS (
    SELECT 1 FROM product_images i
    WHERE NOT (
      (i.r2_key IS NULL AND (lower(i.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(i.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(i.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(i.source_url) GLOB 'https://misa.vn/*'
        AND instr(i.source_url, '?') = 0
        AND instr(i.source_url, '#') = 0
      ) OR (
        lower(i.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(i.source_url), 9), '/') = instr(substr(lower(i.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(i.source_url), 9, instr(substr(lower(i.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(i.source_url), 9, 1) <> '.'
        AND substr(lower(i.source_url), 9, instr(substr(lower(i.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(i.source_url, '?') = 0
        AND instr(i.source_url, '#') = 0
      ) OR (
        lower(i.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(i.source_url, '#') = 0
      )))
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = NEW.bucket_id
        AND p.target_key = NEW.object_key AND p.peer_url = i.source_url
        AND (i.r2_key IS NULL OR i.r2_key = p.peer_key))
    )
  ) OR EXISTS (
    SELECT 1 FROM xlsx_product_images x
    WHERE NOT (
      (lower(x.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(x.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(x.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(x.source_url) GLOB 'https://misa.vn/*'
        AND instr(x.source_url, '?') = 0
        AND instr(x.source_url, '#') = 0
      ) OR (
        lower(x.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(x.source_url), 9), '/') = instr(substr(lower(x.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(x.source_url), 9, instr(substr(lower(x.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(x.source_url), 9, 1) <> '.'
        AND substr(lower(x.source_url), 9, instr(substr(lower(x.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(x.source_url, '?') = 0
        AND instr(x.source_url, '#') = 0
      ) OR (
        lower(x.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(x.source_url, '#') = 0
      ))
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = NEW.bucket_id
        AND p.target_key = NEW.object_key AND p.peer_url = x.source_url)
    )
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_image_insert BEFORE INSERT ON product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (
      (lower(t.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(t.source_url) GLOB 'https://misa.vn/*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(t.source_url), 9), '/') = instr(substr(lower(t.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(t.source_url), 9, 1) <> '.'
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(t.source_url, '#') = 0
      ))
      OR NOT (
        (NEW.r2_key IS NULL AND (lower(NEW.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(NEW.source_url) GLOB 'https://misa.vn/*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(NEW.source_url), 9), '/') = instr(substr(lower(NEW.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(NEW.source_url), 9, 1) <> '.'
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(NEW.source_url, '#') = 0
      )))
        OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
          AND p.target_key = t.object_key AND p.peer_url = NEW.source_url
          AND (NEW.r2_key IS NULL OR NEW.r2_key = p.peer_key))
      )
    )
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_image_update BEFORE UPDATE OF source_url, r2_key ON product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (
      (lower(t.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(t.source_url) GLOB 'https://misa.vn/*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(t.source_url), 9), '/') = instr(substr(lower(t.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(t.source_url), 9, 1) <> '.'
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(t.source_url, '#') = 0
      ))
      OR NOT (
        (NEW.r2_key IS NULL AND (lower(NEW.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(NEW.source_url) GLOB 'https://misa.vn/*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(NEW.source_url), 9), '/') = instr(substr(lower(NEW.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(NEW.source_url), 9, 1) <> '.'
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(NEW.source_url, '#') = 0
      )))
        OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
          AND p.target_key = t.object_key AND p.peer_url = NEW.source_url
          AND (NEW.r2_key IS NULL OR NEW.r2_key = p.peer_key))
      )
    )
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_xlsx_insert BEFORE INSERT ON xlsx_product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (
      (lower(t.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(t.source_url) GLOB 'https://misa.vn/*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(t.source_url), 9), '/') = instr(substr(lower(t.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(t.source_url), 9, 1) <> '.'
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(t.source_url, '#') = 0
      ))
      OR NOT (
        (lower(NEW.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(NEW.source_url) GLOB 'https://misa.vn/*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(NEW.source_url), 9), '/') = instr(substr(lower(NEW.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(NEW.source_url), 9, 1) <> '.'
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(NEW.source_url, '#') = 0
      ))
        OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
          AND p.target_key = t.object_key AND p.peer_url = NEW.source_url)
      )
    )
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_xlsx_update BEFORE UPDATE OF source_url, image_id ON xlsx_product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (
      (lower(t.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(t.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(t.source_url) GLOB 'https://misa.vn/*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(t.source_url), 9), '/') = instr(substr(lower(t.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(t.source_url), 9, 1) <> '.'
        AND substr(lower(t.source_url), 9, instr(substr(lower(t.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(t.source_url, '?') = 0
        AND instr(t.source_url, '#') = 0
      ) OR (
        lower(t.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(t.source_url, '#') = 0
      ))
      OR NOT (
        (lower(NEW.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(NEW.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(NEW.source_url) GLOB 'https://misa.vn/*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(NEW.source_url), 9), '/') = instr(substr(lower(NEW.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(NEW.source_url), 9, 1) <> '.'
        AND substr(lower(NEW.source_url), 9, instr(substr(lower(NEW.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(NEW.source_url, '?') = 0
        AND instr(NEW.source_url, '#') = 0
      ) OR (
        lower(NEW.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(NEW.source_url, '#') = 0
      ))
        OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
          AND p.target_key = t.object_key AND p.peer_url = NEW.source_url)
      )
    )
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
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
      AND NOT (lower(u.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(u.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(u.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(u.source_url) GLOB 'https://misa.vn/*'
        AND instr(u.source_url, '?') = 0
        AND instr(u.source_url, '#') = 0
      ) OR (
        lower(u.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(u.source_url), 9), '/') = instr(substr(lower(u.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(u.source_url), 9, instr(substr(lower(u.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(u.source_url), 9, 1) <> '.'
        AND substr(lower(u.source_url), 9, instr(substr(lower(u.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(u.source_url, '?') = 0
        AND instr(u.source_url, '#') = 0
      ) OR (
        lower(u.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(u.source_url, '#') = 0
      ))
      AND NOT EXISTS (SELECT 1 FROM product_images i WHERE i.source_url = u.source_url OR i.r2_key = u.object_key)
      AND NOT EXISTS (SELECT 1 FROM xlsx_product_images x WHERE x.source_url = u.source_url)
      AND NOT EXISTS (
        SELECT 1 FROM product_images i WHERE NOT (
          (i.r2_key IS NULL AND (lower(i.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(i.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(i.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(i.source_url) GLOB 'https://misa.vn/*'
        AND instr(i.source_url, '?') = 0
        AND instr(i.source_url, '#') = 0
      ) OR (
        lower(i.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(i.source_url), 9), '/') = instr(substr(lower(i.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(i.source_url), 9, instr(substr(lower(i.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(i.source_url), 9, 1) <> '.'
        AND substr(lower(i.source_url), 9, instr(substr(lower(i.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(i.source_url, '?') = 0
        AND instr(i.source_url, '#') = 0
      ) OR (
        lower(i.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(i.source_url, '#') = 0
      )))
          OR EXISTS (SELECT 1 FROM managed_safe_peers peer WHERE peer.target_bucket = u.bucket_id
            AND peer.target_key = u.object_key AND peer.peer_url = i.source_url
            AND (i.r2_key IS NULL OR i.r2_key = peer.peer_key))
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM xlsx_product_images x WHERE NOT (
          (lower(x.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(x.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(x.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(x.source_url) GLOB 'https://misa.vn/*'
        AND instr(x.source_url, '?') = 0
        AND instr(x.source_url, '#') = 0
      ) OR (
        lower(x.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(x.source_url), 9), '/') = instr(substr(lower(x.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(x.source_url), 9, instr(substr(lower(x.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(x.source_url), 9, 1) <> '.'
        AND substr(lower(x.source_url), 9, instr(substr(lower(x.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(x.source_url, '?') = 0
        AND instr(x.source_url, '#') = 0
      ) OR (
        lower(x.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(x.source_url, '#') = 0
      ))
          OR EXISTS (SELECT 1 FROM managed_safe_peers peer WHERE peer.target_bucket = u.bucket_id
            AND peer.target_key = u.object_key AND peer.peer_url = x.source_url)
        )
      );
  UPDATE gallery_removal_proofs SET open = 0
    WHERE product_id = OLD.product_id AND image_id = OLD.id AND open = 1;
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
  AND NOT (lower(u.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(u.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(u.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(u.source_url) GLOB 'https://misa.vn/*'
        AND instr(u.source_url, '?') = 0
        AND instr(u.source_url, '#') = 0
      ) OR (
        lower(u.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(u.source_url), 9), '/') = instr(substr(lower(u.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(u.source_url), 9, instr(substr(lower(u.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(u.source_url), 9, 1) <> '.'
        AND substr(lower(u.source_url), 9, instr(substr(lower(u.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(u.source_url, '?') = 0
        AND instr(u.source_url, '#') = 0
      ) OR (
        lower(u.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(u.source_url, '#') = 0
      ))
  AND NOT EXISTS (SELECT 1 FROM product_images i WHERE i.source_url = u.source_url OR i.r2_key = u.object_key)
  AND NOT EXISTS (SELECT 1 FROM xlsx_product_images x WHERE x.source_url = u.source_url)
  AND NOT EXISTS (
    SELECT 1 FROM product_images i WHERE NOT (
      (i.r2_key IS NULL AND (lower(i.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(i.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(i.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(i.source_url) GLOB 'https://misa.vn/*'
        AND instr(i.source_url, '?') = 0
        AND instr(i.source_url, '#') = 0
      ) OR (
        lower(i.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(i.source_url), 9), '/') = instr(substr(lower(i.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(i.source_url), 9, instr(substr(lower(i.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(i.source_url), 9, 1) <> '.'
        AND substr(lower(i.source_url), 9, instr(substr(lower(i.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(i.source_url, '?') = 0
        AND instr(i.source_url, '#') = 0
      ) OR (
        lower(i.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(i.source_url, '#') = 0
      )))
      OR EXISTS (SELECT 1 FROM managed_safe_peers peer WHERE peer.target_bucket = u.bucket_id
        AND peer.target_key = u.object_key AND peer.peer_url = i.source_url
        AND (i.r2_key IS NULL OR i.r2_key = peer.peer_key))
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM xlsx_product_images x WHERE NOT (
      (lower(x.source_url) GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR lower(x.source_url) GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR lower(x.source_url) GLOB 'https://cdn-images.kiotviet.vn/*'
        OR (
        lower(x.source_url) GLOB 'https://misa.vn/*'
        AND instr(x.source_url, '?') = 0
        AND instr(x.source_url, '#') = 0
      ) OR (
        lower(x.source_url) GLOB 'https://*.misa.vn/*'
        AND instr(substr(lower(x.source_url), 9), '/') = instr(substr(lower(x.source_url), 9), '.misa.vn/') + 8
        AND substr(lower(x.source_url), 9, instr(substr(lower(x.source_url), 9), '/') - 1) NOT GLOB '*[^a-z0-9.-]*'
        AND substr(lower(x.source_url), 9, 1) <> '.'
        AND substr(lower(x.source_url), 9, instr(substr(lower(x.source_url), 9), '/') - 1) NOT GLOB '*..*'
        AND instr(x.source_url, '?') = 0
        AND instr(x.source_url, '#') = 0
      ) OR (
        lower(x.source_url) GLOB 'https://eshopappg3.misacdn.net/*'
        AND instr(x.source_url, '#') = 0
      ))
      OR EXISTS (SELECT 1 FROM managed_safe_peers peer WHERE peer.target_bucket = u.bucket_id
        AND peer.target_key = u.object_key AND peer.peer_url = x.source_url)
    )
  );
