import assert from "node:assert/strict";
import test from "node:test";
import { telegramChildName } from "../src/modules/telegram-bot/telegram-child-name.js";
import { formatSpecialistNotification } from "../src/modules/telegram-bot/telegram-specialist-notifications.service.js";
import { formatPersonName } from "../../shared/person-name.js";

test("bot child names consistently show first name and surname without patronymics for supported data sources", () => {
  for (const child of [
    { first_name: "Юсуфбек", last_name: "Лутфуллаев", middle_name: "Саидович" },
    { firstName: "Юсуфбек", lastName: "Лутфуллаев", middleName: "Саидович" },
    { clientFirstName: "Юсуфбек", clientLastName: "Лутфуллаев", clientMiddleName: "Саидович" }
  ]) assert.equal(telegramChildName(child), "Юсуфбек Лутфуллаев");
  assert.equal(telegramChildName({ first_name: " Ali ", last_name: " Karimov ", middle_name: null }), "Ali Karimov");
  assert.equal(telegramChildName(null), "");
  assert.equal(telegramChildName({firstName:'Amir Temur',lastName:'Abdu Rahmon',middleName:'Father Name'}),'Amir Temur Abdu Rahmon');
  assert.equal(formatPersonName({firstName:'Ali',lastName:'Karimov',middleName:'Valiyevich'}),'Ali Karimov Valiyevich');
});

test("bot notifications prefer ordered name fields over planner's preformatted surname-first text", () => {
  const message = formatSpecialistNotification({ language: "uz", user_id: 8, event_type: "schedule-created",
    payload: { data: { clientName: "Karimov Ali Valiyevich", items: [{ specialistId: 8,
      firstName: "Ali", lastName: "Karimov", middleName: "Valiyevich" }] } } });
  assert.equal(message, "Dars yaratildi\nAli Karimov");
});

test("created, updated, deleted and parent-cancelled Telegram notifications omit child patronymics in both languages",()=>{
  for(const language of ['ru','uz']) for(const event_type of ['schedule-created','schedule-updated','schedule-deleted','appointment-parent-cancelled']) {
    const message=formatSpecialistNotification({language,event_type,user_id:8,payload:{data:{
      clientName:'Amir Temur Abdu Rahmon ChildPatronymic',specialistName:'Specialist Full Name',
      items:[{specialistId:8,firstName:'Amir Temur',lastName:'Abdu Rahmon',middleName:'ChildPatronymic'}]}}});
    assert.ok(message.includes('Amir Temur Abdu Rahmon'));
    assert.ok(!message.includes('ChildPatronymic'));
    assert.ok(message.includes('Specialist Full Name'));
  }
});
