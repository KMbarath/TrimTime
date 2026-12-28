DROP TRIGGER capture_visit_terms ON visit_services;
DROP TRIGGER capture_appointment_terms ON appointments;
DROP FUNCTION capture_visit_terms();
DROP FUNCTION capture_appointment_terms();
DROP FUNCTION service_terms_snapshot(uuid,uuid[],jsonb);
ALTER TABLE visit_services DROP COLUMN booked_service;
ALTER TABLE appointments DROP COLUMN service_snapshot;
ALTER TABLE services DROP COLUMN description;
