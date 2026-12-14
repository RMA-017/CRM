import pool from "../../config/db.js";
import { botToday, isBotDate, shiftBotDate } from "../telegram-bot/telegram-calendar.js";

function weekStart(date = botToday()) {
  return shiftBotDate(date, 1 - (new Date(`${date}T12:00:00Z`).getUTCDay() || 7));
}
function fail(code, statusCode = 400) { throw Object.assign(new Error(code), { statusCode }); }

export async function getLessonNorms({ organizationId, db = pool }) {
  const { rows: items } = await db.query(`SELECT n.position_id AS "positionId", p.label AS "positionName", n.weekly_limit AS "weeklyLimit"
    FROM internal_lesson_norms n JOIN position_options p ON p.id = n.position_id AND p.organization_id = n.organization_id
    WHERE n.organization_id = $1 ORDER BY LOWER(p.label), p.id`, [organizationId]);
  const { rows: positions } = await db.query(`SELECT id, label AS name, is_active AS "isActive" FROM position_options
    WHERE organization_id = $1 ORDER BY LOWER(label), id`, [organizationId]);
  return { items, positions };
}
export async function saveLessonNorm({ organizationId, positionId, weeklyLimit, db = pool }) {
  if (!Number.isInteger(weeklyLimit) || weeklyLimit < 1 || weeklyLimit > 1000) fail("INVALID_NORM");
  const { rows } = await db.query(`INSERT INTO internal_lesson_norms(organization_id,position_id,weekly_limit)
    SELECT $1,p.id,$3 FROM position_options p WHERE p.organization_id=$1 AND p.id=$2
    ON CONFLICT(organization_id,position_id) DO UPDATE SET weekly_limit=EXCLUDED.weekly_limit RETURNING position_id`,
    [organizationId, positionId, weeklyLimit]);
  if (!rows.length) fail("POSITION_NOT_FOUND", 404);
  return { saved: true };
}
export async function deleteLessonNorm({ organizationId, positionId, db = pool }) {
  await db.query("DELETE FROM internal_lesson_norms WHERE organization_id=$1 AND position_id=$2", [organizationId, positionId]);
  return { deleted: true };
}

export async function attachLessonNormWarnings({ organizationId, items, dateFrom, dateTo, db = pool }) {
  const from = weekStart(), to = shiftBotDate(from, 6);
  if (dateTo < from || dateFrom > to || !items.length) return items;
  // Rank the child's entire week before applying the displayed specialist filter.
  // Rule creation order and occurrence identity determine which cards were added last.
  const { rows } = await db.query(`WITH ranked AS (
    SELECT o.id, n.weekly_limit AS "limit", p.label AS position,
      COUNT(*) OVER(PARTITION BY o.client_id,o.position_id)::integer AS total,
      ROW_NUMBER() OVER(PARTITION BY o.client_id,o.position_id ORDER BY o.norm_added_order,o.id) AS ordinal
    FROM internal_lesson_occurrences o
    JOIN internal_lesson_norms n ON n.organization_id=o.organization_id AND n.position_id=o.position_id
    JOIN position_options p ON p.organization_id=n.organization_id AND p.id=n.position_id
    WHERE o.organization_id=$1 AND NOT o.removed AND o.schedule_date BETWEEN $2::date AND $3::date
  ) SELECT id,"limit",total,position FROM ranked WHERE ordinal > "limit"`, [organizationId, from, to]);
  const warnings = new Map(rows.map(({ id, ...warning }) => [id, warning]));
  return items.map(item => ({ ...item, normWarning: warnings.get(item.id) || null }));
}

export async function previewLessonNorm({ organizationId, input, db = pool }) {
  if (!isBotDate(input.weekStart)) fail("INVALID_DATE_RANGE");
  const from=weekStart(), to=shiftBotDate(from,6);
  if (weekStart(input.weekStart)!==from) return { warning: null };
  const { rows: norms } = await db.query(`SELECT n.weekly_limit AS "limit", p.label AS position, p.id
    FROM users u JOIN internal_lesson_norms n ON n.organization_id=u.organization_id AND n.position_id=u.position_id
    JOIN position_options p ON p.organization_id=n.organization_id AND p.id=n.position_id
    WHERE u.organization_id=$1 AND u.id=$2`, [organizationId,input.specialistId]);
  const norm=norms[0];
  if (!norm) return { warning: null };
  await db.query("SELECT materialize_internal_lesson_calendar($1,$2::date)",[organizationId,to]);
  let anchor=null;
  if(input.lessonId) {
    const {rows}=await db.query(`SELECT o.id,o.series_id,o.schedule_date::text AS date,l.ends_on::text AS until_date
      FROM internal_lesson_occurrences o LEFT JOIN internal_lessons l ON l.organization_id=o.organization_id AND l.id=o.series_id
      WHERE o.organization_id=$1 AND o.id=$2 AND NOT o.removed`,[organizationId,input.lessonId]);
    anchor=rows[0];
    if(!anchor) fail("LESSON_NOT_FOUND",404);
  }
  const future=Boolean(anchor?.series_id && input.scope==='future');
  const start=anchor ? future ? (anchor.date>botToday()?anchor.date:botToday()) : from : botToday();
  const {rows:counts}=await db.query(`SELECT COUNT(*)::integer AS total FROM internal_lesson_occurrences o
    WHERE o.organization_id=$1 AND o.client_id=$2 AND o.position_id=$3 AND NOT o.removed
      AND o.schedule_date BETWEEN $4::date AND $5::date
      AND ($6::integer IS NULL OR NOT (CASE WHEN $7::boolean THEN o.series_id IS NOT DISTINCT FROM $8::integer AND o.schedule_date >= $9::date ELSE o.id=$6 END))`,
    [organizationId,input.clientId,norm.id,from,to,anchor?.id||null,future,anchor?.series_id||null,start]);
  const added=input.weekDays.filter(day=>{
    const date=shiftBotDate(from,day-1);
    return date>=start && (!future || !anchor.until_date || date<=anchor.until_date);
  }).length;
  const total=counts[0].total+added;
  return { warning: total>norm.limit ? { position:norm.position,limit:norm.limit,total } : null };
}
