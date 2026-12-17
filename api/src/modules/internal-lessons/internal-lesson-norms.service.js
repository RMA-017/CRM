import pool from "../../config/db.js";
import { botToday, isBotDate, shiftBotDate } from "../telegram-bot/telegram-calendar.js";
import { inheritedLessonServiceJoin, resolvedLessonServiceId } from "./internal-lesson-service-resolution.js";

function weekStart(date = botToday()) {
  return shiftBotDate(date, 1 - (new Date(`${date}T12:00:00Z`).getUTCDay() || 7));
}
function fail(code, statusCode = 400) { throw Object.assign(new Error(code), { statusCode }); }

export async function getLessonNorms({ organizationId, db = pool }) {
  const { rows: items } = await db.query(`SELECT n.service_id AS "serviceId", p.name AS "serviceName", n.weekly_limit AS "weeklyLimit"
    FROM internal_lesson_service_norms n JOIN service_catalog p ON p.id = n.service_id AND p.organization_id = n.organization_id
    WHERE n.organization_id = $1 ORDER BY LOWER(p.name), p.id`, [organizationId]);
  const { rows: services } = await db.query(`SELECT id, name, is_active AS "isActive" FROM service_catalog
    WHERE organization_id = $1 ORDER BY LOWER(name), id`, [organizationId]);
  return { items, services };
}
export async function saveLessonNorm({ organizationId, serviceId, weeklyLimit, db = pool }) {
  if (!Number.isInteger(weeklyLimit) || weeklyLimit < 1 || weeklyLimit > 1000) fail("INVALID_NORM");
  const { rows } = await db.query(`INSERT INTO internal_lesson_service_norms(organization_id,service_id,weekly_limit)
    SELECT $1,p.id,$3 FROM service_catalog p WHERE p.organization_id=$1 AND p.id=$2
    ON CONFLICT(organization_id,service_id) DO UPDATE SET weekly_limit=EXCLUDED.weekly_limit RETURNING service_id`,
    [organizationId, serviceId, weeklyLimit]);
  if (!rows.length) fail("SERVICE_NOT_FOUND", 404);
  return { saved: true };
}
export async function deleteLessonNorm({ organizationId, serviceId, db = pool }) {
  await db.query("DELETE FROM internal_lesson_service_norms WHERE organization_id=$1 AND service_id=$2", [organizationId, serviceId]);
  return { deleted: true };
}

export async function attachLessonNormWarnings({ organizationId, items, dateFrom, dateTo, db = pool }) {
  const from = weekStart(), to = shiftBotDate(from, 6);
  if (dateTo < from || dateFrom > to || !items.length) return items;
  const clientIds = [...new Set(items.map(item => item.clientId))];
  // Rank each displayed child's entire week across all specialists and services.
  // Rule creation order and occurrence identity determine which cards were added last.
  const { rows } = await db.query(`WITH ranked AS (
    SELECT o.id, n.weekly_limit AS "limit", p.name AS service,
      COUNT(*) OVER(PARTITION BY o.client_id,${resolvedLessonServiceId})::integer AS total,
      ROW_NUMBER() OVER(PARTITION BY o.client_id,${resolvedLessonServiceId} ORDER BY o.norm_added_order,o.id) AS ordinal
    FROM internal_lesson_occurrences o
    ${inheritedLessonServiceJoin}
    JOIN internal_lesson_service_norms n ON n.organization_id=o.organization_id AND n.service_id=${resolvedLessonServiceId}
    JOIN service_catalog p ON p.organization_id=n.organization_id AND p.id=n.service_id
    WHERE o.organization_id=$1 AND NOT o.removed AND o.schedule_date BETWEEN $2::date AND $3::date AND o.client_id = ANY($4::integer[])
  ) SELECT id,"limit",total,service FROM ranked WHERE ordinal > "limit"`, [organizationId, from, to, clientIds]);
  const warnings = new Map(rows.map(({ id, ...warning }) => [id, warning]));
  return items.map(item => ({ ...item, normWarning: warnings.get(item.id) || null }));
}

