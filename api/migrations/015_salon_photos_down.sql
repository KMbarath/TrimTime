DROP TRIGGER IF EXISTS remove_photo ON salon_photos;
DROP TABLE IF EXISTS photo_cleanup;
DROP TABLE IF EXISTS salon_photos;
DROP FUNCTION IF EXISTS queue_photo_cleanup();
