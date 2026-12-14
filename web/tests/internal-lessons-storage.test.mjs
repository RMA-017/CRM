import assert from "node:assert/strict";
import test from "node:test";
import { internalLessonStorageKey, readInternalLessonSelection, saveInternalLessonSelection } from "../src/pages/profile/internal-lessons.storage.js";
import { internalLessonWeek, shiftInternalLessonDate } from "../src/pages/profile/internal-lessons.helpers.js";
function memory(){const data=new Map();return {getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value)};}
const selection={filter:{clientId:'42',specialistId:'',mode:'client'},weekStart:shiftInternalLessonDate(internalLessonWeek(),7)};
test('school selection survives refresh while the displayed week resets to the current week',()=>{
  const storage=memory(),key=internalLessonStorageKey(7,2);
  saveInternalLessonSelection(key,selection,storage);assert.deepEqual(readInternalLessonSelection(key,storage),{...selection,weekStart:internalLessonWeek()});
  assert.equal(Object.hasOwn(JSON.parse(storage.getItem(key)),'weekStart'),false);
  // Ignore a week saved by an earlier frontend version, without losing the selected child.
  storage.setItem(key,JSON.stringify(selection));
  assert.deepEqual(readInternalLessonSelection(key,storage),{...selection,weekStart:internalLessonWeek()});
  const specialist={...selection,filter:{clientId:'',specialistId:'8',mode:'specialist'}};
  saveInternalLessonSelection(key,specialist,storage);assert.deepEqual(readInternalLessonSelection(key,storage),{...specialist,weekStart:internalLessonWeek()});
  const cleared={...selection,filter:{clientId:'',specialistId:'',mode:'client'}};
  saveInternalLessonSelection(key,cleared,storage);assert.deepEqual(readInternalLessonSelection(key,storage),{...cleared,weekStart:internalLessonWeek()});
});
test('school selections are isolated by both organization and user, with no unscoped fallback',()=>{
  const storage=memory();saveInternalLessonSelection(internalLessonStorageKey(7,2),selection,storage);
  for(const key of [internalLessonStorageKey(8,2),internalLessonStorageKey(7,3),internalLessonStorageKey('',2)]){
    assert.equal(readInternalLessonSelection(key,storage).filter.clientId,'');
  }
});
test('invalid persisted selections and dates fall back safely and keep at most one filter',()=>{
  const storage=memory(),key=internalLessonStorageKey(7,2);
  for(const raw of ['broken','null','[]','{}']){storage.setItem(key,raw);assert.equal(readInternalLessonSelection(key,storage).filter.clientId,'');}
  for(const date of ['2026-02-30','not-a-date','9999-01-04']){
    storage.setItem(key,JSON.stringify({...selection,weekStart:date,filter:{clientId:'-1',specialistId:'2147483648',mode:'specialist'}}));
    const restored=readInternalLessonSelection(key,storage);assert.equal(restored.weekStart,internalLessonWeek());assert.equal(restored.filter.specialistId,'');
  }
  saveInternalLessonSelection(key,{...selection,filter:{clientId:'42',specialistId:'8',mode:'specialist'}},storage);
  assert.deepEqual(readInternalLessonSelection(key,storage).filter,{clientId:'',specialistId:'8',mode:'specialist'});
});
test('blocked browser storage never stops the school page from opening',()=>{
  const broken={getItem(){throw Error('Disabled');},setItem(){throw Error('Disabled');}};
  assert.doesNotThrow(()=>saveInternalLessonSelection('key',selection,broken));
  assert.equal(readInternalLessonSelection('key',broken).weekStart,internalLessonWeek());
  const previous=globalThis.window;
  try{globalThis.window={get localStorage(){throw Error('Disabled');}};
    assert.doesNotThrow(()=>readInternalLessonSelection('key'));
    assert.doesNotThrow(()=>saveInternalLessonSelection('key',selection));
  }finally{if(previous===undefined)delete globalThis.window;else globalThis.window=previous;}
});
