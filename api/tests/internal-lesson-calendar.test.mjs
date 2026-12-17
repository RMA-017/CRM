import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { listInternalLessonCalendar, performCalendarAction, calendarWeek } from "../src/modules/internal-lessons/internal-lesson-calendar.service.js";
import { setInternalLessonCompletion, undoHistoricalInternalLesson, listInternalLessonJournal, getInternalJournalOptions } from "../src/modules/internal-lessons/internal-lesson-journal.service.js";
import { deleteCaregiver } from "../src/modules/caregivers/caregivers.service.js";
import pool from "../src/config/db.js";
import {runCaregiverLessonNotificationSweep,queueCaregiverLessonChanges} from "../src/modules/telegram-bot/telegram-caregiver-lessons.service.js";
import { saveLessonNorm, deleteLessonNorm, getLessonNorms, previewLessonNorm } from "../src/modules/internal-lessons/internal-lesson-norms.service.js";
import { botToday, shiftBotDate } from "../src/modules/telegram-bot/telegram-calendar.js";

const week = calendarWeek(botToday());
const nextWeek = shiftBotDate(week, 7);
async function fixture(t, beforeMigration = null, beforeJournalServiceMigration = null) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE TABLE organizations(id INTEGER PRIMARY KEY,is_active BOOLEAN DEFAULT TRUE);
    CREATE TABLE role_options(id INTEGER PRIMARY KEY, label TEXT, is_active BOOLEAN, is_admin BOOLEAN);
    CREATE TABLE position_options(id INTEGER PRIMARY KEY, organization_id INTEGER, label TEXT, is_active BOOLEAN DEFAULT TRUE);
    CREATE TABLE service_catalog(id INTEGER PRIMARY KEY,organization_id INTEGER,name TEXT,is_active BOOLEAN DEFAULT TRUE,UNIQUE(organization_id,id));
    INSERT INTO service_catalog(id,organization_id,name) VALUES(1,1,'ABA'),(2,1,'Logopedia'),(3,2,'Other service');
    CREATE TABLE users(id INTEGER PRIMARY KEY, organization_id INTEGER, role_id INTEGER, position_id INTEGER,
      full_name TEXT, username TEXT, is_active BOOLEAN, UNIQUE(organization_id,id));
    CREATE TABLE clients(id INTEGER PRIMARY KEY, organization_id INTEGER, first_name TEXT, last_name TEXT,
      middle_name TEXT, phone_number TEXT, UNIQUE(organization_id,id));
    CREATE TABLE permissions(id SERIAL PRIMARY KEY, code TEXT UNIQUE, label TEXT, sort_order INTEGER, is_active BOOLEAN);
    CREATE TABLE role_permissions(role_id INTEGER, permission_id INTEGER, UNIQUE(role_id,permission_id));
    CREATE TABLE appointment_settings(organization_id INTEGER, visible_week_days SMALLINT[]);
    INSERT INTO organizations(id) VALUES (1),(2);
    INSERT INTO role_options VALUES (1,'Specialist',TRUE,FALSE);
    INSERT INTO position_options(id,organization_id,label) VALUES (1,1,'Logoped');
    INSERT INTO users VALUES (1,1,1,1,'First Specialist','first',TRUE),(2,1,1,1,'Second Specialist','second',TRUE),(3,2,1,NULL,'Other Org','other',TRUE);
    INSERT INTO clients VALUES (1,1,'Child','Surname','Middle','998901234567'),(2,2,'Other','Child','','998909999999');
    INSERT INTO appointment_settings VALUES (1,ARRAY[1,2,3,4,5,6,7]::smallint[]);
  `);
  for (const file of ["20261023_000001_caregivers.sql", "20261023_000002_internal_lessons.sql", "20261023_000004_internal_lesson_journal.sql",
    "20261023_000005_journal_editor.sql", "20261023_000006_optional_caregiver_contact.sql", "20261024_000002_internal_lesson_actions.sql", "20261024_000003_remove_internal_lesson_undo.sql"]) {
    await db.exec(await readFile(new URL(`../database/migrations/${file}`, import.meta.url), "utf8"));
  }
  await db.exec(`INSERT INTO internal_lesson_clients(organization_id,client_id) VALUES (1,1),(2,2);
    INSERT INTO internal_lessons(organization_id,client_id,specialist_id,week_days) VALUES (1,1,1,ARRAY[1,3,5]::smallint[]);`);
  if (beforeMigration) await beforeMigration(db);
  await db.exec(await readFile(new URL("../database/migrations/20261214_000001_internal_lesson_calendar.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../database/migrations/20261214_000002_internal_lesson_norms.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../database/migrations/20261214_000003_sync_internal_lesson_positions.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../database/migrations/20261214_000004_internal_lesson_services.sql", import.meta.url), "utf8"));
  if (beforeJournalServiceMigration) await beforeJournalServiceMigration(db);
  await db.exec(await readFile(new URL("../database/migrations/20261214_000005_internal_journal_services.sql", import.meta.url), "utf8"));
  await db.exec(await readFile(new URL("../database/migrations/20261214_000006_internal_lesson_groups.sql", import.meta.url), "utf8"));
  await db.exec(`CREATE TABLE telegram_bot_sessions(organization_id INTEGER,telegram_user_id BIGINT,chat_id BIGINT,
    language TEXT DEFAULT 'ru',contacts JSONB DEFAULT '{}'::jsonb,view JSONB DEFAULT '{}'::jsonb,PRIMARY KEY(organization_id,telegram_user_id));
    CREATE TABLE telegram_bot_settings(organization_id INTEGER,bot_token TEXT,is_active BOOLEAN DEFAULT TRUE);`);
  const phoneMigration=await readFile(new URL('../database/migrations/20261024_000001_telegram_specialist_notifications.sql',import.meta.url),'utf8');
  await db.exec(phoneMigration.slice(phoneMigration.indexOf('CREATE FUNCTION telegram_notification_phone'),phoneMigration.indexOf('CREATE INDEX idx_users_telegram_notification_phone')));
  await db.exec(await readFile(new URL('../database/migrations/20261214_000007_caregiver_lesson_notifications.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL("../database/migrations/20261214_000008_internal_calendar_generation_performance.sql", import.meta.url), "utf8"));
  return db;
}

test("migration preserves old journal entries and attaches existing current-week marks without rewriting audit events", async (t) => {
  const db = await fixture(t, async (connection) => {
    for (const date of [shiftBotDate(week,-7),week]) {
      const {rows}=await connection.query(`INSERT INTO internal_lesson_completions
        (organization_id,lesson_id,client_id,specialist_id,source_lesson_id,source_client_id,source_specialist_id,
         schedule_date,client_name,specialist_name,completed,version)
        VALUES (1,1,1,1,1,1,1,$1::date,'Original child','Original specialist',TRUE,1) RETURNING id`,[date]);
      await connection.query(`INSERT INTO internal_lesson_journal_events(organization_id,completion_id,completed,version,actor_name)
        VALUES (1,$1,TRUE,1,'Original actor')`,[rows[0].id]);
    }
  });
  const entries=(await db.query("SELECT schedule_date::text AS date,occurrence_id,completed,client_name FROM internal_lesson_completions ORDER BY schedule_date")).rows;
  assert.equal(entries.length,2);
  assert.equal(entries[0].occurrence_id,null);
  assert.ok(entries[1].occurrence_id);
  assert.ok(entries.every(row=>row.completed && row.client_name==='Original child'));
  assert.equal((await list(db)).find(row=>row.scheduleDate===week).completed,true);
  assert.equal((await list(db,shiftBotDate(week,-7))).length,0);
  assert.equal((await db.query("SELECT COUNT(*)::integer AS count FROM internal_lesson_journal_events WHERE actor_name='Original actor'")).rows[0].count,2);
});
async function list(db, date = week) {
  return (await listInternalLessonCalendar({ organizationId: 1, clientId: 1, dateFrom: date, dateTo: shiftBotDate(date, 6), db })).items;
}
async function action(db, row, kind, extra = {}) {
  await db.exec("BEGIN");
  try {
    if (kind === "create" && extra.input && !Object.hasOwn(extra.input,"serviceId")) extra = { ...extra, input: { ...extra.input, serviceId: 1 } };
    const result = await performCalendarAction({ organizationId: 1, db, action: {
      kind, weekStart: calendarWeek(row?.scheduleDate || week), items: row ? [{ id: row.id, revision: row.revision }] : undefined, ...extra
    } });
    await db.exec("COMMIT");
    return result;
  } catch (error) { await db.exec("ROLLBACK"); throw error; }
}

test("migration retains current week, omits invented old pending weeks, and repeats with stable identities", async (t) => {
  const db = await fixture(t);
  assert.equal((await list(db)).length, 3);
  assert.equal((await list(db, shiftBotDate(week, -7))).length, 0);
  const future = await list(db, nextWeek);
  assert.equal(future.length, 3);
  assert.deepEqual((await list(db, nextWeek)).map(row => row.id), future.map(row => row.id));
  assert.ok(future.every(row => row.completed === false && row.scheduleDate >= nextWeek));
  const other = await listInternalLessonCalendar({ organizationId: 2, clientId: 1, dateFrom: week, dateTo: shiftBotDate(week, 6), db });
  assert.equal(other.items.length, 0);
});

test("future edits split the series at the selected date and retain prior planned lessons", async (t) => {
  const db = await fixture(t);
  const original = await list(db);
  const future = await list(db, nextWeek);
  await action(db, future[0], "update", { scope: "future", input: { clientId: 1, specialistId: 2, weekDays: [2,4] } });
  assert.deepEqual((await list(db)).map(row => [row.id,row.specialistId,row.scheduleDate]), original.map(row => [row.id,row.specialistId,row.scheduleDate]));
  assert.deepEqual((await list(db, nextWeek)).map(row => [row.specialistId,row.weekDays[0]]), [[2,2],[2,4]]);
  assert.deepEqual((await list(db, shiftBotDate(nextWeek,7))).map(row => row.weekDays[0]), [2,4]);
});

test("single deletion is persistent, leaves the series running and accepts past pending lessons", async (t) => {
  const db = await fixture(t);
  const future = await list(db, nextWeek);
  await action(db, future[0], "delete", { scope: "single" });
  assert.equal((await list(db, nextWeek)).length, 2);
  assert.equal((await list(db, shiftBotDate(nextWeek,7))).length, 3);
  const yesterday = shiftBotDate(botToday(), -1);
  const past = await db.query(`INSERT INTO internal_lesson_occurrences
    (organization_id,series_id,source_lesson_id,client_id,specialist_id,schedule_date,client_name,specialist_name)
    VALUES (1,1,1,1,1,$1::date,'Child','Specialist') ON CONFLICT (organization_id,source_lesson_id,schedule_date)
    DO UPDATE SET removed = FALSE RETURNING id,revision,schedule_date::text AS "scheduleDate"`, [yesterday]);
  await action(db, past.rows[0], "delete", { scope: "single" });
  assert.equal((await db.query("SELECT removed FROM internal_lesson_occurrences WHERE id=$1", [past.rows[0].id])).rows[0].removed, true);
});

test("completion protects edits and deletion; deleting the mark makes the dated lesson pending again", async (t) => {
  const db = await fixture(t);
  const today = botToday();
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
  await action(db, null, "create", { input: { clientId: 1, specialistId: 1, weekDays: [dow] } });
  const row = (await list(db)).find(item => item.scheduleDate === today);
  const completion = { organizationId: 1, specialistId: 1, lessonId: row.id, expectedClientId: 1, date: today, completed: true, telegramUserId: 10, db };
  await db.exec("BEGIN"); const mark = await setInternalLessonCompletion(completion); await db.exec("COMMIT");
  assert.equal((await list(db)).find(item => item.id === row.id).completed, true);
  await assert.rejects(action(db, row, "delete", { scope: "single" }), /LESSON_COMPLETED/);
  await assert.rejects(action(db, row, "update", { scope: "future", input: { clientId: 1,specialistId: 2,weekDays: [dow] } }), /LESSON_COMPLETED/);
  await assert.rejects(db.query("UPDATE internal_lesson_occurrences SET removed=TRUE WHERE id=$1", [row.id]), /LESSON_COMPLETED/);
  // The journal delete operation clears completion and appends an audit event; its row is retained.
  await db.exec("BEGIN");
  await undoHistoricalInternalLesson({ organizationId: 1, specialistId: 1, completionId: mark.id, date: today, telegramUserId: 10, db });
  await db.exec("COMMIT");
  assert.equal((await list(db)).find(item => item.id === row.id).completed, false);
  await action(db, row, "delete", { scope: "single" });
  assert.ok(!(await list(db)).some(item => item.id === row.id));
  assert.equal((await db.query("SELECT COUNT(*)::integer AS count FROM internal_lesson_completions")).rows[0].count, 1);
});

test("removing a roster child stops future pending plans but preserves completed and historical occurrences", async (t) => {
  const db = await fixture(t);
  const connect = pool.connect;
  pool.connect = async () => ({ query: (sql, params) => db.query(sql, params), release() {} });
  t.after(() => { pool.connect = connect; });
  await list(db, nextWeek);
  const today=botToday(), dow=new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
  await action(db,null,"create",{input:{clientId:1,specialistId:1,weekDays:[dow]}});
  const marked=(await list(db)).find(row=>row.scheduleDate===today);
  await db.exec("BEGIN");
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:today,completed:true,telegramUserId:10,db});
  await db.exec("COMMIT");
  await deleteCaregiver({organizationId:1,id:1});
  assert.equal((await list(db,nextWeek)).length,0);
  const retained=await list(db);
  assert.ok(retained.some(row=>row.id===marked.id && row.completed));
  assert.ok(retained.every(row=>row.completed || row.scheduleDate<today));
  assert.equal((await db.query("SELECT COUNT(*)::integer AS count FROM internal_lesson_completions WHERE completed")).rows[0].count,1);
  await db.query("DELETE FROM clients WHERE organization_id=1 AND id=1");
  assert.equal((await db.query("SELECT COUNT(*)::integer AS count FROM internal_lesson_occurrences WHERE client_id=1")).rows[0].count,0);
  assert.equal((await db.query("SELECT COUNT(*)::integer AS count FROM internal_lesson_completions WHERE completed")).rows[0].count,1);
});

test("bulk series actions deduplicate selected occurrences, preserve old weeks, and reject stale revisions", async (t) => {
  const db = await fixture(t);
  const old = await list(db);
  const future = await list(db, nextWeek);
  await action(db, future[0], "bulkUpdate", { scope: "future", items: future.map(row=>({id:row.id,revision:row.revision})), specialistId:2 });
  assert.equal((await list(db,nextWeek)).length,3);
  assert.ok((await list(db,nextWeek)).every(row=>row.specialistId===2));
  assert.deepEqual((await list(db)).map(row=>row.id),old.map(row=>row.id));
  await assert.rejects(action(db, future[0], "delete"), /DATA_CHANGED/);
  const current=await list(db,nextWeek);
  await action(db,current[0],"bulkDelete",{scope:"future",items:current.map(row=>({id:row.id,revision:row.revision}))});
  assert.equal((await list(db,nextWeek)).length,0);
  assert.equal((await list(db,shiftBotDate(nextWeek,7))).length,0);
  assert.equal((await list(db)).length,3);
});

test("single drag affects one date; future edits replace all subsequent versions in the same lesson group", async (t) => {
  const db = await fixture(t);
  const future=await list(db,nextWeek);
  await action(db,future[0],"move",{fromDay:1,toDay:2});
  const moved=(await list(db,nextWeek)).find(row=>row.id===future[0].id);
  assert.equal(moved.weekDays[0],2);
  assert.deepEqual((await list(db,shiftBotDate(nextWeek,7))).map(row=>row.weekDays[0]),[1,3,5]);
  await action(db,moved,"update",{scope:"future",input:{clientId:1,specialistId:2,weekDays:[2]}});
  const old=(await list(db))[0];
  await action(db,old,"update",{scope:"future",input:{clientId:1,specialistId:2,weekDays:[3]}});
  assert.deepEqual((await list(db,nextWeek)).map(row=>row.weekDays[0]),[3]);
  assert.deepEqual((await list(db,shiftBotDate(nextWeek,7))).map(row=>row.weekDays[0]),[3]);
});

async function assignService(db, serviceId) {
  await db.query("UPDATE internal_lessons SET service_id=$1",[serviceId]);
  await db.query("UPDATE internal_lesson_occurrences SET service_id=$1",[serviceId]);
}

test("norms count 5+5 across specialists and flag only the last five, including with a specialist filter", async (t) => {
  const db=await fixture(t, async connection=>connection.exec("UPDATE internal_lessons SET week_days=ARRAY[1,2,3,4,5]::smallint[]"));
  await assignService(db,1);
  await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:5,db});
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,week_days,starts_on,service_id)
    VALUES(1,1,2,ARRAY[1,2,3,4,5]::smallint[],$1::date,1)`,[week]);
  const all=await list(db);
  assert.equal(all.length,10);
  const marked=all.filter(row=>row.normWarning);
  assert.equal(marked.length,5);
  assert.ok(marked.every(row=>row.specialistId===2 && row.normWarning.limit===5 && row.normWarning.total===10));
  const filtered=await listInternalLessonCalendar({organizationId:1,specialistId:2,dateFrom:week,dateTo:shiftBotDate(week,6),db});
  assert.equal(filtered.items.length,5);
  assert.ok(filtered.items.every(row=>row.normWarning.total===10));
  const first=all.find(row=>row.specialistId===1 && row.scheduleDate===week);
  await db.exec("BEGIN");
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:first.id,expectedClientId:1,date:week,completed:true,telegramUserId:10,db});
  await db.exec("COMMIT");
  assert.equal((await list(db)).filter(row=>row.normWarning).length,5);
  assert.ok((await list(db,nextWeek)).every(row=>!row.normWarning));
  const last=marked.at(-1);
  await action(db,last,"delete",{scope:"single"});
  const remaining=await list(db);
  assert.equal(remaining.filter(row=>row.normWarning).length,4);
  assert.ok(remaining.filter(row=>row.normWarning).every(row=>row.normWarning.total===9));
  await deleteLessonNorm({organizationId:1,serviceId:1,db});
  assert.ok((await list(db)).every(row=>!row.normWarning));
});

