-- Journal service snapshots survive rule edits, deactivation and roster removal.
ALTER TABLE internal_lesson_completions ADD COLUMN service_id INTEGER;
ALTER TABLE internal_lesson_completions ADD COLUMN service_name TEXT NOT NULL DEFAULT '';
ALTER TABLE internal_lesson_completions ADD CONSTRAINT fk_internal_completion_service
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT;
UPDATE internal_lesson_completions j SET service_id=o.service_id,service_name=o.service_name
FROM internal_lesson_occurrences o
WHERE o.organization_id=j.organization_id AND o.id=j.occurrence_id
  AND o.source_lesson_id=j.source_lesson_id AND o.client_id=j.source_client_id
  AND o.specialist_id=j.source_specialist_id AND o.schedule_date=j.schedule_date
  AND o.service_id IS NOT NULL;
CREATE INDEX idx_internal_journal_service_date
  ON internal_lesson_completions(organization_id,service_id,(COALESCE(journal_date,schedule_date))) WHERE completed;
