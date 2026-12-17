import { firstLessonDate, queueCaregiverLessonChanges } from "../telegram-bot/telegram-caregiver-lessons.service.js";
import pool from "../../config/db.js";
import { executeTransaction } from "../../lib/db-utils.js";
import { botToday, isBotDate, shiftBotDate } from "../telegram-bot/telegram-calendar.js";
import { normalizeInternalLesson } from "./internal-lessons.service.js";
import { validateLesson, lessonActionPermission } from "./internal-lesson-actions.service.js";
import { attachLessonNormWarnings } from "./internal-lesson-norms.service.js";
import { inheritedLessonServiceJoin, resolvedLessonServiceId, resolvedLessonServiceName } from "./internal-lesson-service-resolution.js";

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
  const { rows } = await db.query(`SELECT o.id, o.revision, o.series_id AS "seriesId", o.group_id AS "groupId",
    o.client_id AS "clientId", o.specialist_id AS "specialistId", o.schedule_date::text AS "scheduleDate",
    ARRAY[EXTRACT(ISODOW FROM o.schedule_date)::smallint] AS "weekDays",
    COALESCE(l.week_days, ARRAY[EXTRACT(ISODOW FROM o.schedule_date)::smallint]) AS "seriesWeekDays",
    COALESCE(l.starts_on=l.ends_on,FALSE) AS "isSingleLesson", ${resolvedLessonServiceId} AS "serviceId", ${resolvedLessonServiceName} AS "serviceName",
    o.client_name AS "clientName", concat_ws(' ',c.first_name,c.last_name) AS "clientShortName",
    o.specialist_name AS "specialistName", o.position_name AS "positionName",
    EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id = o.organization_id
      AND j.source_lesson_id = o.source_lesson_id AND j.source_client_id = o.client_id
      AND j.source_specialist_id = o.specialist_id AND j.schedule_date = o.schedule_date AND j.completed) AS completed
    FROM internal_lesson_occurrences o LEFT JOIN internal_lessons l ON l.organization_id = o.organization_id AND l.id = o.series_id
    LEFT JOIN clients c ON c.organization_id=o.organization_id AND c.id=o.client_id
    ${inheritedLessonServiceJoin}
    WHERE o.organization_id = $1 AND NOT o.removed AND o.schedule_date BETWEEN $2::date AND $3::date
      AND ($4::integer IS NULL OR o.client_id = $4) AND ($5::integer IS NULL OR o.specialist_id = $5)
    ORDER BY o.schedule_date, o.id`, [organizationId, dateFrom, dateTo, clientId, specialistId]);
  const items = exportAll ? rows : await attachLessonNormWarnings({ organizationId, items: rows, dateFrom, dateTo, db });
  return { items: items.map((row) => ({ ...row, completionByDay: { [row.weekDays[0]]: row.completed } })), dateFrom, dateTo };
}

