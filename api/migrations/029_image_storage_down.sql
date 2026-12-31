-- Refuse destructive rollback until new assets have been exported and migrated.
DO $$ BEGIN
 IF EXISTS(SELECT FROM image_assets) OR EXISTS(SELECT FROM salon_photos WHERE storage_provider='postgres')
 THEN RAISE EXCEPTION 'Migrate image assets before rollback'; END IF;
END $$;
DROP TABLE image_bytes,image_assets,image_budget;
DROP TRIGGER remove_photo ON salon_photos;
CREATE TRIGGER remove_photo AFTER DELETE ON salon_photos FOR EACH ROW EXECUTE FUNCTION queue_photo_cleanup();
DROP INDEX salon_photo_collection;
ALTER TABLE salon_photos DROP CONSTRAINT photo_owner_key, DROP COLUMN storage_provider;
