-- Existing lessons intentionally keep a null service until staff assigns one.
ALTER TABLE internal_lessons ADD COLUMN service_id INTEGER;
ALTER TABLE internal_lessons ADD CONSTRAINT fk_internal_lesson_service
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT;
ALTER TABLE internal_lesson_occurrences ADD COLUMN service_id INTEGER;
ALTER TABLE internal_lesson_occurrences ADD COLUMN service_name TEXT NOT NULL DEFAULT '';
ALTER TABLE internal_lesson_occurrences ADD CONSTRAINT fk_internal_occurrence_service
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT;
CREATE TABLE internal_lesson_service_norms (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL,
  weekly_limit INTEGER NOT NULL CHECK (weekly_limit BETWEEN 1 AND 1000),
  PRIMARY KEY (organization_id,service_id),
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_internal_occurrence_service_norms
  ON internal_lesson_occurrences(organization_id,schedule_date,client_id,service_id)
  WHERE NOT removed AND service_id IS NOT NULL;

-- Position is display metadata; changing it no longer changes norm ordering.
CREATE OR REPLACE FUNCTION set_internal_occurrence_position() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id=NEW.organization_id AND u.id=NEW.specialist_id;
    SELECT l.norm_created_order INTO NEW.norm_added_order FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
    NEW.norm_added_order:=COALESCE(NEW.norm_added_order,nextval('internal_lesson_norm_order'));
  ELSIF NEW.specialist_id IS DISTINCT FROM OLD.specialist_id OR NEW.position_name IS DISTINCT FROM OLD.position_name THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id=NEW.organization_id AND u.id=NEW.specialist_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION set_internal_occurrence_service() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.service_id IS NULL THEN
      SELECT l.service_id INTO NEW.service_id FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
    END IF;
    SELECT COALESCE(s.name,'') INTO NEW.service_name FROM service_catalog s WHERE s.organization_id=NEW.organization_id AND s.id=NEW.service_id;
    NEW.service_name:=COALESCE(NEW.service_name,'');
  ELSIF NEW.service_id IS DISTINCT FROM OLD.service_id THEN
    SELECT COALESCE(s.name,'') INTO NEW.service_name FROM service_catalog s WHERE s.organization_id=NEW.organization_id AND s.id=NEW.service_id;
    NEW.service_name:=COALESCE(NEW.service_name,'');
    NEW.norm_added_order:=nextval('internal_lesson_norm_order');
  END IF;
  RETURN NEW;
END;
$$;
-- Run before the completed-lesson guard so service changes are protected too.
CREATE TRIGGER a_set_internal_occurrence_service BEFORE INSERT OR UPDATE ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION set_internal_occurrence_service();

CREATE OR REPLACE FUNCTION protect_completed_internal_occurrence() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Preserve the existing client deletion cascade; the journal keeps its snapshots.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM clients c
    WHERE c.organization_id = OLD.organization_id AND c.id = OLD.client_id) THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.client_id, NEW.specialist_id, NEW.schedule_date, NEW.removed,
      NEW.client_name, NEW.specialist_name, NEW.position_name, NEW.source_lesson_id, NEW.service_id, NEW.service_name)
    IS NOT DISTINCT FROM (OLD.client_id, OLD.specialist_id, OLD.schedule_date, OLD.removed,
      OLD.client_name, OLD.specialist_name, OLD.position_name, OLD.source_lesson_id, OLD.service_id, OLD.service_name) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id = OLD.organization_id
    AND j.source_lesson_id = OLD.source_lesson_id AND j.source_client_id = OLD.client_id
    AND j.source_specialist_id = OLD.specialist_id AND j.schedule_date = OLD.schedule_date AND j.completed) THEN
    RAISE EXCEPTION 'LESSON_COMPLETED' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END;
$$;
