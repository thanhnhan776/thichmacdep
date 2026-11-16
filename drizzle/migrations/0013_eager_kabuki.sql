CREATE TABLE `managed_uploads` (
	`bucket_id` text NOT NULL,
	`object_key` text NOT NULL,
	`source_url` text NOT NULL,
	`owner_product_id` text,
	`state` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`bucket_id`, `object_key`),
	CONSTRAINT "managed_uploads_state_valid" CHECK("managed_uploads"."state" IN ('reserved', 'ready', 'retired'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `managed_uploads_source_url_unique` ON `managed_uploads` (`source_url`);
--> statement-breakpoint
CREATE TRIGGER managed_uploads_reserve BEFORE INSERT ON managed_uploads BEGIN
  SELECT CASE WHEN NEW.state <> 'reserved' OR NEW.owner_product_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM product_images WHERE source_url = NEW.source_url)
    THEN RAISE(ABORT, 'invalid upload reservation') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_uploads_immutable BEFORE UPDATE ON managed_uploads BEGIN
  SELECT CASE WHEN NEW.bucket_id <> OLD.bucket_id OR NEW.object_key <> OLD.object_key
    OR NEW.source_url <> OLD.source_url OR NEW.created_at <> OLD.created_at
    OR (OLD.owner_product_id IS NOT NULL AND NEW.owner_product_id IS NOT OLD.owner_product_id)
    OR (OLD.state = 'retired' AND NEW.state <> 'retired')
    OR (OLD.state = 'ready' AND NEW.state = 'reserved')
    THEN RAISE(ABORT, 'immutable upload identity') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_uploads_no_delete BEFORE DELETE ON managed_uploads BEGIN
  SELECT RAISE(ABORT, 'upload reservations are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER managed_images_insert BEFORE INSERT ON product_images
WHEN EXISTS (SELECT 1 FROM managed_uploads WHERE source_url = NEW.source_url) BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM managed_uploads WHERE source_url = NEW.source_url
    AND state = 'ready' AND (owner_product_id IS NULL OR owner_product_id = NEW.product_id))
    THEN RAISE(ABORT, 'managed upload unavailable') END;
  UPDATE managed_uploads SET owner_product_id = NEW.product_id
    WHERE source_url = NEW.source_url AND owner_product_id IS NULL;
END;
--> statement-breakpoint
CREATE TRIGGER managed_images_update BEFORE UPDATE OF source_url, product_id ON product_images
WHEN EXISTS (SELECT 1 FROM managed_uploads WHERE source_url = NEW.source_url) BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM managed_uploads WHERE source_url = NEW.source_url
    AND state = 'ready' AND (owner_product_id IS NULL OR owner_product_id = NEW.product_id))
    THEN RAISE(ABORT, 'managed upload unavailable') END;
  UPDATE managed_uploads SET owner_product_id = NEW.product_id
    WHERE source_url = NEW.source_url AND owner_product_id IS NULL;
END;
