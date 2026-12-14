# Dated internal school schedule

Deploy the API and frontend together and apply `20261214_000001_internal_lesson_calendar.sql` before starting the updated API:

```bash
cd /var/www/aaron-crm/api
node --env-file=.env scripts/migrate.mjs
```

- Previous/next buttons select a dated calendar week. Weekday badges show completed/total for that week. Empty placeholders do not count.
- The migration snapshots existing weekly rules into the current Tashkent week. It preserves the original journal and its audit events, attaches current-week marks, and does not invent pending schedules for older weeks.
- `internal_lessons` contains recurring rules with effective start/end dates. `internal_lesson_occurrences` contains dated lessons and name/position snapshots. Week materialization is incremental and idempotent, with an organization lock only when new dates need generation.
- Creation repeats selected weekdays starting today, or from the selected future week. Calendar requests can look up to two years ahead; export ranges are limited to one year per request.
- Editing/deleting one occurrence affects only that date, including a pending past date. Dragging moves only one occurrence within its week. A move onto another date of the same rule is rejected; an independent extra lesson can be created with +.
- The editor offers single occurrence or this-and-following scope. Future scope splits the recurring rule at the selected date, never before today, while retaining the old rule's existing end boundary. Earlier dated lessons keep their original identities and snapshots.
- Multi-selection remains available. Bulk actions apply this-and-following scope from the earliest selected date for each recurring rule. Selecting several cards of the same rule does not duplicate the rule. Untouched weekdays remain unchanged. Clearing the last day is rejected; use delete explicitly. Group operations commit together or roll back together.
- A completed occurrence has a green edge and cannot be edited, moved, or removed. Both the service and a database trigger enforce this. Remove its journal mark first; it becomes pending and can then be changed. If an affected group contains a completed occurrence, the entire operation is rejected.
- Deletions leave internal removed markers to prevent automatic regeneration. They disappear from the schedule and planned export; journal events are retained. Removing a caregiver roster entry stops its recurring rules and removes future pending occurrences while preserving earlier plans and completed occurrences.
- Excel export asks for a period and exports all planned dated occurrences in it, with date, child ID, child, specialist, position and status. The internal journal export remains the factual attendance report.
- School bot menus read dated occurrences. New callback identifiers distinguish occurrences from old recurring-rule IDs; old buttons refresh their screen instead of marking a different occurrence. Historical journal-only entries remain available.


The revision counter protects against concurrent edits. Existing read APIs remain for compatibility; legacy rule rewrites are rejected with `CALENDAR_REQUIRED` after migration. Historical applied migrations remain unchanged. Therapy appointment planner behavior is unchanged.

Validation: `pnpm run quality` in `api` and `web`. Calendar tests run the actual migrations, SQL functions and service operations against an isolated PGlite PostgreSQL database without connecting to production.
