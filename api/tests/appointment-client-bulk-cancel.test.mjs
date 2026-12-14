import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import { PGlite } from "@electric-sql/pglite";
import pool from "../src/config/db.js";
import { registerAppointmentScheduleRoutes } from "../src/modules/appointments/routes/schedules.routes.js";
import { cancelAppointmentSchedulesForSpecialistRange } from "../src/modules/appointments/appointment-settings.service.js";
import { botToday, shiftBotDate } from "../src/modules/telegram-bot/telegram-calendar.js";

async function appFixture(t, ownSpecialist=null) {
  const calls={cancel:[],extend:[],notify:[]};
  const app=Fastify();
  registerAppointmentScheduleRoutes(app,{
    PERMISSIONS:{APPOINTMENTS_PLANNER_UPDATE:'appointments.planner.update'},
    requireAppointmentsAccess:async()=>({authContext:{organizationId:1,userId:9},requester:{}}),
    parsePositiveIntegerOr:(v,fallback=0)=>Number.parseInt(v,10)||fallback,
    resolveOwnAppointmentSpecialistUserId:()=>ownSpecialist,
    getAppointmentHistoryLockDaysByOrganization:async()=>0,
    getHistoryLockErrorForRequester:()=>null,
    ensureAutoRollingRecurringSchedulesCoverRange:async input=>{calls.extend.push(input);return {changed:false};},
    cancelAppointmentSchedulesForSpecialistRange:async input=>{calls.cancel.push(input);return [{id:1},{id:2}];},
    notifyAppointmentParentsOnly:async (_access,input)=>calls.notify.push(input),
    schedulesReadCache:{clear(){}},
    DATE_REGEX:/^\d{4}-\d{2}-\d{2}$/
  });
  t.after(()=>app.close());
  return {app,calls};
}
test("client bulk cancellation spans specialists and extends only that child's recurrence range",async(t)=>{
  const {app,calls}=await appFixture(t);
  const response=await app.inject({method:'POST',url:'/schedules/bulk-cancel',payload:{clientId:4,dateFrom:'2027-01-04',dateTo:'2027-01-10',reason:'Absent'}});
  assert.equal(response.statusCode,200);
  assert.equal(response.json().cancelledCount,2);
  assert.equal(calls.cancel[0].organizationId,1);
  assert.equal(calls.cancel[0].clientId,4);
  assert.equal(calls.cancel[0].note,'Absent');
  assert.equal(calls.notify.length,1);
  assert.equal(calls.cancel[0].specialistId,null);
  assert.equal(calls.extend[0].clientId,4);
  assert.equal(calls.notify[0].data.cancellationScope,'client_range');
  assert.equal(calls.notify[0].data.bulkClientCancellation,true);
});
test("specialists cannot use child bulk cancellation to affect other specialists",async(t)=>{
  const {app,calls}=await appFixture(t,8);
  assert.equal((await app.inject({method:'POST',url:'/schedules/bulk-cancel',payload:{clientId:4,dateFrom:'2027-01-04',dateTo:'2027-01-10'}})).statusCode,200);
  assert.equal(calls.cancel[0].specialistId,8);
  assert.equal(calls.cancel[0].clientId,4);
  assert.equal((await app.inject({method:'POST',url:'/schedules/bulk-cancel',payload:{specialistId:99,dateFrom:'2027-01-04',dateTo:'2027-01-10'}})).statusCode,403);
});
test("bulk cancel requires exactly one selected child or specialist",async(t)=>{
  const {app,calls}=await appFixture(t);
  for(const selector of [{},{clientId:4,specialistId:8},{clientId:-1}]) {
    assert.equal((await app.inject({method:'POST',url:'/schedules/bulk-cancel',payload:{...selector,dateFrom:'2027-01-04',dateTo:'2027-01-10'}})).statusCode,400);
  }
  assert.equal(calls.cancel.length,0);
});

