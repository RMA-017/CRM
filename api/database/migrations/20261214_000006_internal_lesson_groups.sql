-- Keep one logical lesson group across week-only overrides and subsequent schedule versions.
ALTER TABLE internal_lessons ADD COLUMN group_id INTEGER;
UPDATE internal_lessons SET group_id=id;
ALTER TABLE internal_lessons ALTER COLUMN group_id SET NOT NULL;
CREATE FUNCTION set_internal_lesson_group() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.group_id:=COALESCE(NEW.group_id,NEW.id); RETURN NEW; END;
$$;
CREATE TRIGGER set_internal_lesson_group BEFORE INSERT ON internal_lessons FOR EACH ROW EXECUTE FUNCTION set_internal_lesson_group();
ALTER TABLE internal_lesson_occurrences ADD COLUMN group_id INTEGER;
UPDATE internal_lesson_occurrences o SET group_id=COALESCE(l.group_id,o.source_lesson_id)
FROM (SELECT id,group_id FROM internal_lessons) l WHERE l.id=o.series_id;
UPDATE internal_lesson_occurrences SET group_id=source_lesson_id WHERE group_id IS NULL;
ALTER TABLE internal_lesson_occurrences ALTER COLUMN group_id SET NOT NULL;
CREATE FUNCTION set_internal_occurrence_group() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  SELECT l.group_id INTO NEW.group_id FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
  NEW.group_id:=COALESCE(NEW.group_id,NEW.source_lesson_id); RETURN NEW;
END;
$$;
CREATE TRIGGER a_set_internal_occurrence_group BEFORE INSERT ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION set_internal_occurrence_group();
CREATE INDEX idx_internal_rule_group ON internal_lessons(organization_id,group_id,starts_on);
CREATE INDEX idx_internal_occurrence_group_date ON internal_lesson_occurrences(organization_id,group_id,schedule_date) WHERE NOT removed;