test("new earlier-week cards are excess before older later-week cards, and unconfigured services have no norm",async(t)=>{
  const db=await fixture(t);
  await assignService(db,1);
  await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:3,db});
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,week_days,starts_on,service_id)
    VALUES(1,1,2,ARRAY[1]::smallint[],$1::date,1)`,[week]);
  const all=await list(db),warning=all.filter(row=>row.normWarning);
  assert.equal(warning.length,1);
  assert.equal(warning[0].scheduleDate,week);
  assert.equal(warning[0].specialistId,2);
  assert.ok(!all.find(row=>row.scheduleDate===shiftBotDate(week,4)).normWarning);
  await db.exec("INSERT INTO position_options(id,organization_id,label) VALUES(2,1,'ABA'); UPDATE users SET position_id=2 WHERE id=2");
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,week_days,starts_on,service_id)
    VALUES(1,1,2,ARRAY[1,2,3,4,5]::smallint[],$1::date,2)`,[week]);
  const updated=await list(db);
  assert.ok(updated.filter(row=>row.serviceId===2).every(row=>!row.normWarning));
  assert.equal(updated.filter(row=>row.normWarning).length,1);
});

test("norm preview is advisory, counts other specialists, and excludes the edited occurrence from projected totals",async(t)=>{
  const db=await fixture(t);
  await assignService(db,1);
  await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:3,db});
  const input={weekStart:week,clientId:1,specialistId:2,serviceId:1,weekDays:[new Date(`${botToday()}T12:00:00Z`).getUTCDay() || 7]};
  const result=await previewLessonNorm({organizationId:1,input,db});
  assert.equal(result.warning.total,4);
  // Creation displays the projected total, including the lesson about to be added.
  assert.equal(result.warning.currentTotal ?? result.warning.total,4);
  assert.equal(result.warning.limit,3);
  assert.deepEqual(await previewLessonNorm({organizationId:1,input:{...input,weekStart:nextWeek},db}),{warning:null});
  const first=(await list(db))[0];
  assert.deepEqual(await previewLessonNorm({organizationId:1,input:{...input,lessonId:first.id,scope:'single',weekDays:first.weekDays},db}),{warning:null});
  // Exceeding a norm does not reject actual schedule creation.
  await action(db,null,"create",{input:{clientId:1,specialistId:2,weekDays:input.weekDays}});
  assert.equal((await list(db)).length,4);
  assert.equal((await getLessonNorms({organizationId:1,db})).items[0].weeklyLimit,3);
  await assert.rejects(saveLessonNorm({organizationId:2,serviceId:1,weeklyLimit:5,db}),/SERVICE_NOT_FOUND/);
  await assert.rejects(saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:0,db}),/INVALID_NORM/);
});


