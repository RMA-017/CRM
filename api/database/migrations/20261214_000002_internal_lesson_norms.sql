CREATE TABLE internal_lesson_norms (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  position_id INTEGER NOT NULL REFERENCES position_options(id) ON DELETE CASCADE,
  weekly_limit INTEGER NOT NULL CHECK (weekly_limit BETWEEN 1 AND 1000),
  PRIMARY KEY (organization_id, position_id)
);

ALTER TABLE internal_lesson_occurrences ADD COLUMN position_id INTEGER REFERENCES position_options(id) ON DELETE SET NULL;
CREATE SEQUENCE internal_lesson_norm_order;
ALTER TABLE internal_lessons ADD COLUMN norm_created_order BIGINT;
UPDATE internal_lessons SET norm_created_order=id;
SELECT setval('internal_lesson_norm_order',GREATEST(COALESCE((SELECT MAX(id) FROM internal_lessons),0),
  COALESCE((SELECT MAX(source_lesson_id) FROM internal_lesson_occurrences),0),1));
ALTER TABLE internal_lessons ALTER COLUMN norm_created_order SET DEFAULT nextval('internal_lesson_norm_order');
ALTER TABLE internal_lessons ALTER COLUMN norm_created_order SET NOT NULL;
ALTER TABLE internal_lesson_occurrences ADD COLUMN norm_added_order BIGINT;
UPDATE internal_lesson_occurrences SET norm_added_order=source_lesson_id;
ALTER TABLE internal_lesson_occurrences ALTER COLUMN norm_added_order SET NOT NULL;
UPDATE internal_lesson_occurrences o SET position_id = u.position_id
  FROM users u WHERE u.organization_id = o.organization_id AND u.id = o.specialist_id;
CREATE INDEX idx_internal_occurrence_norms ON internal_lesson_occurrences(organization_id, schedule_date, client_id, position_id) WHERE NOT removed;

CREATE FUNCTION set_internal_occurrence_position() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id = NEW.organization_id AND u.id = NEW.specialist_id;
    SELECT l.norm_created_order INTO NEW.norm_added_order FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
    NEW.norm_added_order := COALESCE(NEW.norm_added_order,nextval('internal_lesson_norm_order'));
  ELSIF NEW.specialist_id IS DISTINCT FROM OLD.specialist_id OR NEW.position_name IS DISTINCT FROM OLD.position_name THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id = NEW.organization_id AND u.id = NEW.specialist_id;
    IF NEW.position_id IS DISTINCT FROM OLD.position_id THEN NEW.norm_added_order := nextval('internal_lesson_norm_order'); END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER set_internal_occurrence_position BEFORE INSERT OR UPDATE ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION set_internal_occurrence_position();

INSERT INTO permissions(code,label,sort_order,is_active) VALUES
  ('appointments.lesson-norms.read','Read Lesson Norms',67,TRUE),
  ('appointments.lesson-norms.update','Manage Lesson Norms',68,TRUE)
ON CONFLICT(code) DO UPDATE SET label=EXCLUDED.label,sort_order=EXCLUDED.sort_order,is_active=TRUE;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM role_options r CROSS JOIN permissions p
WHERE r.is_admin AND r.is_active AND p.code IN ('appointments.lesson-norms.read','appointments.lesson-norms.update')
ON CONFLICT(role_id,permission_id) DO NOTHING;
