CREATE TRIGGER move_visit_token BEFORE UPDATE OF branch_id ON visits
FOR EACH ROW WHEN (OLD.branch_id IS DISTINCT FROM NEW.branch_id)
EXECUTE FUNCTION allocate_visit_token();