test("staff position updates display metadata without changing service norms or completed history", async(t)=>{
  const db=await fixture(t);
  await db.exec("INSERT INTO position_options(id,organization_id,label) VALUES(2,1,'ABA')");
  await assignService(db,1);
  await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:1,db});
  await list(db,nextWeek);
  await db.query("INSERT INTO internal_lessons(organization_id,client_id,specialist_id,week_days,starts_on,service_id) VALUES(1,1,1,ARRAY[1,2,3,4,5,6,7]::smallint[],$1::date,1)",[botToday()]);
  const marked=(await list(db)).find(row=>row.scheduleDate===botToday());
  await setInternalLessonCompletion({organizationId:1,lessonId:marked.id,specialistId:1,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  await db.exec("UPDATE users SET position_id=2 WHERE organization_id=1 AND id=1");
  const updated=await list(db,nextWeek);
  assert.equal((await list(db)).find(row=>row.id===marked.id).positionName,'Logoped');
  assert.ok(updated.filter(row=>row.id!==marked.id).every(row=>row.positionName==='ABA'));
  const current=await list(db);
  assert.ok(current.filter(row=>row.scheduleDate>=botToday() && row.id!==marked.id).every(row=>row.positionName==='ABA'));
  assert.ok(current.filter(row=>row.scheduleDate<botToday()).every(row=>row.positionName==='Logoped'));
  assert.equal(current.filter(row=>row.normWarning).length,Math.max(0,current.length-1));
  assert.ok((await list(db,shiftBotDate(nextWeek,7))).every(row=>row.positionName==='ABA'));
});


test("service migration retains unclassified legacy lessons and starts with empty service norms",async(t)=>{
  const db=await fixture(t);
  const original=await list(db);
  assert.equal(original.length,3);
  assert.ok(original.every(row=>row.serviceId===null && row.serviceName==='' && !row.normWarning));
  assert.equal((await getLessonNorms({organizationId:1,db})).items.length,0);
  await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:1,db});
  assert.ok((await list(db)).every(row=>!row.normWarning));
  // Legacy pending rows can still be moved or edited before a service is assigned.
  const row=original[0];
  await action(db,row,"update",{scope:"single",input:{clientId:1,specialistId:1,weekDays:row.weekDays}});
  assert.equal((await list(db)).find(item=>item.id===row.id).serviceId,null);
});

