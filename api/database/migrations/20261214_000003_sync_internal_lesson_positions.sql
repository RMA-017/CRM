CREATE FUNCTION sync_internal_lesson_specialist_position() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE internal_lesson_occurrences o
  SET position_id = NEW.position_id,
      position_name = COALESCE((SELECT p.label FROM position_options p
        WHERE p.organization_id = NEW.organization_id AND p.id = NEW.position_id), '')
  WHERE o.organization_id = NEW.organization_id AND o.specialist_id = NEW.id
    AND o.schedule_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
    AND NOT o.removed AND o.position_id IS DISTINCT FROM NEW.position_id
    AND NOT EXISTS (SELECT 1 FROM internal_lesson_completions j
      WHERE j.organization_id=o.organization_id AND j.source_lesson_id=o.source_lesson_id
        AND j.source_client_id=o.client_id AND j.source_specialist_id=o.specialist_id
        AND j.schedule_date=o.schedule_date AND j.completed);
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_internal_lesson_specialist_position AFTER UPDATE OF position_id ON users
  FOR EACH ROW WHEN (OLD.position_id IS DISTINCT FROM NEW.position_id)
  EXECUTE FUNCTION sync_internal_lesson_specialist_position();

-- Repair already materialized pending lessons after earlier staff edits.
UPDATE internal_lesson_occurrences o
SET position_id=u.position_id, position_name=COALESCE(p.label,'')
FROM users u LEFT JOIN position_options p ON p.organization_id=u.organization_id AND p.id=u.position_id
WHERE o.organization_id=u.organization_id AND o.specialist_id=u.id
  AND o.schedule_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
  AND NOT o.removed AND o.position_id IS DISTINCT FROM u.position_id
  AND NOT EXISTS (SELECT 1 FROM internal_lesson_completions j
    WHERE j.organization_id=o.organization_id AND j.source_lesson_id=o.source_lesson_id
      AND j.source_client_id=o.client_id AND j.source_specialist_id=o.specialist_id
      AND j.schedule_date=o.schedule_date AND j.completed);
