import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
const source=await readFile(new URL("../src/modules/telegram-bot/telegram-bot.service.js",import.meta.url),"utf8");
function section(start,end){return source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));}
test("child bulk cancellation sends one grouped message per parent across different specialists even after a parent declined reminders",async()=>{
  const sent=[];
  const env={
    normalizePositiveInteger:Number,normalizeNotificationItem:item=>item,
    hydrateNotificationSpecialistNames:async({items})=>items,
    getTelegramBotSettingsByOrganization:async()=>({isActive:true,botToken:'test'}),
    listParentsForClient:async()=>[{id:1}],hasParentNotComingResponse:async()=>true,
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
  const single=await notify({organizationId:1,eventType:'schedule-updated',items:[
    {id:3,clientId:4,specialistId:8,note:'Family trip'}
  ],notificationContext:{statusChangedTo:'cancelled',cancellationScope:'client_range',bulkClientCancellation:true}});
  assert.equal(single.sentCount,1);assert.equal(sent.length,2);

});

import { fitTelegramCancellationMessage } from "../src/modules/telegram-bot/telegram-cancellation-message.js";
for (const language of ['ru','uz']) {
  test(`long cancellation lists fit in one message and retain count and reason (${language})`,()=>{
    const lessons=Array.from({length:200},(_,i)=>`${i+1}. 14.12.2026 10:00 Service Specialist`);
    const message=fitTelegramCancellationMessage({message:lessons.join('\n'),language,child:'Child',reason:'Family trip',lessons});
    assert.ok(message.length<=4000);assert.match(message,/200/);assert.match(message,/Family trip/);
    assert.ok(message.includes('1. 14.12.2026'));assert.ok(!message.includes('200. 14.12.2026'));
  });
}

test("actual bulk message builder fits a large list into one message",()=>{
  const env={normalizeLanguage:value=>value,DEFAULT_TEMPLATES:{ru:{specialistLessonsCancelled:'{child}\n{lessons}\n{reason}'}},
    getSpecialistName:item=>item.specialistName,formatDateDmy:value=>value,getClientName:()=> 'Child',
    renderTemplateWithLines:(template,values)=>template.replace(/\{(\w+)\}/g,(_,key)=>values[key] ?? ''),
    appendRequiredAppointmentParts:value=>value,fitTelegramCancellationMessage};
  const code=section('function buildSpecialistLessonsCancelledNotificationMessage','export async function notifyTelegramParentsForAppointmentChange');
  const build=new Function(...Object.keys(env),code+';return buildSpecialistLessonsCancelledNotificationMessage;')(...Object.values(env));
  const message=build({settings:{defaultLanguage:'ru'},parent:{language:'ru'},actorName:'Admin',group:{items:
    Array.from({length:200},(_,i)=>({appointmentDate:'2026-12-14',startTime:'10:00',serviceName:'ABA',specialistName:`Specialist ${i}`,note:'Family trip'}))}});
  assert.ok(message.length<=4000);assert.match(message,/Family trip/);assert.match(message,/200/);
});