test("new lessons require an active service in the same organization, independently of specialist position",async(t)=>{
  const db=await fixture(t);
  const create=serviceId=>performCalendarAction({organizationId:1,db,action:{kind:'create',weekStart:week,input:{clientId:1,specialistId:1,weekDays:[new Date(`${botToday()}T12:00:00Z`).getUTCDay() || 7],serviceId}}});
  await assert.rejects(create(null),/SERVICE_REQUIRED/);
  await assert.rejects(create(3),/INVALID_SERVICE/);
  await assert.rejects(create(999),/INVALID_SERVICE/);
  await assert.rejects(create('1'),/INVALID_SERVICE/);
  await db.exec("UPDATE service_catalog SET is_active=FALSE WHERE id=2");
  await assert.rejects(create(2),/INVALID_SERVICE/);
  await db.exec("UPDATE service_catalog SET is_active=TRUE WHERE id=2");
  await create(2);
  const rows=await list(db);
  assert.ok(rows.some(row=>row.serviceId===2 && row.serviceName==='Logopedia' && row.positionName==='Logoped'));
  assert.ok((await list(db,nextWeek)).some(row=>row.serviceId===2));
});

test("one specialist can teach two services; norms count service IDs and survive service renaming",async(t)=>{
  const db=await fixture(t);
  await assignService(db,1);
  await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:2,db});
  await saveLessonNorm({organizationId:1,serviceId:2,weeklyLimit:1,db});
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,week_days,starts_on,service_id)
    VALUES(1,1,1,ARRAY[1,2,3]::smallint[],$1::date,2)`,[week]);
  let rows=await list(db);
  assert.equal(rows.filter(row=>row.serviceId===1 && row.normWarning).length,1);
  assert.equal(rows.filter(row=>row.serviceId===2 && row.normWarning).length,2);
  assert.ok(rows.filter(row=>row.normWarning).every(row=>row.normWarning.total===3));
  await db.exec("UPDATE service_catalog SET name='Speech therapy' WHERE id=2");
  rows=await list(db);
  assert.equal(rows.filter(row=>row.serviceId===2 && row.normWarning).length,2);
  assert.ok(rows.filter(row=>row.serviceId===2 && row.normWarning).every(row=>row.normWarning.service==='Speech therapy'));
  assert.ok((await getLessonNorms({organizationId:1,db})).items.some(row=>row.serviceId===2 && row.serviceName==='Speech therapy'));
});

test("bulk service assignment classifies future occurrences without rewriting older planned history",async(t)=>{
  const db=await fixture(t);
  const before=await list(db);
  await action(db,before[0],'bulkUpdate',{scope:'future',items:before.map(row=>({id:row.id,revision:row.revision})),serviceId:1});
  const rows=await list(db);
  assert.ok(rows.filter(row=>row.scheduleDate<week).every(row=>row.serviceId===null));
  assert.ok(rows.filter(row=>row.scheduleDate>=week).every(row=>row.serviceId===1 && row.serviceName==='ABA'));
  assert.ok((await list(db,nextWeek)).every(row=>row.serviceId===1));
});

test("single service edits reorder excess cards while completed service snapshots stay protected",async(t)=>{
  const db=await fixture(t);
  await assignService(db,1);
  const row=(await list(db))[0];
  await action(db,row,'update',{scope:'single',input:{clientId:1,specialistId:1,serviceId:2,weekDays:row.weekDays}});
  const updated=(await list(db)).find(item=>item.id===row.id);
  assert.equal(updated.serviceId,2);assert.equal(updated.serviceName,'Logopedia');
  assert.equal((await list(db)).filter(item=>item.serviceId===1).length,2);
  await setInternalLessonCompletion({organizationId:1,lessonId:updated.id,specialistId:1,expectedClientId:1,date:updated.scheduleDate,completed:true,telegramUserId:10,db});
  await assert.rejects(action(db,updated,'update',{scope:'single',input:{clientId:1,specialistId:1,serviceId:1,weekDays:updated.weekDays}}),/LESSON_COMPLETED/);
  await assert.rejects(db.query('UPDATE internal_lesson_occurrences SET service_id=1 WHERE id=$1',[updated.id]),/LESSON_COMPLETED/);
  assert.equal((await list(db)).find(item=>item.id===row.id).serviceName,'Logopedia');
  await assert.rejects(db.exec('DELETE FROM service_catalog WHERE id=2'),/foreign key/);
});


for (const kind of ["update","bulkUpdate"]) test(`${kind}: mixed groups change pending plans without duplicating a retained mark`,async(t)=>{
  const db=await fixture(t);
  await assignService(db,1);
  // Extend the existing group to daily so today always belongs to it.
  const pending=(await list(db))[0];
  await action(db,pending,'update',{scope:'future',input:{clientId:1,specialistId:1,serviceId:1,weekDays:[1,2,3,4,5,6,7]}});
  const group=(await list(db)).filter(row=>row.scheduleDate>=botToday());
  const marked=group.find(row=>row.scheduleDate===botToday());
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  const future=(await list(db,nextWeek)).find(row=>row.seriesId===marked.seriesId);
  // Choose an earlier pending occurrence as the edit anchor, making the confirmed date part of the affected range.
  const {rows}=await db.query(`INSERT INTO internal_lesson_occurrences(organization_id,series_id,source_lesson_id,client_id,specialist_id,schedule_date,client_name,specialist_name)
    VALUES(1,$1,$1,1,1,$2::date,'Child','Specialist') ON CONFLICT(organization_id,source_lesson_id,schedule_date)
    DO UPDATE SET removed=FALSE RETURNING id,revision`,[marked.seriesId,shiftBotDate(botToday(),-1)]);
  const selections=[{id:marked.id,revision:marked.revision},...rows.map(row=>({id:row.id,revision:row.revision}))];
  await saveLessonNorm({organizationId:1,serviceId:2,weeklyLimit:1,db});
  const preview=await previewLessonNorm({organizationId:1,input:{clientId:1,specialistId:1,serviceId:2,lessonId:rows[0].id,scope:'future',weekStart:week,weekDays:[1,2,3,4,5,6,7]},db});
  const remainingDays=6; // All seven selected-week dates except the protected confirmed lesson.
  assert.equal(preview.warning?.total || 0,remainingDays>1 ? remainingDays : 0);
  if(kind==='update') await action(db,{...rows[0],scheduleDate:shiftBotDate(botToday(),-1)},'update',{
    scope:'future',input:{clientId:1,specialistId:1,serviceId:2,weekDays:[1,2,3,4,5,6,7]}
  });
  else await action(db,null,'bulkUpdate',{items:selections,scope:'future',serviceId:2});
  const current=await list(db);
  const retained=current.find(row=>row.id===marked.id);
  assert.equal(retained.completed,true);assert.equal(retained.serviceId,1);
  assert.equal(current.filter(row=>row.scheduleDate===botToday()).length,1);
  assert.ok((await list(db,nextWeek)).every(row=>row.serviceId===2));
  const completion=(await db.query('SELECT completed,source_lesson_id,occurrence_id FROM internal_lesson_completions WHERE occurrence_id=$1',[marked.id])).rows[0];
  assert.equal(completion.completed,true);assert.equal(completion.source_lesson_id,marked.seriesId);
  assert.notEqual(retained.seriesId,marked.seriesId);
  assert.notEqual(future.id,retained.id);
  await assert.rejects(action(db,retained,'delete',{scope:'single'}),/LESSON_COMPLETED/);
});

test("bulk deletion of mixed groups preserves confirmed occurrences and all-confirmed selection stays protected",async(t)=>{
  const db=await fixture(t);await assignService(db,1);
  const marked=(await list(db))[0];
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  const current=await list(db);
  await action(db,null,'bulkDelete',{scope:'future',items:current.map(row=>({id:row.id,revision:row.revision}))});
  assert.equal((await list(db)).find(row=>row.id===marked.id).completed,true);
  assert.equal((await list(db,nextWeek)).length,0);
  await assert.rejects(action(db,marked,'bulkDelete',{scope:'future'}),/LESSON_COMPLETED/);
});


test("journal service snapshots filter and export identically and survive catalog renaming",async(t)=>{
  const db=await fixture(t);
  const date=botToday(),dow=new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  const legacy=(await list(db))[0];
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:legacy.id,expectedClientId:1,date:legacy.scheduleDate,completed:true,telegramUserId:10,db});
  await action(db,null,'create',{input:{clientId:1,specialistId:1,serviceId:1,weekDays:[dow]}});
  const classified=(await list(db)).find(row=>row.serviceId===1 && row.scheduleDate===date);
  const marked=await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:classified.id,expectedClientId:1,date,completed:true,telegramUserId:10,db});
  const all=await listInternalLessonJournal({organizationId:1,exportAll:true,db});
  assert.equal(all.items.length,2);assert.ok(all.items.some(row=>row.serviceId===null && row.serviceName===''));
  const filters={organizationId:1,serviceId:1,dateFrom:week,dateTo:shiftBotDate(week,6),db};
  const listResult=await listInternalLessonJournal(filters);
  const exported=await listInternalLessonJournal({...filters,exportAll:true});
  assert.deepEqual(listResult.items,exported.items);assert.equal(exported.items.length,1);
  assert.equal(exported.items[0].serviceName,'ABA');assert.equal(exported.items[0].serviceId,1);
  assert.equal((await listInternalLessonJournal({...filters,serviceId:2})).items.length,0);
  assert.equal((await listInternalLessonJournal({...filters,organizationId:2})).items.length,0);
  await db.exec("UPDATE service_catalog SET name='Renamed ABA',is_active=FALSE WHERE id=1");
  assert.equal((await listInternalLessonJournal(filters)).items[0].serviceName,'ABA');
  const options=await getInternalJournalOptions({organizationId:1,db});
  assert.deepEqual(options.filters.services,[{value:'1',label:'Renamed ABA'}]);
  // Repeated callbacks preserve the original snapshot even after a rename.
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:classified.id,expectedClientId:1,date,completed:true,telegramUserId:10,db});
  assert.equal((await listInternalLessonJournal(filters)).items[0].serviceName,'ABA');
  await undoHistoricalInternalLesson({organizationId:1,specialistId:1,completionId:marked.id,date,telegramUserId:10,db});
  assert.equal((await listInternalLessonJournal(filters)).items.length,0);
  await action(db,classified,'update',{scope:'single',input:{clientId:1,specialistId:1,serviceId:2,weekDays:[dow]}});
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:classified.id,expectedClientId:1,date,completed:true,telegramUserId:10,db});
  const remark=await listInternalLessonJournal({...filters,serviceId:2});
  assert.equal(remark.items.length,1);assert.equal(remark.items[0].serviceName,'Logopedia');
  assert.equal((await listInternalLessonJournal(filters)).items.length,0);
});


test("journal migration backfills only services linked to the exact occurrence and preserves unknown historical records",async(t)=>{
  const db=await fixture(t,null,async connection=>{
    const row=(await connection.query('SELECT * FROM internal_lesson_occurrences ORDER BY id LIMIT 1')).rows[0];
    await connection.query('UPDATE internal_lesson_occurrences SET service_id=2 WHERE id=$1',[row.id]);
    await connection.query(`INSERT INTO internal_lesson_completions(organization_id,lesson_id,client_id,specialist_id,
      source_lesson_id,source_client_id,source_specialist_id,schedule_date,client_name,specialist_name,completed,version,occurrence_id)
      VALUES(1,$1,1,1,$1,1,1,$2::date,'Historical child','Historical specialist',TRUE,1,$3)`,[row.source_lesson_id,row.schedule_date,row.id]);
    await connection.query(`INSERT INTO internal_lesson_completions(organization_id,source_lesson_id,source_client_id,source_specialist_id,
      schedule_date,client_name,specialist_name,completed,version)
      VALUES(1,999,1,1,$1::date,'Imported child','Imported specialist',TRUE,1)`,[shiftBotDate(week,-7)]);
  });
  const rows=(await db.query('SELECT client_name,service_id,service_name,completed,version FROM internal_lesson_completions ORDER BY id')).rows;
  assert.equal(rows.length,2);assert.equal(rows[0].service_id,2);assert.equal(rows[0].service_name,'Logopedia');
  assert.equal(rows[0].client_name,'Historical child');assert.equal(rows[1].service_id,null);assert.equal(rows[1].service_name,'');
  assert.ok(rows.every(row=>row.completed && row.version===1));
});


test("single creation creates one selected date and never repeats in later weeks",async(t)=>{
  const db=await fixture(t);
  await action(db,null,'create',{weekStart:nextWeek,scope:'single',input:{clientId:1,specialistId:2,serviceId:1,weekDays:[3]}});
  const created=(await list(db,nextWeek)).filter(row=>row.specialistId===2);
  assert.equal(created.length,1);assert.equal(created[0].scheduleDate,shiftBotDate(nextWeek,2));assert.equal(created[0].isSingleLesson,true);
  assert.equal((await list(db,shiftBotDate(nextWeek,7))).filter(row=>row.specialistId===2).length,0);
  await assert.rejects(action(db,null,'create',{scope:'single',input:{clientId:1,specialistId:2,serviceId:1,weekDays:[1,3]}}),/SINGLE_DAY_REQUIRED/);
  await action(db,created[0],'update',{scope:'single',input:{clientId:1,specialistId:2,serviceId:1,weekDays:[4]}});
  assert.equal((await list(db,nextWeek)).filter(row=>row.specialistId===2)[0].scheduleDate,shiftBotDate(nextWeek,3));
});


test("week-only edit changes all chosen weekdays, preserves future occurrence IDs, and future mode replaces subsequent weeks",async(t)=>{
  const db=await fixture(t);await assignService(db,1);
  const earlier=await list(db),selected=await list(db,nextWeek),later=await list(db,shiftBotDate(nextWeek,7));
  const snapshots=rows=>rows.map(({id,revision,scheduleDate,specialistId,serviceId,groupId})=>({id,revision,scheduleDate,specialistId,serviceId,groupId}));
  await action(db,selected[1],'update',{scope:'week',input:{clientId:1,specialistId:2,serviceId:2,weekDays:[2,4,6]}});
  const changed=await list(db,nextWeek);
  assert.deepEqual(changed.map(row=>row.weekDays[0]),[2,4,6]);assert.ok(changed.every(row=>row.specialistId===2 && row.serviceId===2));
  assert.ok(changed.every(row=>row.groupId===selected[0].groupId));
  assert.deepEqual(snapshots(await list(db)),snapshots(earlier));
  assert.deepEqual(snapshots(await list(db,shiftBotDate(nextWeek,7))),snapshots(later));
  const far=await list(db,shiftBotDate(nextWeek,21));
  assert.deepEqual(far.map(row=>row.weekDays[0]),[1,3,5]);assert.ok(far.every(row=>row.specialistId===1));
  await action(db,changed[1],'update',{scope:'future',input:{clientId:1,specialistId:2,serviceId:2,weekDays:[1,2,3,4]}});
  assert.deepEqual((await list(db,nextWeek)).map(row=>row.weekDays[0]),[1,2,3,4]);
  assert.deepEqual((await list(db,shiftBotDate(nextWeek,7))).map(row=>row.weekDays[0]),[1,2,3,4]);
  assert.deepEqual((await list(db,shiftBotDate(nextWeek,28))).map(row=>row.weekDays[0]),[1,2,3,4]);
  assert.deepEqual(snapshots(await list(db)),snapshots(earlier));
});

test("week-only edits and deletes preserve completed dates and keep subsequent weeks unchanged",async(t)=>{
  const db=await fixture(t);await assignService(db,1);
  const rows=await list(db),marked=rows[0],pending=rows[1];
  const future=await list(db,nextWeek);
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  await action(db,pending,'update',{scope:'week',input:{clientId:1,specialistId:1,serviceId:2,weekDays:[1,3,6]}});
  const current=await list(db);
  assert.deepEqual(current.map(row=>row.weekDays[0]),[1,3,6]);
  assert.equal(current.find(row=>row.id===marked.id).completed,true);
  assert.equal(current.find(row=>row.id===marked.id).serviceId,1);
  assert.equal(current.filter(row=>row.scheduleDate===marked.scheduleDate).length,1);
  assert.deepEqual((await list(db,nextWeek)).map(row=>row.id),future.map(row=>row.id));
  const another=current.find(row=>!row.completed);
  await action(db,another,'delete',{scope:'week'});
  assert.deepEqual((await list(db)).map(row=>row.id),[marked.id]);
  assert.deepEqual((await list(db,nextWeek)).map(row=>row.id),future.map(row=>row.id));
  assert.deepEqual((await list(db,shiftBotDate(nextWeek,7))).map(row=>row.weekDays[0]),[1,3,5]);
});

test("week-only changes do not affect independently created lessons for the same child and specialist",async(t)=>{
  const db=await fixture(t);await assignService(db,1);
  await action(db,null,'create',{weekStart:nextWeek,input:{clientId:1,specialistId:1,serviceId:1,weekDays:[1,3]}});
  const rows=await list(db,nextWeek),original=rows.find(row=>row.groupId===1),independent=rows.filter(row=>row.groupId!==1);
  await action(db,original,'update',{scope:'week',input:{clientId:1,specialistId:2,serviceId:2,weekDays:[2]}});
  const result=await list(db,nextWeek);
  assert.deepEqual(result.filter(row=>row.groupId!==1).map(row=>row.id),independent.map(row=>row.id));
  assert.deepEqual(result.filter(row=>row.groupId===1).map(row=>row.weekDays[0]),[2]);
});


async function caregiverNotificationAccounts(db) {
  await db.exec(`INSERT INTO caregivers(organization_id,full_name,phone_number,phone_digits) VALUES
    (1,'Own Caregiver','+998901234567','998901234567'),(2,'Other Caregiver','+998901234567','998901234567');
    INSERT INTO caregiver_clients(organization_id,caregiver_id,client_id) VALUES(1,1,1),(2,2,2);
    INSERT INTO telegram_bot_settings VALUES(1,'test-token',TRUE),(2,'other-test-token',TRUE);
    INSERT INTO telegram_bot_sessions(organization_id,telegram_user_id,chat_id,language,contacts,view) VALUES
      (1,101,101,'uz','{"caregiver":"+998901234567"}','{}'),
      (1,102,102,'ru','{"caregiver":"+998909999999"}','{}'),
      (1,103,103,'ru','{"caregiver":"+998901234567"}','{"stopped":true}'),
      (1,104,-104,'ru','{"caregiver":"+998901234567"}','{}'),
      (1,105,105,'ru','{"specialist":"+998901234567"}','{}'),
      (2,201,201,'ru','{"caregiver":"+998901234567"}','{}');`);
}

test("caregiver outbox groups weekdays, targets only assigned verified accounts, and ignores edits and moves",async(t)=>{
  const db=await fixture(t);await caregiverNotificationAccounts(db);
  await action(db,null,'create',{weekStart:nextWeek,input:{clientId:1,specialistId:1,serviceId:1,weekDays:[1,3,5]}});
  let deliveries=(await db.query('SELECT * FROM telegram_caregiver_lesson_deliveries ORDER BY id')).rows;
  assert.equal(deliveries.length,1);assert.equal(String(deliveries[0].telegram_user_id),'101');
  assert.equal(deliveries[0].event_type,'created');assert.deepEqual(deliveries[0].payload.weekDays,[1,3,5]);
  assert.equal(deliveries[0].payload.childName,'Child Surname Middle');assert.equal(deliveries[0].payload.specialistName,'First Specialist');
  assert.equal(deliveries[0].payload.serviceName,'ABA');
  await list(db,shiftBotDate(nextWeek,21));
  assert.equal((await db.query('SELECT COUNT(*)::integer AS n FROM telegram_caregiver_lesson_deliveries')).rows[0].n,1);
  const created=(await list(db,nextWeek)).find(row=>row.serviceId===1);
  await action(db,created,'update',{scope:'week',input:{clientId:1,specialistId:1,serviceId:2,weekDays:[1,4]}});
  const edited=(await list(db,nextWeek)).find(row=>row.groupId===created.groupId && row.serviceId===2);
  await action(db,edited,'move',{fromDay:1,toDay:2});
  assert.equal((await db.query('SELECT COUNT(*)::integer AS n FROM telegram_caregiver_lesson_deliveries')).rows[0].n,1);
  const moved=(await list(db,nextWeek)).find(row=>row.id===edited.id);
  await action(db,moved,'delete',{scope:'week'});
  deliveries=(await db.query('SELECT * FROM telegram_caregiver_lesson_deliveries ORDER BY id')).rows;
  assert.equal(deliveries.length,2);assert.equal(deliveries[1].event_type,'deleted');
  assert.deepEqual(deliveries[1].payload.weekDays,[2,4]);assert.equal(deliveries[1].payload.serviceName,'Logopedia');
  const sent=[];
  await runCaregiverLessonNotificationSweep({db,send:async item=>sent.push(item)});
  assert.equal(sent.length,1);assert.ok(sent[0].message.includes('Dars yaratildi'));
  await runCaregiverLessonNotificationSweep({db,send:async item=>sent.push(item)});
  assert.equal(sent.length,2);assert.ok(sent[1].message.includes('Logopedia'));
  assert.ok(sent.every(item=>String(item.chat_id)==='101'));
});

test("caregiver delivery is transactional and deduplicated, and rechecks stop/revoked access before sending",async(t)=>{
  const db=await fixture(t);await caregiverNotificationAccounts(db);
  const count=async table=>(await db.query(`SELECT COUNT(*)::integer AS n FROM ${table}`)).rows[0].n;
  const before=await count('internal_lessons');
  await db.exec(`CREATE FUNCTION fail_caregiver_queue() RETURNS TRIGGER LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'QUEUE_FAILURE'; END; $$;
    CREATE TRIGGER fail_caregiver_queue BEFORE INSERT ON telegram_caregiver_lesson_deliveries FOR EACH ROW EXECUTE FUNCTION fail_caregiver_queue();`);
  await assert.rejects(action(db,null,'create',{weekStart:nextWeek,input:{clientId:1,specialistId:1,serviceId:1,weekDays:[1]}}),/QUEUE_FAILURE/);
  assert.equal(await count('internal_lessons'),before);assert.equal(await count('telegram_caregiver_lesson_deliveries'),0);
  await db.exec('DROP TRIGGER fail_caregiver_queue ON telegram_caregiver_lesson_deliveries');
  const args={organizationId:1,eventType:'created',operationId:'00000000-0000-4000-8000-000000000001',db,
    details:[{clientId:1,specialistId:1,serviceId:1,weekDays:[1,3],dateFrom:nextWeek,dateTo:null}]};
  await queueCaregiverLessonChanges(args);await queueCaregiverLessonChanges(args);
  assert.equal(await count('telegram_caregiver_lesson_deliveries'),1);
  await db.exec(`UPDATE telegram_bot_sessions SET view='{"stopped":true}' WHERE organization_id=1 AND telegram_user_id=101`);
  let sends=0;await runCaregiverLessonNotificationSweep({db,send:async()=>{sends++;}});
  assert.equal(sends,0);assert.equal((await db.query('SELECT status FROM telegram_caregiver_lesson_deliveries')).rows[0].status,'skipped');
  await db.exec(`UPDATE telegram_bot_sessions SET view='{}' WHERE organization_id=1 AND telegram_user_id=101`);
  await queueCaregiverLessonChanges({...args,operationId:'00000000-0000-4000-8000-000000000002'});
  await db.exec('DELETE FROM caregiver_clients WHERE organization_id=1 AND client_id=1');
  await runCaregiverLessonNotificationSweep({db,send:async()=>{sends++;}});
  assert.equal(sends,0);assert.ok((await db.query('SELECT status FROM telegram_caregiver_lesson_deliveries')).rows.every(row=>row.status==='skipped'));
});


test("caregiver deletion notice excludes completed weekdays and contains only removed pending lessons",async(t)=>{
  const db=await fixture(t);await assignService(db,1);await caregiverNotificationAccounts(db);
  const rows=await list(db),marked=rows[0];
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  await action(db,rows[1],'delete',{scope:'week'});
  const deliveries=(await db.query('SELECT * FROM telegram_caregiver_lesson_deliveries')).rows;
  assert.equal(deliveries.length,1);assert.equal(deliveries[0].event_type,'deleted');
  assert.deepEqual(deliveries[0].payload.weekDays,[3,5]);assert.equal(deliveries[0].payload.serviceName,'ABA');
  assert.equal((await list(db))[0].completed,true);
});


test("calendar generation leaves ended rules untouched and export skips unused norm warning work",async(t)=>{
  const db=await fixture(t);
  const rule=(await db.query('SELECT id,generated_until::text AS horizon FROM internal_lessons LIMIT 1')).rows[0];
  await db.query('UPDATE internal_lessons SET ends_on=$2::date WHERE id=$1',[rule.id,shiftBotDate(week,6)]);
  const before=(await db.query('SELECT generated_until::text AS horizon FROM internal_lessons WHERE id=$1',[rule.id])).rows[0].horizon;
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,service_id,week_days,starts_on)
    VALUES(1,1,1,1,ARRAY[1]::smallint[],$1::date)`,[nextWeek]);
  assert.equal((await list(db,nextWeek)).length,1);
  const after=(await db.query('SELECT generated_until::text AS horizon FROM internal_lessons WHERE id=$1',[rule.id])).rows[0].horizon;
  assert.equal(after,before);
  const queries=[],proxy={query:async(sql,params)=>{queries.push(sql);return db.query(sql,params);}};
  const exported=await listInternalLessonCalendar({organizationId:1,dateFrom:week,dateTo:shiftBotDate(week,6),exportAll:true,db:proxy});
  assert.equal(exported.items.length,3);assert.ok(!queries.some(sql=>sql.includes('WITH ranked AS')));
});


