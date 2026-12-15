import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { getInternalLessonCards, getInternalLessonDaySummary, toggleInternalLessonDay, changeInternalLessonFilter, internalLessonWeek, shiftInternalLessonDate, formatInternalLessonDate, formatInternalJournalDate, toggleInternalLessonSeriesSelection } from "../src/pages/profile/internal-lessons.helpers.js";
import { useProfileAccess } from "../src/pages/profile/useProfileAccess.js";

test("dated school weeks and labels cross month and year boundaries correctly", () => {
  assert.equal(internalLessonWeek("2027-01-03"), "2026-12-28");
  assert.equal(shiftInternalLessonDate("2026-12-28", 7), "2027-01-04");
  assert.equal(formatInternalLessonDate("2027-01-03"), "03.01.2027");
  assert.equal(formatInternalLessonDate("2027-01-03", true), "03.01");
});

test("one click selects a matching recurring lesson across weekdays including completed cards but not independent lessons",()=>{
  const first={id:1,seriesId:10,clientId:4,specialistId:8,completed:false};
  const items=[first,{...first,id:2},{...first,id:3,completed:true},{...first,id:4,seriesId:11},
    {...first,id:5,clientId:9},{...first,id:6,specialistId:9}];
  assert.deepEqual(toggleInternalLessonSeriesSelection(items,first,[]),[1,2,3]);
  assert.deepEqual(toggleInternalLessonSeriesSelection(items,first,[1,2,3,4]),[4]);
  assert.deepEqual(toggleInternalLessonSeriesSelection(items,items[3],[1,2]),[1,2,4]);
  assert.deepEqual(toggleInternalLessonSeriesSelection(items,items[3],[1,2],false),[4]);
  assert.deepEqual(toggleInternalLessonSeriesSelection(items,first,[4],false),[1,2,3]);
  assert.deepEqual(toggleInternalLessonSeriesSelection(items,first,[1,2],false),[1,2,3]);
  assert.deepEqual(toggleInternalLessonSeriesSelection(items,items[2],[],false),[1,2,3]);
  const detached=[{...first,seriesId:null},{...first,id:2,seriesId:null}];
  assert.deepEqual(toggleInternalLessonSeriesSelection(detached,detached[0],[]),[1]);
});

test("lesson norm management has its own access while warnings do not require that permission",()=>{
  let access;
  function Probe({permissions}) {access=useProfileAccess({permissions},"lesson-norms");return React.createElement("div");}
  renderToStaticMarkup(React.createElement(Probe,{permissions:["appointments.internal-lessons.read"]}));
  assert.equal(access.lessonNormsAccess.read,false);
  assert.equal(access.canAccessForcedView,false);
  renderToStaticMarkup(React.createElement(Probe,{permissions:["appointments.lesson-norms.read","appointments.lesson-norms.update"]}));
  assert.deepEqual(access.lessonNormsAccess,{read:true,update:true});
  assert.equal(access.canAccessForcedView,true);
  assert.equal(access.hasAppointmentsMenuAccess,true);
});

test("each day has exactly one empty add slot after its existing lessons", () => {
  assert.deepEqual(getInternalLessonCards([], 1), [null]);
  const lessons = Array.from({ length: 6 }, (_, i) => ({ id: i + 1, weekDays: [1, 3] }));
  assert.equal(getInternalLessonCards(lessons, 1).length, 7);
  assert.equal(getInternalLessonCards(lessons, 2).length, 1);
  assert.equal(getInternalLessonCards(lessons.slice(0, 1), 3).filter(Boolean).length, 1);
  for (const count of [0,1,4,5,6]) {
    const cards = getInternalLessonCards(lessons.slice(0,count),1);
    assert.equal(cards.filter(card=>card===null).length,1);
    assert.equal(cards.at(-1),null);
    assert.deepEqual(cards.slice(0,-1),lessons.slice(0,count));
  }
});

test("weekday progress counts journal marks per lesson while excluding empty slots and other days", () => {
  const items = [{ id: 1, weekDays: [1, 3], completionByDay: { 1: true } },
    { id: 2, weekDays: [1], completionByDay: { 1: false } }, { id: 3, weekDays: [3], completionByDay: { 3: true } }];
  assert.deepEqual(getInternalLessonDaySummary(items, 1), { total: 2, completed: 1 });
  assert.deepEqual(getInternalLessonDaySummary(items, 3), { total: 2, completed: 1 });
  assert.deepEqual(getInternalLessonDaySummary(items, 7), { total: 0, completed: 0 });
});

test("removing weekdays leaves other days intact and can clear a card entirely", () => {
  assert.deepEqual(toggleInternalLessonDay([1, 3, 5], 3), [1, 5]);
  assert.deepEqual(toggleInternalLessonDay([1], 1), []);
  assert.deepEqual(toggleInternalLessonDay([1, 5], 3), [1, 3, 5]);
});

test("child and specialist selectors clear each other and switch the displayed view", () => {
  let filter = { clientId: "", specialistId: "", mode: "client" };
  filter = changeInternalLessonFilter(filter, "specialistId", "8");
  assert.equal(filter.mode, "specialist");
  filter = changeInternalLessonFilter(filter, "clientId", "4");
  assert.deepEqual(filter, { clientId: "4", specialistId: "", mode: "client" });
  filter = changeInternalLessonFilter(filter, "specialistId", "8");
  assert.deepEqual(filter, { clientId: "", specialistId: "8", mode: "specialist" });
});

test("internal lessons have independent route and action permissions", () => {
  let snapshot;
  function Probe({ permissions }) {
    snapshot = useProfileAccess({ username: "tester", permissions }, "internal-lessons");
    return React.createElement("div");
  }
  renderToStaticMarkup(React.createElement(Probe, { permissions: ["appointments.internal-lessons.read", "appointments.internal-lessons.create"] }));
  assert.equal(snapshot.canAccessForcedView, true);
  assert.equal(snapshot.hasAppointmentsMenuAccess, true);
  assert.equal(snapshot.canOpenAppointmentSchedule, false);
  assert.deepEqual(snapshot.internalLessonsAccess, { read: true, create: true, update: false, delete: false });
  renderToStaticMarkup(React.createElement(Probe, { permissions: ["appointments.planner.read"] }));
  assert.equal(snapshot.canAccessForcedView, false);
});

test("journal-only users can open the journal without planner or schedule editing access", () => {
  let snapshot;
  function Probe() {
    snapshot = useProfileAccess({ username: "auditor", permissions: ["appointments.internal-journal.read"] }, "internal-journal");
    return React.createElement("div");
  }
  renderToStaticMarkup(React.createElement(Probe));
  assert.equal(snapshot.canAccessForcedView, true);
  assert.equal(snapshot.hasAppointmentsMenuAccess, true);
  assert.equal(snapshot.canOpenAppointmentSchedule, false);
  assert.equal(snapshot.internalLessonsAccess.read, false);
  assert.deepEqual(snapshot.internalJournalAccess, { read: true, update: false });
});

test("journal distinguishes lesson dates from mark dates at the Tashkent midnight boundary",()=>{
  assert.equal(formatInternalJournalDate('2026-12-14','ru'),'14.12.2026');
  assert.equal(formatInternalJournalDate('2026-12-14T20:30:00Z','ru',true),'15.12.2026');
  assert.equal(formatInternalJournalDate('2026-12-14T18:30:00Z','ru',true),'14.12.2026');
  for(const language of ['ru','uz']){
    assert.equal(formatInternalJournalDate(null,language,true),'\u2014');
    assert.equal(formatInternalJournalDate('invalid',language,true),'\u2014');
  }
});
