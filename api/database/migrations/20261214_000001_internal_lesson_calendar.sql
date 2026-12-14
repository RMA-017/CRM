ALTER TABLE internal_lessons
  ADD COLUMN starts_on DATE NOT NULL DEFAULT date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date,
  ADD COLUMN ends_on DATE,
  ADD COLUMN generated_until DATE;

CREATE TABLE internal_lesson_occurrences (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  series_id INTEGER REFERENCES internal_lessons(id) ON DELETE SET NULL,
  source_lesson_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  specialist_id INTEGER NOT NULL,
  schedule_date DATE NOT NULL,
  client_name TEXT NOT NULL,
  specialist_name TEXT NOT NULL,
  position_name TEXT NOT NULL DEFAULT '',
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (organization_id, client_id) REFERENCES clients(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, specialist_id) REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, source_lesson_id, schedule_date)
);
CREATE INDEX idx_internal_occurrences_client_date ON internal_lesson_occurrences(organization_id, client_id, schedule_date);
CREATE INDEX idx_internal_occurrences_specialist_date ON internal_lesson_occurrences(organization_id, specialist_id, schedule_date);
ALTER TABLE internal_lesson_completions ADD COLUMN occurrence_id INTEGER REFERENCES internal_lesson_occurrences(id) ON DELETE SET NULL;
CREATE INDEX idx_internal_completion_occurrence ON internal_lesson_completions(organization_id, occurrence_id);

CREATE FUNCTION materialize_internal_lesson_calendar(org INTEGER, through_date DATE) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  -- Already materialized weeks need no organization-wide write lock.
  IF NOT EXISTS (SELECT 1 FROM internal_lessons l WHERE l.organization_id = org
    AND l.starts_on <= through_date
    AND GREATEST(l.starts_on, COALESCE(l.generated_until + 1, l.starts_on)) <= LEAST(through_date, COALESCE(l.ends_on, through_date)))
    THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('caregiver-roster:' || org::text, 0));
  INSERT INTO internal_lesson_occurrences
    (organization_id, series_id, source_lesson_id, client_id, specialist_id, schedule_date, client_name, specialist_name, position_name)
  SELECT l.organization_id, l.id, l.id, l.client_id, l.specialist_id, day::date,
    concat_ws(' ', c.first_name, c.last_name, c.middle_name), COALESCE(NULLIF(TRIM(u.full_name), ''), u.username), COALESCE(p.label, '')
  FROM internal_lessons l
  JOIN clients c ON c.organization_id = l.organization_id AND c.id = l.client_id
  JOIN users u ON u.organization_id = l.organization_id AND u.id = l.specialist_id
  LEFT JOIN position_options p ON p.id = u.position_id AND p.organization_id = u.organization_id
  CROSS JOIN LATERAL generate_series(GREATEST(l.starts_on, COALESCE(l.generated_until + 1, l.starts_on)),
    LEAST(through_date, COALESCE(l.ends_on, through_date)), interval '1 day') day
  WHERE l.organization_id = org AND EXTRACT(ISODOW FROM day)::smallint = ANY(l.week_days)
  ON CONFLICT (organization_id, source_lesson_id, schedule_date) DO NOTHING;
  UPDATE internal_lessons SET generated_until = GREATEST(COALESCE(generated_until, starts_on - 1), through_date)
  WHERE organization_id = org AND (generated_until IS NULL OR generated_until < through_date);
END;
$$;

-- Establish the current week, without inventing earlier pending schedules.
SELECT materialize_internal_lesson_calendar(id,
  date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date + 6) FROM organizations;
UPDATE internal_lesson_completions j SET occurrence_id = o.id
FROM internal_lesson_occurrences o WHERE o.organization_id = j.organization_id
  AND o.source_lesson_id = j.source_lesson_id AND o.client_id = j.source_client_id
  AND o.specialist_id = j.source_specialist_id AND o.schedule_date = j.schedule_date;

CREATE FUNCTION protect_completed_internal_occurrence() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Preserve the existing client deletion cascade; the journal keeps its snapshots.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM clients c
    WHERE c.organization_id = OLD.organization_id AND c.id = OLD.client_id) THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.client_id, NEW.specialist_id, NEW.schedule_date, NEW.removed,
      NEW.client_name, NEW.specialist_name, NEW.position_name, NEW.source_lesson_id)
    IS NOT DISTINCT FROM (OLD.client_id, OLD.specialist_id, OLD.schedule_date, OLD.removed,
      OLD.client_name, OLD.specialist_name, OLD.position_name, OLD.source_lesson_id) THEN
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
CREATE TRIGGER protect_completed_internal_occurrence BEFORE UPDATE OR DELETE ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION protect_completed_internal_occurrence();

ALTER TABLE internal_lessons ALTER COLUMN starts_on SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date;
-- Older clients cannot rewrite or remove the recurring rule behind dated history.
CREATE FUNCTION protect_internal_calendar_rule() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.client_id,NEW.specialist_id,NEW.week_days) IS DISTINCT FROM (OLD.client_id,OLD.specialist_id,OLD.week_days)
      THEN RAISE EXCEPTION 'CALENDAR_REQUIRED' USING ERRCODE = 'P0001'; END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM internal_lesson_clients e WHERE e.organization_id = OLD.organization_id AND e.client_id = OLD.client_id)
    AND EXISTS (SELECT 1 FROM internal_lesson_occurrences o WHERE o.organization_id = OLD.organization_id AND o.series_id = OLD.id)
    THEN RAISE EXCEPTION 'CALENDAR_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER protect_internal_calendar_rule BEFORE UPDATE OR DELETE ON internal_lessons
  FOR EACH ROW EXECUTE FUNCTION protect_internal_calendar_rule();
