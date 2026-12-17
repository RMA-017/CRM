# Dated internal school schedule

Deploy the API and frontend together and apply `20261214_000001_internal_lesson_calendar.sql` before starting the updated API:

```bash
cd /var/www/aaron-crm/api
node --env-file=.env scripts/migrate.mjs
```

- Previous/next buttons select a dated calendar week. Weekday badges show completed/total for that week. Empty placeholders do not count.
- While a week or saved schedule reloads, keep the existing grid mounted and inert with
  a loading indicator. This preserves page height and horizontal scroll instead of
  collapsing the document and resetting the user's scroll position.
- The migration snapshots existing weekly rules into the current Tashkent week. It preserves the original journal and its audit events, attaches current-week marks, and does not invent pending schedules for older weeks.
- `internal_lessons` contains recurring rules with effective start/end dates. `internal_lesson_occurrences` contains dated lessons and name/position snapshots. Week materialization is incremental and idempotent, with an organization lock only when new dates need generation.
- Creating with single scope adds exactly one selected date. Creating with future scope repeats selected weekdays starting today, or from the selected future week. Calendar requests can look up to two years ahead; export ranges are limited to one year per request.
- Editing/deleting one occurrence affects only that date, including a pending past date. Dragging moves only one occurrence within its week. A move onto another date of the same rule is rejected; an independent extra lesson can be created with +.
- Editing a recurring lesson offers two scopes: only the selected week, or that week and subsequent pending lessons. Both use the selected weekdays; earlier weeks remain unchanged. Confirmed occurrences are retained.
- In the single-lesson editor, checked weekdays select the lessons to edit or delete.
  Unchecked weekdays retain their existing lessons, IDs, attributes and attendance.
  The editor sends `targetWeekDays` on both edit and delete requests; an empty selection
  disables both buttons instead of deleting the group. The scope controls whether the
  selected weekdays change only in this week or also in subsequent weeks.
  The preview uses the same target weekdays when replacing projected counts. Callers
  without `targetWeekDays`, including the bulk editor, retain their existing semantics.
- Week-only editing creates a bounded override. The unedited future continuation retains its existing occurrence IDs, snapshots, completion marks and norm ordering. New dates beyond the previous generation horizon retain the original future pattern.
- Logical group IDs connect overrides and continuations, so later future-scope edits affect subsequent versions of the same group. Independently created schedules remain separate, even for the same child and specialist. Finite groups keep their known end boundary.
- Single-click selects the matching group including confirmed cards; double-click opens its editor. Confirmed weekdays are dimmed and disabled. Save/Delete on a confirmed card shows the localized journal-first alert. Pending recurring cards default to selected-week scope. Single-date lessons retain single-date editing.
- Multi-selection remains available. Bulk actions apply from the selected week forward and deduplicate logical groups. Clearing the last day is rejected; use delete explicitly. Group operations commit together or roll back together.
- A completed occurrence has a green edge and cannot be edited, moved, or removed. Both the service and a database trigger enforce this. Remove its journal mark first; it becomes pending and can then be changed. Mixed group operations preserve completed occurrences and update/delete only the pending occurrences. A selection containing only completed occurrences is rejected. Preserved marks keep their original source identity and cannot be duplicated by the replacement rule.
- Deletions leave internal removed markers to prevent automatic regeneration. They disappear from the schedule and planned export; journal events are retained. Removing a caregiver roster entry stops its recurring rules and removes future pending occurrences while preserving earlier plans and completed occurrences.
- Excel export asks for a period and exports all planned dated occurrences in it, with date, child ID, child, specialist, position, service and status. The internal journal export remains the factual attendance report.
- School bot menus read dated occurrences. New callback identifiers distinguish occurrences from old recurring-rule IDs; old buttons refresh their screen instead of marking a different occurrence. Historical journal-only entries remain available.


The revision counter protects against concurrent edits. Existing read APIs remain for compatibility; legacy rule rewrites are rejected with `CALENDAR_REQUIRED` after migration. Historical applied migrations remain unchanged. Therapy appointment planner behavior is unchanged.

Validation: `pnpm run quality` in `api` and `web`. Calendar tests run the actual migrations, SQL functions and service operations against an isolated PGlite PostgreSQL database without connecting to production.

## Service-based weekly norms

Apply all pending migrations with the command above, including
`20261214_000004_internal_lesson_services.sql`, before restarting the updated API.
Deploy the frontend and API together. No import scripts or data reimport are required.

The service selector uses `/services` catalog IDs. A new lesson requires an active service
from the same organization; the service need not match the specialist's position. Position
labels and the position-display toggle remain unchanged.

