import assert from 'node:assert/strict';
import test from 'node:test';
import {firstLessonDate,formatCaregiverLessonNotification,runCaregiverLessonNotificationSweep} from '../src/modules/telegram-bot/telegram-caregiver-lessons.service.js';
const payload={childName:'Child One',specialistName:'Specialist One',serviceName:'ABA',weekDays:[1,3],dateFrom:'2026-12-14',dateTo:null};
for(const language of ['ru','uz'])test(`caregiver notices contain five compact lines without labels or child name in ${language}`,()=>{
  const created=formatCaregiverLessonNotification({language,event_type:'created',payload});
  const deleted=formatCaregiverLessonNotification({language,event_type:'deleted',payload:{...payload,weekDays:[3],dateFrom:'2026-12-16',dateTo:'2026-12-16'}});
  for(const value of ['Specialist One','ABA','14.12.2026'])assert.ok(created.includes(value));
  assert.ok(deleted.includes('16.12.2026'));assert.notEqual(created.split('\n')[0],deleted.split('\n')[0]);
  assert.equal(created.split('\n').length,5);assert.ok(!created.includes('Child One'));
  if(language==='uz')assert.equal(created,'Dars yaratildi\n14.12.2026 kundan\nSpecialist One\nABA\nDushanba, Chorshanba');assert.ok(!created.includes('undefined'));
  assert.equal(firstLessonDate('2026-12-15',[1,3]),'2026-12-16');
});
function fixture({account=true,attempts=1,fail=null,count=1}={}){
 const queries=[],sent=[];
 const db={query:async(sql,params)=>{
  queries.push({sql,params});
  if(sql.startsWith('WITH candidates'))return {rows:Array.from({length:count},(_,index)=>({id:index+1,organization_id:7,telegram_user_id:101+index,client_id:4,phone:'998901234567',attempts,event_type:'created',payload}))};
  if(sql.includes('SELECT DISTINCT a.bot_token'))return {rows:account?[{bot_token:'test',chat_id:params[1],language:'uz'}]:[]};
  return {rows:[]};
 }};
 return {db,queries,sent,send:async item=>{sent.push(item);if(fail)throw fail;}};
}
test('caregiver deliveries use standalone messages and acknowledge each account separately',async()=>{
 const f=fixture({count:5});assert.equal(await runCaregiverLessonNotificationSweep(f),5);assert.equal(f.sent.length,5);
 assert.ok(f.sent.every(item=>item.message.includes('Dars yaratildi') && !Object.hasOwn(item,'reply_markup')));
 assert.equal(f.queries.filter(q=>q.sql.includes("status = 'sent'")).length,5);
 assert.match(f.queries[0].sql,/SKIP LOCKED/);assert.match(f.queries[0].sql,/earlier.telegram_user_id = d.telegram_user_id/);
 assert.deepEqual(f.queries.find(q=>q.sql.includes('SELECT DISTINCT a.bot_token')).params,[7,101,4,'998901234567']);
});
test('revoked access is skipped and delivery failures retry without marking a failed send as sent',async()=>{
 const revoked=fixture({account:false});await runCaregiverLessonNotificationSweep(revoked);assert.equal(revoked.sent.length,0);assert.equal(revoked.queries.at(-1).params[1],'skipped');
 for(const [fail,attempts,expected,delay] of [[new Error('Network'),1,'pending',10],[{telegramCode:429,retryAfter:120},2,'pending',120],[{telegramCode:403},1,'failed',10],[new Error('Network'),8,'failed',1280]]){
  const f=fixture({fail,attempts});await runCaregiverLessonNotificationSweep(f);
  assert.deepEqual(f.queries.at(-1).params,[1,expected,delay,attempts]);assert.ok(!f.queries.some(q=>q.sql.includes("status = 'sent'")));
 }
 const exhausted=fixture({attempts:9});await runCaregiverLessonNotificationSweep(exhausted);assert.equal(exhausted.sent.length,0);
});