test("six weekly lessons across specialists remain six in warnings and unchanged edit previews, including confirmed lessons",async(t)=>{
  const db=await fixture(t,async connection=>connection.exec('UPDATE internal_lessons SET week_days=ARRAY[1,2,3]::smallint[]'));
  await assignService(db,1);await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:2,db});
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,service_id,week_days,starts_on)
    VALUES(1,1,2,1,ARRAY[4,5,6]::smallint[],$1::date)`,[week]);
  let rows=await list(db);assert.equal(rows.length,6);
  assert.equal(rows.filter(row=>row.normWarning).length,4);
  assert.ok(rows.filter(row=>row.normWarning).every(row=>row.normWarning.total===6));
  const marked=rows.find(row=>row.specialistId===1 && row.weekDays[0]===1);
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  rows=await list(db);const anchor=rows.find(row=>row.specialistId===1 && row.weekDays[0]===2);
  for(const scope of ['week','future']){
    const preview=await previewLessonNorm({organizationId:1,input:{clientId:1,specialistId:1,serviceId:1,lessonId:anchor.id,scope,weekStart:week,weekDays:[1,2,3]},db});
    assert.equal(preview.warning.total,6);
  }
  const single=await previewLessonNorm({organizationId:1,input:{clientId:1,specialistId:1,serviceId:1,lessonId:anchor.id,scope:'single',weekStart:week,weekDays:[2]},db});
  assert.equal(single.warning.total,6);
  assert.equal(single.warning.currentTotal,6);
  const reduced=await previewLessonNorm({organizationId:1,input:{clientId:1,specialistId:1,serviceId:1,lessonId:anchor.id,scope:'week',weekStart:week,weekDays:[1,2]},db});
  assert.equal(reduced.warning.currentTotal,6);assert.equal(reduced.warning.total,5);
  // Preview does not mutate actual lessons; save then yields the projected five.
  assert.equal((await list(db)).length,6);
  await action(db,anchor,'update',{scope:'week',input:{clientId:1,specialistId:1,serviceId:1,weekDays:[1,2]}});
  assert.equal((await list(db)).length,5);
});

test("classifying a retained legacy confirmed lesson counts all four services in cards and previews without rewriting its mark",async(t)=>{
  const db=await fixture(t);
  const original=await list(db),marked=original[0];
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  const snapshot=async()=> (await db.query(`SELECT service_id,service_name,completed,version,schedule_date::text
    FROM internal_lesson_completions WHERE occurrence_id=$1`,[marked.id])).rows[0];
  const before=await snapshot();
  await action(db,original[1],'update',{scope:'week',input:{clientId:1,specialistId:1,serviceId:2,weekDays:[1,3,5]}});
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,service_id,week_days,starts_on)
    VALUES(1,1,2,2,ARRAY[3]::smallint[],$1::date)`,[week]);
  await saveLessonNorm({organizationId:1,serviceId:2,weeklyLimit:2,db});
  const check=async()=>{
    const rows=await list(db);
    assert.equal(rows.length,4);
    assert.ok(rows.every(row=>row.serviceId===2 && row.serviceName==='Logopedia'));
    assert.equal(rows.filter(row=>row.normWarning).length,2);
    assert.ok(rows.filter(row=>row.normWarning).every(row=>row.normWarning.total===4));
    const filtered=await listInternalLessonCalendar({organizationId:1,specialistId:2,dateFrom:week,dateTo:shiftBotDate(week,6),db});
    assert.equal(filtered.items.length,1);assert.equal(filtered.items[0].normWarning.total,4);
    const pending=rows.find(row=>row.specialistId===1 && !row.completed);
    const edit=await previewLessonNorm({organizationId:1,input:{clientId:1,specialistId:1,serviceId:2,lessonId:pending.id,
      scope:'week',weekStart:week,weekDays:[1,3,5]},db});
    assert.equal(edit.warning.currentTotal,4);assert.equal(edit.warning.total,4);
    const add=await previewLessonNorm({organizationId:1,input:{clientId:1,specialistId:2,serviceId:2,
      scope:'single',weekStart:week,weekDays:[3]},db});
    assert.equal(add.warning.currentTotal ?? add.warning.total,5);
    return rows;
  };
  const rows=await check();assert.equal(rows.find(row=>row.id===marked.id).completed,true);
  assert.deepEqual(await snapshot(),before);
  assert.equal((await db.query('SELECT service_id FROM internal_lesson_occurrences WHERE id=$1',[marked.id])).rows[0].service_id,null);
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:false,telegramUserId:10,db});
  assert.ok((await check()).every(row=>!row.completed));
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  assert.equal((await check()).filter(row=>row.completed).length,1);
});

