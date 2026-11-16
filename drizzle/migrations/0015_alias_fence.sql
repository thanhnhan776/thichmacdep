-- Only exact registered keys under the same bucket and URL root can be
-- distinguished from a target without making assumptions about URL aliases.
CREATE VIEW managed_safe_peers AS
SELECT t.bucket_id AS target_bucket, t.object_key AS target_key,
       p.source_url AS peer_url, p.object_key AS peer_key
FROM managed_uploads t JOIN managed_uploads p ON p.bucket_id = t.bucket_id
WHERE p.object_key <> t.object_key AND p.state = 'ready'
  AND t.source_url = replace(t.source_url, t.object_key, '') || t.object_key
  AND p.source_url = replace(p.source_url, p.object_key, '') || p.object_key
  AND replace(t.source_url, t.object_key, '') = replace(p.source_url, p.object_key, '');
--> statement-breakpoint
CREATE TRIGGER managed_alias_intent_guard BEFORE INSERT ON image_cleanup_intents BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.bucket_id = NEW.bucket_id AND t.object_key = NEW.object_key
      AND (t.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR t.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR t.source_url GLOB 'https://cdn-images.kiotviet.vn/*')
  ) OR EXISTS (
    SELECT 1 FROM product_images i
    WHERE NOT (
      (i.r2_key IS NULL AND (i.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR i.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR i.source_url GLOB 'https://cdn-images.kiotviet.vn/*'))
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = NEW.bucket_id
        AND p.target_key = NEW.object_key AND p.peer_url = i.source_url
        AND (i.r2_key IS NULL OR i.r2_key = p.peer_key))
    )
  ) OR EXISTS (
    SELECT 1 FROM xlsx_product_images x
    WHERE NOT (
      x.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR x.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR x.source_url GLOB 'https://cdn-images.kiotviet.vn/*'
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = NEW.bucket_id
        AND p.target_key = NEW.object_key AND p.peer_url = x.source_url)
    )
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_image_insert BEFORE INSERT ON product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (t.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn-images.kiotviet.vn/*' OR NOT (
      (NEW.r2_key IS NULL AND (NEW.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR NEW.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR NEW.source_url GLOB 'https://cdn-images.kiotviet.vn/*'))
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
        AND p.target_key = t.object_key AND p.peer_url = NEW.source_url
        AND (NEW.r2_key IS NULL OR NEW.r2_key = p.peer_key))
    ))
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_image_update BEFORE UPDATE OF source_url, r2_key ON product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (t.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn-images.kiotviet.vn/*' OR NOT (
      (NEW.r2_key IS NULL AND (NEW.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
        OR NEW.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
        OR NEW.source_url GLOB 'https://cdn-images.kiotviet.vn/*'))
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
        AND p.target_key = t.object_key AND p.peer_url = NEW.source_url
        AND (NEW.r2_key IS NULL OR NEW.r2_key = p.peer_key))
    ))
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_xlsx_insert BEFORE INSERT ON xlsx_product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (t.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn-images.kiotviet.vn/*' OR NOT (
      NEW.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR NEW.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR NEW.source_url GLOB 'https://cdn-images.kiotviet.vn/*'
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
        AND p.target_key = t.object_key AND p.peer_url = NEW.source_url)
    ))
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_alias_xlsx_update BEFORE UPDATE OF source_url, image_id ON xlsx_product_images BEGIN
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM managed_uploads t WHERE t.state = 'retired' AND (t.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR t.source_url GLOB 'https://cdn-images.kiotviet.vn/*' OR NOT (
      NEW.source_url GLOB 'https://cdn2-retail-images.kiotviet.vn/*'
      OR NEW.source_url GLOB 'https://cdn1-retail-images.kiotviet.vn/*'
      OR NEW.source_url GLOB 'https://cdn-images.kiotviet.vn/*'
      OR EXISTS (SELECT 1 FROM managed_safe_peers p WHERE p.target_bucket = t.bucket_id
        AND p.target_key = t.object_key AND p.peer_url = NEW.source_url)
    ))
  ) THEN RAISE(ABORT, 'ambiguous image reference') END;
END;
