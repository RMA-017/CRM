// Legacy occurrences can have no service even after their retained group
// is classified. Resolve that missing value for reads without rewriting attendance
// history or replacing an explicitly recorded service.
export const inheritedLessonServiceJoin = `LEFT JOIN internal_lessons inherited_rule
  ON o.service_id IS NULL AND inherited_rule.organization_id=o.organization_id AND inherited_rule.id=o.series_id
  AND inherited_rule.group_id=o.group_id AND inherited_rule.client_id=o.client_id AND inherited_rule.specialist_id=o.specialist_id
  AND o.schedule_date >= inherited_rule.starts_on AND (inherited_rule.ends_on IS NULL OR o.schedule_date <= inherited_rule.ends_on)
LEFT JOIN internal_lesson_completions inherited_mark
  ON o.service_id IS NULL AND inherited_mark.organization_id=o.organization_id AND inherited_mark.completed
  AND inherited_mark.source_lesson_id=o.source_lesson_id AND inherited_mark.source_client_id=o.client_id
  AND inherited_mark.source_specialist_id=o.specialist_id AND inherited_mark.schedule_date=o.schedule_date
LEFT JOIN service_catalog inherited_catalog
  ON inherited_catalog.organization_id=inherited_rule.organization_id AND inherited_catalog.id=inherited_rule.service_id`;

export const resolvedLessonServiceId = "COALESCE(o.service_id,inherited_mark.service_id,inherited_rule.service_id)";
export const resolvedLessonServiceName = `CASE WHEN o.service_id IS NOT NULL THEN o.service_name
  WHEN inherited_mark.service_id IS NOT NULL THEN inherited_mark.service_name
  ELSE COALESCE(inherited_catalog.name,o.service_name) END`;
