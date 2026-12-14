import pool from "../../config/db.js";
import { executeTransaction } from "../../lib/db-utils.js";
import { botToday, isBotDate, shiftBotDate } from "../telegram-bot/telegram-calendar.js";
import { normalizeInternalLesson } from "./internal-lessons.service.js";
import { validateLesson, lessonActionPermission } from "./internal-lesson-actions.service.js";
import { attachLessonNormWarnings } from "./internal-lesson-norms.service.js";

function fail(code, statusCode = 409) { throw Object.assign(new Error(code), { statusCode }); }
export function calendarWeek(date) {
  if (!isBotDate(date)) fail("INVALID_DATE_RANGE", 400);
  const day = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  return shiftBotDate(date, 1 - day);
}
function validateRange(from, to) {
  if (!isBotDate(from) || !isBotDate(to) || from > to || to > shiftBotDate(botToday(), 730)
    || to > shiftBotDate(from, 366)) fail("INVALID_DATE_RANGE", 400);
}
export async function ensureInternalLessonCalendar({ organizationId, throughDate, db = pool }) {
  if (!isBotDate(throughDate) || throughDate > shiftBotDate(botToday(), 730)) fail("INVALID_DATE_RANGE", 400);
  await db.query("SELECT materialize_internal_lesson_calendar($1,$2::date)", [organizationId, throughDate > botToday() ? throughDate : botToday()]);
}

export async function listInternalLessonCalendar({ organizationId, clientId = null, specialistId = null,
  dateFrom = calendarWeek(botToday()), dateTo = shiftBotDate(dateFrom, 6), exportAll = false, db = pool }) {
  validateRange(dateFrom, dateTo);
  if (!clientId && !specialistId && !exportAll) fail("SELECT_FILTER", 400);
  await ensureInternalLessonCalendar({ organizationId, throughDate: dateTo, db });
  const { rows } = await db.query(`SELECT o.id, o.revision, o.series_id AS "seriesId",
    o.client_id AS "clientId", o.specialist_id AS "specialistId", o.schedule_date::text AS "scheduleDate",
    ARRAY[EXTRACT(ISODOW FROM o.schedule_date)::smallint] AS "weekDays",
    COALESCE(l.week_days, ARRAY[EXTRACT(ISODOW FROM o.schedule_date)::smallint]) AS "seriesWeekDays",
    o.service_id AS "serviceId", o.service_name AS "serviceName",
    o.client_name AS "clientName", o.specialist_name AS "specialistName", o.position_name AS "positionName",
    EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id = o.organization_id
      AND j.source_lesson_id = o.source_lesson_id AND j.source_client_id = o.client_id
      AND j.source_specialist_id = o.specialist_id AND j.schedule_date = o.schedule_date AND j.completed) AS completed
    FROM internal_lesson_occurrences o LEFT JOIN internal_lessons l ON l.organization_id = o.organization_id AND l.id = o.series_id
    WHERE o.organization_id = $1 AND NOT o.removed AND o.schedule_date BETWEEN $2::date AND $3::date
      AND ($4::integer IS NULL OR o.client_id = $4) AND ($5::integer IS NULL OR o.specialist_id = $5)
    ORDER BY o.schedule_date, o.id`, [organizationId, dateFrom, dateTo, clientId, specialistId]);
  const items = await attachLessonNormWarnings({ organizationId, items: rows, dateFrom, dateTo, db });
  return { items: items.map((row) => ({ ...row, completionByDay: { [row.weekDays[0]]: row.completed } })), dateFrom, dateTo };
}