test("actual bulk SQL cancels only the selected child's pending, future, unticketed lessons and records history",async(t)=>{
  const db=new PGlite();
  const original=pool.query;
  pool.query=(sql,params)=>db.query(sql,params);
  t.after(async()=>{pool.query=original;await db.close();});
  await db.exec(`CREATE TABLE users(id INTEGER,organization_id INTEGER,full_name TEXT,username TEXT);
    CREATE TABLE clients(id INTEGER,organization_id INTEGER,first_name TEXT,last_name TEXT,middle_name TEXT,is_vip BOOLEAN);
    CREATE TABLE appointment_schedules(id INTEGER PRIMARY KEY,organization_id INTEGER,specialist_id INTEGER,client_id INTEGER,
      appointment_date DATE,start_time TIME,end_time TIME,duration_minutes INTEGER DEFAULT 30,service_id INTEGER,
      service_name TEXT DEFAULT 'Lesson',service_price_uzs INTEGER DEFAULT 100,status TEXT DEFAULT 'pending',note TEXT,
      repeat_group_key UUID,repeat_type TEXT,repeat_until_date DATE,repeat_days SMALLINT[],repeat_anchor_date DATE,
      is_repeat_root BOOLEAN DEFAULT FALSE,is_auto_rolling_repeat BOOLEAN DEFAULT FALSE,created_at TIMESTAMP DEFAULT NOW(),updated_at TIMESTAMP,updated_by INTEGER);
    CREATE TABLE finance_tickets(organization_id INTEGER,appointment_schedule_id INTEGER,status TEXT);
    CREATE TABLE appointment_status_history(organization_id INTEGER,appointment_schedule_id INTEGER,event_type TEXT,
      previous_status TEXT,next_status TEXT,changed_fields TEXT[],details JSONB,changed_by INTEGER,changed_at TIMESTAMP DEFAULT NOW());
    INSERT INTO users VALUES(1,1,'Specialist One','one'),(2,1,'Specialist Two','two'),(3,2,'Other','other');
    INSERT INTO clients VALUES(1,1,'Child','One','',FALSE),(2,1,'Child','Two','',FALSE),(3,2,'Other','Child','',FALSE);`);
  const tomorrow=shiftBotDate(botToday(),1);
  for(const [id,org,spec,child,status,date] of [
    [1,1,1,1,'pending',tomorrow],[2,1,2,1,'pending',tomorrow],[3,1,1,2,'pending',tomorrow],
    [4,1,1,1,'confirmed',tomorrow],[5,1,1,1,'pending',tomorrow],[6,1,1,1,'pending',shiftBotDate(botToday(),-1)],
    [7,2,3,3,'pending',tomorrow]
  ]) await db.query(`INSERT INTO appointment_schedules(id,organization_id,specialist_id,client_id,status,appointment_date,start_time,end_time)
    VALUES($1,$2,$3,$4,$5,$6::date,'10:00','10:30')`,[id,org,spec,child,status,date]);
  await db.exec("INSERT INTO finance_tickets VALUES(1,5,'issued')");
  const result=await cancelAppointmentSchedulesForSpecialistRange({organizationId:1,actorUserId:9,clientId:1,dateFrom:botToday(),dateTo:tomorrow,note:'Absent',db});
  assert.deepEqual(result.map(row=>row.id),['1','2']);
  assert.ok(result.every(row=>row.note==='Absent'));
  assert.ok((await db.query('SELECT note FROM appointment_schedules WHERE id IN (1,2)')).rows.every(row=>row.note==='Absent'));
  const rows=(await db.query('SELECT id,status FROM appointment_schedules ORDER BY id')).rows;
  assert.deepEqual(rows.map(row=>row.status),['cancelled','cancelled','pending','confirmed','pending','pending','pending']);
  assert.equal((await db.query('SELECT COUNT(*)::integer AS count FROM appointment_status_history')).rows[0].count,2);
});