test("a confirmed explicit service keeps its original norm after the pending group's service changes",async(t)=>{
  const db=await fixture(t);await assignService(db,1);
  const original=await list(db),marked=original[0];
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  await action(db,original[1],'update',{scope:'week',input:{clientId:1,specialistId:1,serviceId:2,weekDays:[1,3,5]}});
  await saveLessonNorm({organizationId:1,serviceId:1,weeklyLimit:1,db});
  await saveLessonNorm({organizationId:1,serviceId:2,weeklyLimit:1,db});
  const rows=await list(db);
  assert.equal(rows.find(row=>row.id===marked.id).serviceId,1);
  assert.equal(rows.filter(row=>row.serviceId===1).length,1);
  assert.equal(rows.filter(row=>row.serviceId===2).length,2);
  assert.equal(rows.filter(row=>row.normWarning).length,1);
  assert.equal(rows.find(row=>row.normWarning).normWarning.total,2);
});

test("missing services are never guessed from another schedule and recorded journal services take precedence",async(t)=>{
  const db=await fixture(t),original=await list(db),marked=original[0];
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,service_id,week_days,starts_on)
    VALUES(1,1,1,2,ARRAY[3]::smallint[],$1::date)`,[week]);
  await saveLessonNorm({organizationId:1,serviceId:2,weeklyLimit:1,db});
  let rows=await list(db);
  assert.equal(rows.find(row=>row.id===marked.id).serviceId,null);
  assert.ok(rows.every(row=>!row.normWarning));
  // A legacy occurrence may have an explicit service only in its journal snapshot.
  await db.query(`UPDATE internal_lesson_completions SET service_id=2,service_name='Recorded speech lesson'
    WHERE occurrence_id=$1`,[marked.id]);
  rows=await list(db);
  assert.equal(rows.find(row=>row.id===marked.id).serviceId,2);
  assert.equal(rows.find(row=>row.id===marked.id).serviceName,'Recorded speech lesson');
  assert.equal(rows.filter(row=>row.normWarning).length,1);
  assert.equal(rows.find(row=>row.normWarning).normWarning.total,2);
  // Even a classified root from another specialist cannot classify this occurrence.
  const rule=(await db.query(`INSERT INTO internal_lessons(organization_id,client_id,specialist_id,service_id,week_days,starts_on,group_id)
    VALUES(1,1,2,1,ARRAY[3]::smallint[],$1::date,$2) RETURNING id`,[week,marked.groupId])).rows[0];
  await db.query('UPDATE internal_lesson_occurrences SET series_id=$2 WHERE id=$1',[marked.id,rule.id]);
  await db.query('UPDATE internal_lesson_completions SET service_id=NULL,service_name=\'\' WHERE occurrence_id=$1',[marked.id]);
  assert.equal((await list(db)).find(row=>row.id===marked.id).serviceId,null);
});

for(const scope of ['week','future']) for(const kind of ['update','delete']) {
  test(`selected weekday ${kind} (${scope}) preserves unchecked days and earlier weeks`,async(t)=>{
    const db=await fixture(t);await assignService(db,1);
    const snapshot=rows=>rows.map(({id,revision,scheduleDate,specialistId,serviceId})=>({id,revision,scheduleDate,specialistId,serviceId}));
    const earlier=snapshot(await list(db));
    const selected=await list(db,nextWeek),laterDate=shiftBotDate(nextWeek,7),later=await list(db,laterDate);
    await action(db,selected[0],kind,{scope,targetWeekDays:[3],
      ...(kind==='update' ? {input:{clientId:1,specialistId:2,serviceId:2,weekDays:[3]}} : {})});
    const current=await list(db,nextWeek);
    assert.deepEqual(snapshot(current.filter(row=>row.weekDays[0]!==3)),snapshot(selected.filter(row=>row.weekDays[0]!==3)));
    assert.equal(current.filter(row=>row.weekDays[0]===3).length,kind==='delete' ? 0 : 1);
    if(kind==='update') assert.ok(current.filter(row=>row.weekDays[0]===3).every(row=>row.specialistId===2 && row.serviceId===2));
    assert.deepEqual(snapshot(await list(db)),earlier);
    const future=await list(db,laterDate);
    if(scope==='week') assert.deepEqual(snapshot(future),snapshot(later));
    else {
      assert.deepEqual(snapshot(future.filter(row=>row.weekDays[0]!==3)),snapshot(later.filter(row=>row.weekDays[0]!==3)));
      assert.equal(future.filter(row=>row.weekDays[0]===3).length,kind==='delete' ? 0 : 1);
      if(kind==='update') assert.equal(future.find(row=>row.weekDays[0]===3).specialistId,2);
    }
    const far=await list(db,shiftBotDate(nextWeek,28));
    assert.deepEqual(far.filter(row=>row.weekDays[0]!==3).map(row=>[row.weekDays[0],row.specialistId]),[[1,1],[5,1]]);
    assert.equal(far.filter(row=>row.weekDays[0]===3).length,scope==='future' && kind==='delete' ? 0 : 1);
    if(kind==='update') assert.equal(far.find(row=>row.weekDays[0]===3).specialistId,scope==='future' ? 2 : 1);
    // Re-reading must not materialize duplicate unchecked cards under the split rules.
    assert.deepEqual(snapshot(await list(db,nextWeek)),snapshot(current));
  });
}

test("selected weekday edits keep norm previews aligned and deletion preserves legacy confirmed classification",async(t)=>{
  const db=await fixture(t),original=await list(db),marked=original[0];
  await setInternalLessonCompletion({organizationId:1,specialistId:1,lessonId:marked.id,expectedClientId:1,date:marked.scheduleDate,completed:true,telegramUserId:10,db});
  await action(db,original[1],'update',{scope:'week',input:{clientId:1,specialistId:1,serviceId:2,weekDays:[1,3,5]}});
  await saveLessonNorm({organizationId:1,serviceId:2,weeklyLimit:1,db});
  const before=await list(db),pending=before.find(row=>row.weekDays[0]===3),friday=before.find(row=>row.weekDays[0]===5);
  const preview=await previewLessonNorm({organizationId:1,input:{clientId:1,specialistId:1,serviceId:2,lessonId:pending.id,
    scope:'week',weekStart:week,weekDays:[3],targetWeekDays:[3]},db});
  assert.equal(preview.warning.currentTotal,3);assert.equal(preview.warning.total,3);
  await action(db,pending,'delete',{scope:'week',targetWeekDays:[1,3]});
  const after=await list(db);
  assert.deepEqual(after.map(row=>row.weekDays[0]),[1,5]);
  assert.equal(after.find(row=>row.id===marked.id).completed,true);
  assert.equal(after.find(row=>row.id===marked.id).serviceId,2);
  assert.equal(after.find(row=>row.id===friday.id).revision,friday.revision);
  assert.equal(after.find(row=>row.normWarning).normWarning.total,2);
  assert.deepEqual((await list(db)).map(row=>row.id),after.map(row=>row.id));
});

test("weekday selection cannot be empty and future deletion notices mention only selected weekdays",async(t)=>{
  const db=await fixture(t);await assignService(db,1);await caregiverNotificationAccounts(db);
  const rows=await list(db,nextWeek);
  await assert.rejects(action(db,rows[0],'delete',{scope:'week',targetWeekDays:[]}),/INVALID_DAYS/);
  assert.deepEqual((await list(db,nextWeek)).map(row=>row.id),rows.map(row=>row.id));
  await action(db,rows[0],'delete',{scope:'future',targetWeekDays:[3]});
  const deliveries=(await db.query('SELECT payload FROM telegram_caregiver_lesson_deliveries')).rows;
  assert.equal(deliveries.length,1);assert.deepEqual(deliveries[0].payload.weekDays,[3]);
  assert.deepEqual((await list(db,shiftBotDate(nextWeek,35))).map(row=>row.weekDays[0]),[1,5]);
});

test("calendar cards expose first and last names without truncating compound names or changing exported full names",async(t)=>{
  const db=await fixture(t,connection=>connection.exec(`UPDATE clients SET first_name='Amir Temur',
    last_name='Abdu Rahmon',middle_name='Alisher ogli' WHERE organization_id=1 AND id=1`));
  const rows=await list(db);
  assert.ok(rows.every(row=>row.clientShortName==='Amir Temur Abdu Rahmon'));
  assert.ok(rows.every(row=>row.clientName==='Amir Temur Abdu Rahmon Alisher ogli'));
  const exported=await listInternalLessonCalendar({organizationId:1,dateFrom:week,dateTo:shiftBotDate(week,6),exportAll:true,db});
  assert.ok(exported.items.every(row=>row.clientName==='Amir Temur Abdu Rahmon Alisher ogli'));
});