async function insertSeries(db, organizationId, input, start, end = null) {
  const { rows } = await db.query(`INSERT INTO internal_lessons
    (organization_id,client_id,specialist_id,week_days,starts_on,ends_on,service_id) VALUES ($1,$2,$3,$4::smallint[],$5::date,$6::date,$7) RETURNING id`,
    [organizationId, input.clientId, input.specialistId, input.weekDays, start, end, input.serviceId || null]);
  return rows[0].id;
}
async function validateService(db, organizationId, serviceId, previousServiceId = null) {
  if (!serviceId) return;
  const { rows } = await db.query(`SELECT id,is_active FROM service_catalog WHERE organization_id=$1 AND id=$2 FOR SHARE`, [organizationId, serviceId]);
  if (!rows.length || (!rows[0].is_active && serviceId !== previousServiceId)) fail("INVALID_SERVICE",400);
}
async function completedIds(db, organizationId, ids) {
  const { rows } = await db.query(`SELECT o.id FROM internal_lesson_occurrences o
    JOIN internal_lesson_completions j ON j.organization_id = o.organization_id AND j.source_lesson_id = o.source_lesson_id
      AND j.source_client_id = o.client_id AND j.source_specialist_id = o.specialist_id AND j.schedule_date = o.schedule_date
    WHERE o.organization_id = $1 AND o.id = ANY($2::integer[]) AND j.completed`, [organizationId, ids]);
  return new Set(rows.map(row => row.id));
}
export async function performCalendarAction({ organizationId, action, db = null }) {
  if (!db) return executeTransaction((connection) => performCalendarAction({ organizationId, action, db: connection }));
  if (!lessonActionPermission(action.kind)) fail("INVALID_ACTION", 400);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`caregiver-roster:${organizationId}`]);
  const today = botToday();
  const week = calendarWeek(action.weekStart || today);
  const through = shiftBotDate(week, 6);
  await ensureInternalLessonCalendar({ organizationId, throughDate: through, db });
  if (action.kind === "create") {
    const input = normalizeInternalLesson(action.input);
    if (!input.serviceId) fail("SERVICE_REQUIRED",400);
    await validateService(db,organizationId,input.serviceId);
    await validateLesson(db, organizationId, { client_id: input.clientId, specialist_id: input.specialistId, week_days: input.weekDays });
    await insertSeries(db, organizationId, input, week > today ? week : today);
    await ensureInternalLessonCalendar({ organizationId, throughDate: through, db });
    return { changed: 1 };
  }
  if (!Array.isArray(action.items) || !action.items.length || new Set(action.items.map((item) => item.id)).size !== action.items.length) fail("INVALID_ACTION", 400);
  let selected = [];
  for (const selection of [...action.items].sort((a, b) => a.id - b.id)) {
    const { rows } = await db.query(`SELECT o.*, o.schedule_date::text AS date,
      l.week_days AS series_days, l.generated_until::text AS horizon, l.ends_on::text AS series_end
      FROM internal_lesson_occurrences o LEFT JOIN internal_lessons l ON l.organization_id = o.organization_id AND l.id = o.series_id
      WHERE o.organization_id = $1 AND o.id = $2 AND NOT o.removed FOR UPDATE OF o`, [organizationId, selection.id]);
    if (!rows[0] || rows[0].revision !== selection.revision) fail("DATA_CHANGED");
    selected.push(rows[0]);
  }
  const completedSelection = await completedIds(db, organizationId, selected.map(row => row.id));
  if (action.kind.startsWith("bulk")) selected = selected.filter(row => !completedSelection.has(row.id));
  else if (completedSelection.size) fail("LESSON_COMPLETED");
  if (!selected.length) fail("LESSON_COMPLETED");
  selected.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const scope = action.kind === "move" ? "single" : action.scope || (action.kind.startsWith("bulk") ? "future" : "single");
  const deleting = ["delete", "bulkDelete"].includes(action.kind);
  const handled = new Set();
  let changed = 0;
  for (const row of selected) {
    if (scope === "future" && !row.series_id && row.date < today) continue;
    if (scope === "future" && row.series_id && handled.has(row.series_id)) continue;
    const previous = { ...row, week_days: row.series_days || [new Date(`${row.date}T12:00:00Z`).getUTCDay() || 7] };
    let input = null;
    if (!deleting) {
      if (action.kind === "move") {
        if (action.fromDay !== (new Date(`${row.date}T12:00:00Z`).getUTCDay() || 7)) fail("DATA_CHANGED");
        input = { clientId: row.client_id, specialistId: row.specialist_id, serviceId: row.service_id, weekDays: [action.toDay] };
      } else if (action.kind === "update") input = normalizeInternalLesson({ serviceId: row.service_id, ...action.input });
      else {
        const days = [...new Set([...(action.weekDays || previous.week_days), ...(action.addDays || [])])]
          .filter((day) => !action.removeDays?.includes(day)).sort((a, b) => a - b);
        input = normalizeInternalLesson({ clientId: row.client_id, specialistId: action.specialistId || row.specialist_id, serviceId: action.serviceId || row.service_id, weekDays: days });
        if (!action.serviceId && !action.specialistId && !action.weekDays && !action.addDays?.length && !action.removeDays?.length) fail("INVALID_ACTION", 400);
      }
      if (row.service_id && !input.serviceId) fail("SERVICE_REQUIRED",400);
      await validateService(db,organizationId,input.serviceId,row.service_id);
      await validateLesson(db, organizationId, { client_id: input.clientId, specialist_id: input.specialistId, week_days: input.weekDays }, previous);
    }
    if (scope === "future" && row.series_id) {
      const anchors = selected.filter((item) => item.series_id === row.series_id).map((item) => item.date).sort();
      const cutoff = anchors[0] < today ? today : anchors[0];
      if (row.series_end && row.series_end < cutoff) fail("SERIES_ENDED");
      const { rows: affected } = await db.query(`SELECT id,schedule_date::text AS date FROM internal_lesson_occurrences
        WHERE organization_id = $1 AND series_id = $2 AND schedule_date >= $3::date AND NOT removed FOR UPDATE`,
        [organizationId, row.series_id, cutoff]);
      const protectedIds = await completedIds(db, organizationId, affected.map(item => item.id));
      const pendingIds = affected.filter(item => !protectedIds.has(item.id)).map(item => item.id);
      const protectedDates = affected.filter(item => protectedIds.has(item.id)).map(item => item.date);
      await db.query(`UPDATE internal_lessons SET ends_on = LEAST(COALESCE(ends_on,$3::date - 1),$3::date - 1)
        WHERE organization_id = $1 AND id = $2`, [organizationId, row.series_id, cutoff]);
      await db.query(`UPDATE internal_lesson_occurrences SET removed = TRUE
        WHERE organization_id = $1 AND id = ANY($2::integer[])`, [organizationId, pendingIds]);
      const replacementId = !deleting ? await insertSeries(db, organizationId, input, cutoff, row.series_end) : null;
      const horizon = row.horizon && row.horizon > through ? row.horizon : through;
      await ensureInternalLessonCalendar({ organizationId, throughDate: horizon, db });
      // A retained confirmed occurrence already occupies that series date; do not create a pending duplicate.
      if (replacementId && protectedDates.length) await db.query(`UPDATE internal_lesson_occurrences SET removed=TRUE
        WHERE organization_id=$1 AND series_id=$2 AND schedule_date=ANY($3::date[]) AND NOT removed`, [organizationId,replacementId,protectedDates]);
      // Re-associate preserved completed cards without touching their source IDs, dates or snapshots.
      if (replacementId) await db.query(`UPDATE internal_lesson_occurrences o SET series_id=$3
        WHERE o.organization_id=$1 AND o.series_id=$2 AND NOT o.removed AND o.schedule_date >= $4::date
          AND EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id=o.organization_id
            AND j.source_lesson_id=o.source_lesson_id AND j.source_client_id=o.client_id
            AND j.source_specialist_id=o.specialist_id AND j.schedule_date=o.schedule_date AND j.completed)`,
        [organizationId,row.series_id,replacementId,calendarWeek(cutoff)]);
      handled.add(row.series_id);
      changed += pendingIds.length;
    } else if (deleting) {
      await db.query("UPDATE internal_lesson_occurrences SET removed = TRUE WHERE organization_id = $1 AND id = $2", [organizationId, row.id]);
      changed++;
    } else {
      if (input.weekDays.length !== 1) fail("SINGLE_DAY_REQUIRED", 400);
      const date = shiftBotDate(calendarWeek(row.date), input.weekDays[0] - 1);
      await db.query(`UPDATE internal_lesson_occurrences o SET client_id = $3, specialist_id = $4, schedule_date = $5::date, service_id = $6,
        client_name = (SELECT concat_ws(' ', first_name,last_name,middle_name) FROM clients WHERE organization_id = $1 AND id = $3),
        specialist_name = (SELECT COALESCE(NULLIF(TRIM(full_name),''),username) FROM users WHERE organization_id = $1 AND id = $4),
        position_name = COALESCE((SELECT p.label FROM users u LEFT JOIN position_options p ON p.id = u.position_id
          WHERE u.organization_id = $1 AND u.id = $4),'') WHERE o.organization_id = $1 AND o.id = $2`,
        [organizationId, row.id, input.clientId, input.specialistId, date, input.serviceId || null]);
      changed++;
    }
  }
  return { changed };
}