async function insertSeries(db, organizationId, input, start, end = null, groupId = null, normOrder = null) {
  const { rows } = await db.query(`INSERT INTO internal_lessons
    (organization_id,client_id,specialist_id,week_days,starts_on,ends_on,service_id,group_id,norm_created_order) VALUES ($1,$2,$3,$4::smallint[],$5::date,$6::date,$7,$8,COALESCE($9::bigint,nextval('internal_lesson_norm_order'))) RETURNING id`,
    [organizationId, input.clientId, input.specialistId, input.weekDays, start, end, input.serviceId || null, groupId, normOrder]);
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
    if (action.scope === "week") fail("INVALID_ACTION",400);
    const input = normalizeInternalLesson(action.input);
    if (!input.serviceId) fail("SERVICE_REQUIRED",400);
    await validateService(db,organizationId,input.serviceId);
    await validateLesson(db, organizationId, { client_id: input.clientId, specialist_id: input.specialistId, week_days: input.weekDays });
    if (action.scope === "single" && input.weekDays.length !== 1) fail("SINGLE_DAY_REQUIRED",400);
    const start=action.scope==='single' ? shiftBotDate(week,input.weekDays[0]-1) : week>today ? week : today;
    const end=action.scope==='single' ? start : null;
    await insertSeries(db,organizationId,input,start,end);
    await ensureInternalLessonCalendar({ organizationId, throughDate: through, db });
    await queueCaregiverLessonChanges({organizationId,eventType:'created',details:[{...input,dateFrom:start,dateTo:end}],db});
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
  const targetDays = action.targetWeekDays ?? null;
  if (targetDays !== null && (!['update','delete'].includes(action.kind) || !Array.isArray(targetDays)
    || !targetDays.length || new Set(targetDays).size !== targetDays.length
    || targetDays.some(day=>!Number.isInteger(day) || day<1 || day>7))) fail('INVALID_DAYS',400);
  const handled = new Set();
  const notificationDetails=[];
  let changed = 0;
  for (const row of selected) {
    if (["week","future"].includes(scope) && handled.has(row.group_id)) continue;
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
      if(targetDays && (input.weekDays.length!==targetDays.length || input.weekDays.some(day=>!targetDays.includes(day)))) fail('INVALID_DAYS',400);
      await validateService(db,organizationId,input.serviceId,row.service_id);
      await validateLesson(db, organizationId, { client_id: input.clientId, specialist_id: input.specialistId, week_days: input.weekDays }, previous);
    }
    if (["week","future"].includes(scope)) {
      const cutoff = week, until = scope === "week" ? through : null;
      const {rows:allRules}=await db.query(`SELECT *,starts_on::text AS start,ends_on::text AS end,generated_until::text AS horizon
        FROM internal_lessons WHERE organization_id=$1 AND group_id=$2
          AND (ends_on IS NULL OR ends_on >= $3::date) AND ($4::date IS NULL OR starts_on <= $4::date)
        ORDER BY id FOR UPDATE`,[organizationId,row.group_id,cutoff,until]);
      const rules=allRules.filter(rule=>!targetDays || rule.week_days.some(day=>targetDays.includes(day)));
      const {rows:affected}=await db.query(`SELECT id,series_id,schedule_date::text AS date${deleting ? ",client_id,specialist_id,service_id,client_name,specialist_name,service_name" : ""} FROM internal_lesson_occurrences
        WHERE organization_id=$1 AND group_id=$2 AND NOT removed AND schedule_date >= $3::date
          AND ($4::date IS NULL OR schedule_date <= $4::date)
          AND ($5::smallint[] IS NULL OR EXTRACT(ISODOW FROM schedule_date)::smallint=ANY($5::smallint[]))
          ORDER BY id FOR UPDATE`,[organizationId,row.group_id,cutoff,until,targetDays]);
      const protectedIds=await completedIds(db,organizationId,affected.map(item=>item.id));
      const pendingRows=affected.filter(item=>!protectedIds.has(item.id));
      const pendingIds=pendingRows.map(item=>item.id);
      const protectedDates=affected.filter(item=>protectedIds.has(item.id)).map(item=>item.date);
      for(const rule of rules) {
        if(until && (!rule.end || rule.end>until)) {
          const suffixStart=shiftBotDate(until,1);
          const suffixId=await insertSeries(db,organizationId,{clientId:rule.client_id,specialistId:rule.specialist_id,
            serviceId:rule.service_id,weekDays:rule.week_days},suffixStart,rule.end,row.group_id,rule.norm_created_order);
          await db.query(`UPDATE internal_lessons SET generated_until=$3::date WHERE organization_id=$1 AND id=$2`,
            [organizationId,suffixId,rule.horizon && rule.horizon>=suffixStart ? rule.horizon : until]);
          // Keep all future occurrence IDs and journal identities intact for a week-only edit.
          await db.query(`UPDATE internal_lesson_occurrences SET series_id=$3 WHERE organization_id=$1 AND series_id=$2 AND schedule_date >= $4::date`,
            [organizationId,rule.id,suffixId,suffixStart]);
        }
        const retainedDays=targetDays ? rule.week_days.filter(day=>!targetDays.includes(day)) : [];
        if(retainedDays.length) {
          const retainedStart=rule.start>cutoff ? rule.start : cutoff;
          const retainedEnd=until && rule.end ? (until<rule.end ? until : rule.end) : until || rule.end;
          const retainedId=await insertSeries(db,organizationId,{clientId:rule.client_id,specialistId:rule.specialist_id,
            serviceId:rule.service_id,weekDays:retainedDays},retainedStart,retainedEnd,row.group_id,rule.norm_created_order);
          await db.query('UPDATE internal_lessons SET generated_until=$3::date WHERE organization_id=$1 AND id=$2',
            [organizationId,retainedId,rule.horizon]);
          // Unselected occurrences retain their IDs, source identity, attendance and ordering.
          await db.query(`UPDATE internal_lesson_occurrences SET series_id=$3
            WHERE organization_id=$1 AND series_id=$2 AND schedule_date >= $4::date
              AND ($5::date IS NULL OR schedule_date <= $5::date)
              AND EXTRACT(ISODOW FROM schedule_date)::smallint=ANY($6::smallint[])`,
            [organizationId,rule.id,retainedId,retainedStart,retainedEnd,retainedDays]);
        }
        await db.query(`UPDATE internal_lessons SET ends_on=LEAST(COALESCE(ends_on,$3::date-1),$3::date-1)
          WHERE organization_id=$1 AND id=$2`,[organizationId,rule.id,cutoff]);
      }
      await db.query(`UPDATE internal_lesson_occurrences SET removed=TRUE WHERE organization_id=$1 AND id=ANY($2::integer[])`,[organizationId,pendingIds]);
      // A finite group must not overlap a separately created schedule after its known end.
      const replacementUntil = until || (allRules.length && allRules.every(rule=>rule.end)
        ? allRules.reduce((max,rule)=>rule.end>max ? rule.end : max,allRules[0].end) : null);
      if (!allRules.length && row.series_end && row.series_end<cutoff) fail("SERIES_ENDED");
      if(deleting) {
        notificationDetails.push(...pendingRows.map(item=>deletionDetail(item,replacementUntil)));
        // Also describe cancelled recurrence dates which were not materialized yet.
        for(const rule of rules) {
          const start=[cutoff,rule.start,rule.horizon ? shiftBotDate(rule.horizon,1) : rule.start].sort().at(-1);
          const end=until && rule.end ? (until<rule.end ? until : rule.end) : until || rule.end;
          const days=targetDays ? rule.week_days.filter(day=>targetDays.includes(day)) : rule.week_days;
          const first=firstLessonDate(start,days);
          if(first && (!end || first<=end)) notificationDetails.push({clientId:rule.client_id,specialistId:rule.specialist_id,
            serviceId:rule.service_id,weekDays:days,dateFrom:start,dateTo:end});
        }
        if(targetDays) for(const item of affected.filter(item=>protectedIds.has(item.id))) {
          const rule=allRules.find(rule=>rule.id===item.series_id);
          if(!rule) continue;
          const retainedId=await insertSeries(db,organizationId,{clientId:rule.client_id,specialistId:rule.specialist_id,
            serviceId:rule.service_id,weekDays:[new Date(`${item.date}T12:00:00Z`).getUTCDay() || 7]},item.date,item.date,row.group_id,rule.norm_created_order);
          await db.query('UPDATE internal_lessons SET generated_until=$3::date WHERE organization_id=$1 AND id=$2',[organizationId,retainedId,item.date]);
          await db.query('UPDATE internal_lesson_occurrences SET series_id=$3 WHERE organization_id=$1 AND id=$2',[organizationId,item.id,retainedId]);
        }
      }
      const replacementId=!deleting ? await insertSeries(db,organizationId,input,cutoff,replacementUntil,row.group_id) : null;
      const horizon=rules.reduce((max,rule)=>rule.horizon && rule.horizon>max ? rule.horizon : max,through);
      await ensureInternalLessonCalendar({organizationId,throughDate:horizon,db});
      if(replacementId && protectedDates.length) await db.query(`UPDATE internal_lesson_occurrences SET removed=TRUE
        WHERE organization_id=$1 AND series_id=$2 AND schedule_date=ANY($3::date[]) AND NOT removed`,[organizationId,replacementId,protectedDates]);
      if(replacementId && protectedIds.size) await db.query(`UPDATE internal_lesson_occurrences SET series_id=$2
        WHERE organization_id=$1 AND id=ANY($3::integer[])`,[organizationId,replacementId,[...protectedIds]]);
      handled.add(row.group_id);changed+=pendingIds.length;
    } else if (deleting) {
      await db.query("UPDATE internal_lesson_occurrences SET removed = TRUE WHERE organization_id = $1 AND id = $2", [organizationId, row.id]);
      notificationDetails.push(deletionDetail(row,row.date));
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
  if(deleting) await queueCaregiverLessonChanges({organizationId,eventType:'deleted',details:notificationDetails,db});
  return { changed };
}

function deletionDetail(row,dateTo) {
  return {clientId:row.client_id,specialistId:row.specialist_id,serviceId:row.service_id,
    childName:row.client_name,specialistName:row.specialist_name,serviceName:row.service_name,
    weekDays:[new Date(`${row.date}T12:00:00Z`).getUTCDay() || 7],dateFrom:row.date,dateTo};
}
