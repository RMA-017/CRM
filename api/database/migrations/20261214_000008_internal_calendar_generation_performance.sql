-- Exclude finished historical versions from recurring calendar generation scans.
CREATE INDEX idx_internal_rules_to_generate ON internal_lessons(organization_id,starts_on)
  WHERE ends_on IS NULL OR generated_until IS NULL OR generated_until < ends_on;

CREATE OR REPLACE FUNCTION materialize_internal_lesson_calendar(org INTEGER, through_date DATE) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  -- Already materialized weeks need no organization-wide write lock.
  IF NOT EXISTS (SELECT 1 FROM internal_lessons l WHERE l.organization_id = org
    AND (l.ends_on IS NULL OR l.generated_until IS NULL OR l.generated_until < l.ends_on)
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
  WHERE l.organization_id = org AND (l.ends_on IS NULL OR l.generated_until IS NULL OR l.generated_until < l.ends_on) AND l.starts_on <= through_date AND EXTRACT(ISODOW FROM day)::smallint = ANY(l.week_days)
  ON CONFLICT (organization_id, source_lesson_id, schedule_date) DO NOTHING;
  UPDATE internal_lessons SET generated_until = GREATEST(COALESCE(generated_until, starts_on - 1), LEAST(through_date,COALESCE(ends_on,through_date)))
  WHERE organization_id = org AND starts_on <= through_date
    AND (ends_on IS NULL OR generated_until IS NULL OR generated_until < ends_on)
    AND LEAST(through_date,COALESCE(ends_on,through_date)) >= starts_on
    AND (generated_until IS NULL OR generated_until < LEAST(through_date,COALESCE(ends_on,through_date)));
END;
$$;

-- Default journal view and period exports filter by the effective lesson date.
CREATE INDEX idx_internal_journal_active_date
  ON internal_lesson_completions(organization_id,(COALESCE(journal_date,schedule_date)) DESC,id DESC) WHERE completed;
