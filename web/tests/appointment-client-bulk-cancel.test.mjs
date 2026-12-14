import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { LITERAL_TRANSLATIONS, PATTERN_TRANSLATIONS } from "../src/i18n/translations.js";

const source=await readFile(new URL("../src/pages/profile/AppointmentScheduler.jsx",import.meta.url),"utf8");
function compile(start,end,env,name){
  const body=source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));
  return new Function(...Object.keys(env),`${body};return ${name};`)(...Object.values(env));
}
function openFor(clientId,specialistId){
  let state=null,message='';
  const open=compile('  function openSpecialistBulkCancelModal()','  useImperativeHandle',{
    vipOnly:false,canUpdateAppointments:true,normalizedSelectedPlannerClientFilterId:clientId,selectedSpecialistId:specialistId,
    setMessage:value=>{message=value;},setSpecialistSelectError:()=>{},canMutateSpecialistId:()=>true,
    formatDateYmd:value=>value,weekDays:[{date:'2027-01-04'},{date:'2027-01-10'}],weekStartDate:'2027-01-04',weekEndDate:'2027-01-10',
    specialistOptions:[{value:'8',label:'Specialist'}],setSpecialistBulkCancelModal:value=>{state=value;},
    getClientDisplayName:client=>client.name,selectedPlannerFilterClient:{id:4,name:'Selected child'}
  },'openSpecialistBulkCancelModal');
  open();return {state,message};
}
test("bulk cancel modal targets the selected child across specialists, or retains specialist mode",()=>{
  const child=openFor('4','8').state;
  assert.equal(child.clientId,'4');assert.equal(child.clientName,'Selected child');assert.equal(child.specialistId,'');
  assert.equal(child.dateFrom,'2027-01-04');assert.equal(child.dateTo,'2027-01-10');
  const specialist=openFor('','8').state;
  assert.equal(specialist.specialistId,'8');assert.equal(specialist.clientId,'');
  assert.equal(openFor('','').state,null);
});
test("child bulk cancellation submits clientId without specialistId and refreshes the planner",async()=>{
  let state={...openFor('4','8').state,reason:'Family trip'},payload=null,refreshed=false;
  const submit=compile('  async function handleSpecialistBulkCancelSubmit','  async function handleDayBulkEditSubmit',{
    specialistBulkCancelModal:state,canUpdateAppointments:true,canMutateSpecialistId:()=>{throw Error('No specialist selected');},
    setSpecialistBulkCancelModal:value=>{state=typeof value==='function'?value(state):value;},setMessage:()=>{},
    apiFetch:async(url,options)=>{assert.equal(url,'/api/appointments/schedules/bulk-cancel');payload=JSON.parse(options.body);return {ok:true};},
    readApiResponseData:async()=>({cancelledCount:2}),refreshPlannerServerState:async()=>{refreshed=true;}
  },'handleSpecialistBulkCancelSubmit');
  await submit({preventDefault(){}});
  assert.equal(payload.reason,'Family trip');
  assert.equal(payload.clientId,'4');assert.ok(!Object.hasOwn(payload,'specialistId'));
  assert.equal(payload.dateFrom,'2027-01-04');assert.equal(payload.dateTo,'2027-01-10');
  assert.equal(refreshed,true);assert.equal(state.open,false);
});

test("bulk cancellation validation and result messages have both Uzbek and Russian translations",()=>{
  const submit=source.slice(source.indexOf('  async function handleSpecialistBulkCancelSubmit'),source.indexOf('  async function handleDayBulkEditSubmit'));
  const messages=[...submit.matchAll(/setBulkCancelError\("([^"]+)"\)/g)].map(match=>match[1]);
  messages.push('No appointments matched the selected interval.','Failed to cancel selected appointments.','Appointments cancelled.','Close bulk cancel modal');
  for(const message of messages){
    const entry=LITERAL_TRANSLATIONS.find(item=>item.en===message);
    assert.ok(entry?.uz && entry?.ru,`Missing translation: ${message}`);
  }
  const message='3 appointments cancelled.';
  const pattern=PATTERN_TRANSLATIONS.find(item=>item.pattern.test(message));
  assert.ok(pattern);
  for(const language of ['uz','ru']){
    const translated=message.replace(pattern.pattern,pattern[language]);
    assert.notEqual(translated,message);assert.ok(translated.includes('3'));
  }
});