export async function previewLessonNorm({ organizationId, input, db = pool }) {
  if (!isBotDate(input.weekStart)) fail("INVALID_DATE_RANGE");
  const from=weekStart(), to=shiftBotDate(from,6);
  if (weekStart(input.weekStart)!==from) return { warning: null };
  if (!input.serviceId) return { warning: null };
  const { rows: norms } = await db.query(`SELECT n.weekly_limit AS "limit", p.name AS service, p.id
    FROM internal_lesson_service_norms n JOIN service_catalog p ON p.organization_id=n.organization_id AND p.id=n.service_id
    WHERE n.organization_id=$1 AND n.service_id=$2`, [organizationId,input.serviceId]);
  const norm=norms[0];
  if (!norm) return { warning: null };
  await db.query("SELECT materialize_internal_lesson_calendar($1,$2::date)",[organizationId,to]);
  let anchor=null;
  if(input.lessonId) {
    const {rows}=await db.query(`SELECT o.id,o.series_id,o.group_id,o.schedule_date::text AS date,l.ends_on::text AS until_date
      FROM internal_lesson_occurrences o LEFT JOIN internal_lessons l ON l.organization_id=o.organization_id AND l.id=o.series_id
      WHERE o.organization_id=$1 AND o.id=$2 AND NOT o.removed`,[organizationId,input.lessonId]);
    anchor=rows[0];
    if(!anchor) fail("LESSON_NOT_FOUND",404);
  }
  const future=Boolean(anchor?.group_id && ['week','future'].includes(input.scope));
  const start=anchor ? future ? weekStart(input.weekStart) : from : input.scope === "single" ? from : botToday();
  const protectedDates = new Set();
  if (future) {
    const {rows}=await db.query(`SELECT o.schedule_date::text AS date FROM internal_lesson_occurrences o
      WHERE o.organization_id=$1 AND o.group_id=$2 AND NOT o.removed AND o.schedule_date BETWEEN $3::date AND $4::date
        AND EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id=o.organization_id
          AND j.source_lesson_id=o.source_lesson_id AND j.source_client_id=o.client_id
          AND j.source_specialist_id=o.specialist_id AND j.schedule_date=o.schedule_date AND j.completed)`, [organizationId,anchor.group_id,start,to]);
    rows.forEach(row=>protectedDates.add(row.date));
  }
  const replaced = `($6::integer IS NULL OR NOT (CASE WHEN $7::boolean THEN o.group_id IS NOT DISTINCT FROM $8::integer AND o.schedule_date >= $9::date
    AND ($10::smallint[] IS NULL OR EXTRACT(ISODOW FROM o.schedule_date)::smallint=ANY($10::smallint[]))
    AND NOT EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id=o.organization_id
      AND j.source_lesson_id=o.source_lesson_id AND j.source_client_id=o.client_id
      AND j.source_specialist_id=o.specialist_id AND j.schedule_date=o.schedule_date AND j.completed) ELSE o.id=$6 END))`;
  const {rows:counts}=await db.query(`SELECT COUNT(*)::integer AS "currentTotal",
      COUNT(*) FILTER (WHERE ${replaced})::integer AS total FROM internal_lesson_occurrences o
    ${inheritedLessonServiceJoin}
    WHERE o.organization_id=$1 AND o.client_id=$2 AND ${resolvedLessonServiceId}=$3 AND NOT o.removed
      AND o.schedule_date BETWEEN $4::date AND $5::date`,
    [organizationId,input.clientId,norm.id,from,to,anchor?.id||null,future,anchor?.group_id||null,start,input.targetWeekDays||null]);
  const added=input.weekDays.filter(day=>{
    const date=shiftBotDate(from,day-1);
    return date>=start && !protectedDates.has(date);
  }).length;
  const total=counts[0].total+added;
  return { warning: total>norm.limit || counts[0].currentTotal>norm.limit
    ? { service:norm.service,limit:norm.limit,total,...(anchor ? {currentTotal:counts[0].currentTotal} : {}) } : null };
}
