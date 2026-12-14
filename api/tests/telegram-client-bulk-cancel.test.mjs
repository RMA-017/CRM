import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const source=await readFile(new URL("../src/modules/telegram-bot/telegram-bot.service.js",import.meta.url),"utf8");
function section(start,end){return source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));}
test("child bulk cancellation sends one grouped message per parent across different specialists",async()=>{
  const sent=[];
  const env={
    normalizePositiveInteger:Number,normalizeNotificationItem:item=>item,
    hydrateNotificationSpecialistNames:async({items})=>items,
    getTelegramBotSettingsByOrganization:async()=>({isActive:true,botToken:'test'}),
    listParentsForClient:async()=>[{id:1}],hasParentNotComingResponse:async()=>false,
    isRecurringCreateNotification:()=>false,isRecurringDeleteNotification:()=>false,isSpecialistLessonsDeleteNotification:()=>false,
    isCreatedEvent:()=>false,isDeletedEvent:()=>false,
    compareNotificationItemsByDateTime:(a,b)=>a.id-b.id,
    buildSpecialistLessonsCancelledNotificationMessage:({group})=>group.items.map(item=>item.note).join('|'),
    sendAndLogParentMessage:async input=>sent.push(input),isTelegramSchemaMissing:()=>false
  };
  const code=section('function isBulkSpecialistCancellationNotification','function compareNotificationItemsByDateTime')
    +section('function buildClientDeleteGroups','function buildRecurringCreateGroups')
    +section('export async function notifyTelegramParentsForAppointmentChange','async function listReminderTargets').replace('export async','async');
  const notify=new Function(...Object.keys(env),code+';return notifyTelegramParentsForAppointmentChange;')(...Object.values(env));
  const result=await notify({organizationId:1,eventType:'schedule-updated',items:[
    {id:1,clientId:4,specialistId:8,note:'Family trip'},
    {id:2,clientId:4,specialistId:9,note:'Family trip'}
  ],notificationContext:{statusChangedTo:'cancelled',cancellationScope:'client_range',bulkClientCancellation:true}});
  assert.equal(result.sentCount,1);assert.equal(sent.length,1);
  assert.equal(sent[0].message,'Family trip|Family trip');
});
