CREATE TABLE `image_cleanup_intents` (
	`operation_id` text NOT NULL,
	`bucket_id` text NOT NULL,
	`object_key` text NOT NULL,
	`state` text NOT NULL,
	`last_error` text,
	PRIMARY KEY(`operation_id`, `bucket_id`, `object_key`),
	FOREIGN KEY (`operation_id`) REFERENCES `image_cleanup_operations`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "image_cleanup_intents_state_valid" CHECK("image_cleanup_intents"."state" IN ('pending', 'complete'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `image_cleanup_intents_object_unique` ON `image_cleanup_intents` (`bucket_id`,`object_key`);--> statement-breakpoint
CREATE TABLE `image_cleanup_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`image_id` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TRIGGER image_cleanup_intent_guard BEFORE INSERT ON image_cleanup_intents BEGIN
  SELECT CASE WHEN NEW.state <> 'pending' OR NOT EXISTS (
    SELECT 1 FROM managed_uploads u JOIN image_cleanup_operations o ON o.id = NEW.operation_id
    WHERE u.bucket_id = NEW.bucket_id AND u.object_key = NEW.object_key AND u.state = 'ready'
      AND u.owner_product_id = o.product_id
      AND NOT EXISTS (SELECT 1 FROM product_images i WHERE i.source_url = u.source_url OR i.r2_key = u.object_key)
      AND NOT EXISTS (SELECT 1 FROM xlsx_product_images x WHERE x.source_url = u.source_url)
  ) THEN RAISE(ABORT, 'cleanup intent not eligible') END;
END;
--> statement-breakpoint
CREATE TRIGGER image_cleanup_intent_fence AFTER INSERT ON image_cleanup_intents BEGIN
  UPDATE managed_uploads SET state = 'retired' WHERE bucket_id = NEW.bucket_id AND object_key = NEW.object_key;
END;
--> statement-breakpoint
CREATE TRIGGER image_cleanup_intent_immutable BEFORE UPDATE ON image_cleanup_intents BEGIN
  SELECT CASE WHEN NEW.operation_id <> OLD.operation_id OR NEW.bucket_id <> OLD.bucket_id
    OR NEW.object_key <> OLD.object_key OR (OLD.state = 'complete' AND NEW.state <> 'complete')
    THEN RAISE(ABORT, 'immutable cleanup intent') END;
END;
--> statement-breakpoint
CREATE TRIGGER image_cleanup_intent_no_delete BEFORE DELETE ON image_cleanup_intents BEGIN
  SELECT RAISE(ABORT, 'cleanup intents are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER image_cleanup_operation_immutable BEFORE UPDATE ON image_cleanup_operations BEGIN
  SELECT RAISE(ABORT, 'cleanup operations are immutable');
END;
--> statement-breakpoint
CREATE TRIGGER image_cleanup_operation_no_delete BEFORE DELETE ON image_cleanup_operations BEGIN
  SELECT RAISE(ABORT, 'cleanup operations are permanent');
END;
--> statement-breakpoint
CREATE TRIGGER managed_retirement_guard BEFORE UPDATE OF state ON managed_uploads
WHEN NEW.state = 'retired' AND OLD.state <> 'retired' BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM image_cleanup_intents
    WHERE bucket_id = NEW.bucket_id AND object_key = NEW.object_key AND state = 'pending')
    THEN RAISE(ABORT, 'retirement requires intent') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_variant_insert_fence BEFORE INSERT ON product_variant_images BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM product_images i JOIN managed_uploads u ON u.source_url = i.source_url
    WHERE i.id = NEW.image_id AND u.state <> 'ready')
    THEN RAISE(ABORT, 'managed upload unavailable') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_variant_update_fence BEFORE UPDATE OF image_id ON product_variant_images BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM product_images i JOIN managed_uploads u ON u.source_url = i.source_url
    WHERE i.id = NEW.image_id AND u.state <> 'ready')
    THEN RAISE(ABORT, 'managed upload unavailable') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_xlsx_insert_fence BEFORE INSERT ON xlsx_product_images BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM managed_uploads u WHERE u.state <> 'ready'
    AND (u.source_url = NEW.source_url OR u.source_url = (SELECT source_url FROM product_images WHERE id = NEW.image_id)))
    THEN RAISE(ABORT, 'managed upload unavailable') END;
END;
--> statement-breakpoint
CREATE TRIGGER managed_xlsx_update_fence BEFORE UPDATE OF source_url, image_id ON xlsx_product_images BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM managed_uploads u WHERE u.state <> 'ready'
    AND (u.source_url = NEW.source_url OR u.source_url = (SELECT source_url FROM product_images WHERE id = NEW.image_id)))
    THEN RAISE(ABORT, 'managed upload unavailable') END;
END;