Existing lessons intentionally have no service until staff assigns it in the individual
editor or bulk editor. They remain visible and editable, and are excluded from service
norms until assigned. Week and future edits preserve earlier weeks;
completed lessons retain the existing journal-first protection. Service names are captured
with the dated occurrence, while counting always uses the service ID.

Appointments > Lesson Norms (`/appointments/lesson-norms`) now manages per-service limits.
Previously entered position norms are retained in the legacy database table for preservation
but no longer affect warnings. Administrators enter service limits manually. Existing norm
read/update permissions still apply.

Warnings apply only to the current Tashkent week. Pending and completed occurrences are
counted per child and service across all specialists, before any specialist filter. Only
additions above the configured limit receive the 14px warning badge. Services without a
configured limit and unclassified legacy lessons have no warning. Renaming a service does
not reset or split its count. Changing a specialist's position has no effect on counts.

Calendar reads and norm previews share service resolution. An occurrence's explicit service
always wins. If missing, use its completed journal snapshot, then its directly linked
classified rule only when organization, group, child, specialist and date range match.
This includes retained legacy confirmed lessons after classifying their group, without
rewriting attendance snapshots. Unmarking and remarking do not drop the weekly count.
Unrelated rules and genuinely unclassified lessons never supply a guessed service.
No new database migration is needed for this read-time resolution.

The query restricts counting to the displayed children and current-week dates.
Rule creation order and occurrence identity determine which additions exceed the
limit. Moving between weekdays preserves ordering; changing a card's service gives it a
new position in the new service group.

The editor debounces an advisory preview; it excludes replaced cards/series and never
blocks saving for exceeded norms. Excel export includes the service alongside the preserved
position field. Therapy planner logic is unchanged.

## Journal service column and filter

Apply `20261214_000005_internal_journal_services.sql` before starting the API.
Completion records snapshot the assigned service ID and name. The migration copies services
only from an exact matching dated occurrence; historical records without a known service
remain blank. Duplicate completion callbacks preserve the snapshot; a new mark after removing
the mark and changing the lesson captures the newly assigned service.

The journal table and Excel export include Service Name. The filter submits `serviceId`;
list and export share the same service/date/person conditions. Catalog renames and service
deactivation do not rewrite historical names or prevent filtering those records. The selected
service's current catalog name is used for its filter option.

## Selected-week editing deployment

Apply `20261214_000006_internal_lesson_groups.sql` with the normal migration command,
then deploy the matching API and frontend. The migration establishes group identities for
existing rules and dated occurrences without changing dates, statuses or journal records.

## Caregiver Telegram notices

Apply `20261214_000007_caregiver_lesson_notifications.sql` and restart the API.
Explicit school lesson creation and deletion enqueue caregiver notices in the same transaction
as the schedule change. Edits, moves, automatic week generation and internal version replacement
never enqueue notices. Weekdays for a single child/specialist/service in one operation are
grouped into one message per verified Telegram account. Retained completed occurrences are
excluded from deletion details. Unmaterialized future recurrence dates are included when a
future rule is deleted.

The compact message has five lines: created/deleted, date period, specialist, service and weekdays. Child identity stays in the internal payload for recipient routing but is omitted from the message.
The account's current bot language selects Russian or Uzbek. Accounts must have a verified
caregiver contact matching an active caregiver assigned to that child in the same organization.
Recipients are rechecked immediately before sending, including private-chat ownership, /stop,
phone changes, reassignment and bot/organization activity.

The standalone-message worker polls every three seconds, processes up to four deliveries
concurrently, retries transient/rate-limit errors, and marks revoked recipients as skipped.
It does not edit inline menus. Outbox operation/group/account uniqueness prevents ordinary
queue duplication. As with Telegram's other sends, an ambiguous network result after delivery
can still be retried; exactly-once external delivery is not guaranteed.

## Calendar performance audit

Apply `20261214_000008_internal_calendar_generation_performance.sql` with the standard
migration command. Calendar generation uses a partial index for unfinished rules and does
not advance old finished rules' generation horizons on every subsequent week. An active
journal effective-date index supports its default today view and filtered period exports.

Calendar Excel reads skip norm-warning ranking because those warnings are not exported.
The frontend refresh waits for options to finish before requesting the calendar, avoiding
a redundant request that previously started and was then aborted during each refresh.

Local isolated PGlite check: 401 active rules, 2,000 ended rules, 15,603 dated occurrences,
30 warmed selected-child reads per phase. Median before/after: 4.46/3.94 ms; p95:
9.15/6.93 ms. These are local SQL/service measurements, not production HTTP timings or a
50-user production load test. Browser request verification showed one options request and
one calendar request per refresh after the change. No live Telegram messages were sent.
