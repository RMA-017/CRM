import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import pool from "../src/config/db.js";
import { telegramWebhookRoutes } from "../src/modules/telegram-bot/telegram-bot.routes.js";
import { BOT_UI_TEXT, botToday, botDayLabel, isBotDate, shiftBotDate, buildBotCalendar, buildBotDateNavigation, splitBotScreen } from "../src/modules/telegram-bot/telegram-calendar.js";
import { createTelegramNavigator, handleTelegramNavigation } from "../src/modules/telegram-bot/telegram-navigation.service.js";
import { telegramInteractionContext } from "../src/modules/telegram-bot/telegram-interaction-context.js";

const settings = { organizationId: 7, botToken: "test-token" };
const from = { id: 101, language_code: "uz" };
const chat = { id: 101, type: "private" };
const parent = { id: 10, isActive: true, phoneDigits: "998901234567", phoneNumber: "+998901234567", language: "uz" };

function setup({ state = {}, query = async () => ({ rows: [] }), telegram, adapters = {} } = {}) {
  const calls = [];
  const queries = [];
  let messageId = 40;
  const session = { language: "uz", contacts: {}, view: {}, keyboard_cleared: true, ...state };
  const api = async (token, method, payload) => {
    calls.push({ method, payload });
    if (telegram) return telegram(method, payload);
    return { message_id: method === "editMessageText" ? payload.message_id : ++messageId };
  };
  const db = { query: async (sql, params) => { queries.push({ sql, params }); return query(sql, params); } };
  const legacy = {
    getParent: async () => null, clearPending: async () => {}, children: async () => [], parentLanguage: async () => {},
    linkParent: async () => {}, day: async () => {}, callback: async () => {}, text: async () => {}, hasPending: async () => false,
    appointment: async () => ({ appointmentDate: "2026-10-23" }), ...adapters
  };
  const navigator = createTelegramNavigator({ settings, session, db, api, legacy, from, chat });
  return { navigator, session, calls, queries, db, api, legacy };
}

function callback(data) { return { callback_query: { data, id: "callback", from, message: { chat, message_id: 44 } } }; }
function contact(userId = 101) { return { message: { contact: { user_id: userId, phone_number: "+998901234567" }, from, chat } }; }

test("webhook requests a Telegram retry when processing fails instead of acknowledging lost work", async (t) => {
  const original = pool.query;
  pool.query = async () => { throw new Error("Database unavailable"); };
  const app = Fastify();
  await app.register(telegramWebhookRoutes);
  t.after(async () => { pool.query = original; await app.close(); });
  const failed = await app.inject({ method: "POST", url: "/webhook/7/test-secret", payload: { update_id: 1, message: { from, chat, text: "/start" } } });
  assert.equal(failed.statusCode, 503);
  assert.deepEqual(failed.json(), { ok: false });
  const ignored = await app.inject({ method: "POST", url: "/webhook/invalid/test-secret", payload: {} });
  assert.equal(ignored.statusCode, 200);
});

test("calendar handles leap years, rejects invalid dates, and exposes every day as a callback", () => {
  assert.equal(botDayLabel("2026-10-21", "uz"), "Chorshanba 21-oktabr");
  assert.equal(botDayLabel("2026-10-21", "ru"), "Среда 21 октября");
  assert.equal(isBotDate("2028-02-29"), true);
  assert.equal(isBotDate("2026-02-29"), false);
  assert.equal(isBotDate("2026-13-01"), false);
  assert.equal(shiftBotDate("2028-02-28", 1), "2028-02-29");
  assert.equal(botToday(new Date("2026-10-22T20:00:00Z")), "2026-10-23");
  for (const language of ["uz", "ru"]) {
    const result = buildBotCalendar(language, "2028-02", "2028-02-29");
    const buttons = result.replyMarkup.inline_keyboard.flat();
    assert.deepEqual(result.replyMarkup.inline_keyboard[0].map((button) => button.text), ["◀️", "▶️"]);
    const days = buttons.filter((button) => button.callback_data.startsWith("ui:day:") && button.text !== BOT_UI_TEXT[language].back);
    assert.equal(days.length, 29);
    assert.ok(days.some((button) => button.callback_data === "ui:day:2028-02-29"));
    assert.ok(buttons.every((button) => Buffer.byteLength(button.callback_data) <= 64));
    assert.ok(result.replyMarkup.inline_keyboard.slice(1, -1).every((row) => row.length === 7));
  }
  assert.deepEqual(buildBotDateNavigation("ru", "2026-10-23")[0].map((button) => button.text), ["◀️", "📅", "▶️"]);
});

test("long screens paginate without breaking emoji or exceeding Telegram text limits", () => {
  const text = "👩‍🏫 Test\n".repeat(1200);
  const pages = splitBotScreen(text);
  assert.ok(pages.length > 1);
  assert.equal(pages.join(""), text);
  assert.ok(pages.every((page) => page.length <= 3800 && !/[\uD800-\uDBFF]$/.test(page)));
});

test("four main buttons stay in the reply keyboard and only inline controls are cleared", async () => {
  const { navigator, calls, session } = setup();
  await navigator.mainMenu();
  assert.deepEqual(calls[0].payload.reply_markup.keyboard.flat().map((button) => button.text),
    [BOT_UI_TEXT.uz.parent, BOT_UI_TEXT.uz.caregiver, BOT_UI_TEXT.uz.specialist, BOT_UI_TEXT.uz.settings]);
  assert.equal(calls[0].payload.reply_markup.is_persistent, true);
  assert.deepEqual(calls[0].payload.reply_markup.keyboard.map((row) => row.length), [2, 2]);
  assert.equal(calls[0].payload.reply_markup.one_time_keyboard, false);
  await navigator.process(callback("ui:settings"));
  await navigator.process(callback("ui:home"));
  assert.ok(calls.some((call) => call.method === "editMessageReplyMarkup" && call.payload.reply_markup.inline_keyboard.length === 0));
  assert.ok(calls.every((call) => call.method !== "deleteMessage" && !call.payload.reply_markup?.remove_keyboard));
  assert.equal(session.ui_message_id, null);
});

test("missing editable messages are replaced and the stale menu is cleaned up", async () => {
  const { navigator, calls, session } = setup({ state: { ui_message_id: 20 }, telegram: async (method) => {
    if (method === "editMessageText") throw new Error("Bad Request: message to edit not found");
    return { message_id: 30 };
  } });
  await navigator.display("Updated inline screen");
  assert.equal(session.ui_message_id, 30);
  assert.deepEqual(calls.map((call) => call.method), ["editMessageText", "sendMessage", "editMessageReplyMarkup"]);
  assert.equal(calls[2].payload.message_id, 20);
});

test("unchanged messages do not create duplicates and transient API errors do not trigger a send", async () => {
  for (const [message, reject] of [["Bad Request: message is not modified", false], ["Too Many Requests: retry after 5", true]]) {
    const { navigator, calls } = setup({ state: { ui_message_id: 20 }, telegram: async () => { throw new Error(message); } });
    if (reject) await assert.rejects(navigator.display("Screen"), /Too Many/);
    else await navigator.display("Screen");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "editMessageText");
  }
});

test("caregiver contact verification rejects another person's contact and then links the real one", async () => {
  const { navigator, session, queries, calls } = setup({ query: async (sql) => {
    if (sql.includes("FROM caregivers")) return { rows: [{ id: 9, name: "Caregiver" }] };
    return { rows: [{ id: 4, name: "Child" }] };
  } });
  await navigator.process(callback("ui:role:caregiver"));
  assert.equal(session.awaiting_role, "caregiver");
  await navigator.process(contact(999));
  assert.equal(session.contacts.caregiver, undefined);
  assert.equal(queries.length, 0);
  await navigator.process(contact());
  assert.equal(session.contacts.caregiver, "+998901234567");
  assert.equal(session.active_role, "caregiver");
  assert.equal(session.awaiting_role, null);
  assert.equal(session.contact_prompt_id, null);
  assert.equal(session.view.kind, "children");
  assert.ok(calls.some((call) => call.payload.reply_markup?.keyboard?.length === 2));
  assert.ok(calls.every((call) => call.method !== "deleteMessage" && !call.payload.reply_markup?.remove_keyboard));
  assert.ok(!calls.some((call) => call.method === "sendMessage" && call.payload.text === BOT_UI_TEXT.uz.caregiver));
  assert.equal(calls.filter((call) => call.payload.text === BOT_UI_TEXT.uz.contactSaved).length, 1);
  const before = calls.length;
  await navigator.process({ message: { from, chat, text: BOT_UI_TEXT.uz.caregiver } });
  assert.equal(session.view.kind, "children");
  assert.ok(!calls.slice(before).some((call) => call.payload.text === BOT_UI_TEXT.uz.contactSaved || call.payload.text === BOT_UI_TEXT.uz.caregiver || call.payload.reply_markup?.keyboard?.flat().some((b) => b.request_contact)));
});

test("each role opens a separate contact/back keyboard and back restores the main keyboard", async () => {
  for (const language of ["uz", "ru"]) {
    for (const role of ["parent", "caregiver", "specialist"]) {
      const { navigator, session, calls } = setup({ state: { language, ui_message_id: 20 } });
      await navigator.process({ message: { message_id: 99, from, chat, text: BOT_UI_TEXT[language][role] } });
      assert.equal(session.awaiting_role, role);
      const keyboard = calls.at(-1).payload.reply_markup;
      assert.equal(keyboard.keyboard[0][0].request_contact, true);
      assert.deepEqual(keyboard.keyboard, [[{ text: BOT_UI_TEXT[language].contact, request_contact: true }], [{ text: BOT_UI_TEXT[language].back }]]);
      assert.equal(keyboard.is_persistent, true);
      assert.ok(calls.every((call) => call.method !== "deleteMessage"));
      await navigator.process({ message: { from, chat, text: BOT_UI_TEXT[language].back } });
      assert.equal(session.awaiting_role, null);
      assert.deepEqual(calls.at(-1).payload.reply_markup.keyboard.map((row) => row.length), [2, 2]);
      assert.ok(!calls.at(-1).payload.reply_markup.keyboard.flat().some((button) => button.request_contact));
    }
  }
});

test("caregiver child opens internal lessons directly and old therapy callbacks cannot expose planner", async () => {
  const { navigator, session, calls, queries } = setup({
    state: { active_role: "caregiver", contacts: { caregiver: "+998901234567" }, view: { kind: "children" } },
    query: async (sql) => {
      if (sql.includes("FROM caregivers")) return { rows: [{ id: 9, name: "Caregiver" }] };
      if (sql.includes("FROM internal_lesson_completions")) return { rows: [] };
      if (sql.includes("FROM internal_lesson_occurrences")) return { rows: [{ id: 1, client_id: 4, child_name: "Child", specialist_name: "Specialist", completed: true }] };
      return { rows: [{ id: 4, name: "Child" }] };
    }
  });
  await navigator.process(callback("ui:child:4"));
  assert.equal(session.view.kind, "school");
  assert.equal(session.view.clientId, 4);
  assert.ok(calls.at(-1).payload.text.includes("Specialist"));
  assert.ok(!calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "ui:section:therapy"));
  await navigator.process(callback("ui:section:therapy"));
  assert.equal(session.view.kind, "school");
  assert.ok(!queries.some(({ sql }) => sql.includes("FROM appointment_schedules")));
  assert.ok(calls.every((call) => call.method !== "deleteMessage"));
});

test("verified role contacts are reused across menu visits while revoked contacts require verification again", async () => {
  let active = true;
  const contacts = { parent: parent.phoneNumber, caregiver: parent.phoneNumber, specialist: parent.phoneNumber };
  const { navigator, calls, session } = setup({ state: { contacts: { ...contacts } },
    query: async (sql) => {
      if (sql.includes("FROM caregivers") || sql.includes("FROM users")) return { rows: active ? [{ id: 8, name: "Staff" }] : [] };
      return { rows: [] };
    }, adapters: { getParent: async () => parent, children: async () => [] }
  });
  for (const role of ["parent", "caregiver", "specialist", "caregiver", "parent"]) {
    await navigator.process({ message: { from, chat, text: BOT_UI_TEXT.uz[role] } });
    assert.equal(session.active_role, role);
    assert.equal(session.awaiting_role, null);
    await navigator.mainMenu();
  }
  assert.ok(!calls.some((call) => call.payload.reply_markup?.keyboard?.flat().some((b) => b.request_contact)));
  assert.deepEqual(session.contacts, contacts);
  active = false;
  await navigator.process(callback("ui:role:caregiver"));
  assert.equal(session.awaiting_role, "caregiver");
  assert.equal(session.contacts.caregiver, undefined);
  assert.equal(session.contacts.parent, contacts.parent);
  assert.equal(session.contacts.specialist, contacts.specialist);
  assert.ok(calls.at(-1).payload.reply_markup.keyboard[0][0].request_contact);
});

test("stop persists an inactive session, ignores old buttons and contacts, and start requires fresh verification", async () => {
  const { navigator, session, calls, queries } = setup({
    state: { contacts: { parent: parent.phoneNumber, caregiver: parent.phoneNumber, specialist: parent.phoneNumber }, active_role: "parent", ui_message_id: 20 },
    adapters: { getParent: async () => parent }
  });
  await navigator.process({ message: { from, chat, text: "/stop" } });
  assert.deepEqual(session.contacts, {});
  assert.equal(session.view.stopped, true);
  assert.equal(session.active_role, null);
  assert.equal(calls.at(-1).payload.reply_markup.remove_keyboard, true);
  assert.ok(queries.some(({ sql }) => sql.includes("is_active = FALSE")));
  const before = calls.length;
  await navigator.process(callback("resp:coming:50"));
  await navigator.process(callback("ui:home"));
  await navigator.process(contact());
  await navigator.process({ message: { from, chat, text: BOT_UI_TEXT.uz.caregiver } });
  assert.equal(calls.length, before);
  await navigator.process({ message: { from, chat, text: "/start" } });
  assert.equal(session.view.stopped, undefined);
  assert.deepEqual(session.contacts, {});
  assert.deepEqual(calls.at(-1).payload.reply_markup.keyboard.map((row) => row.length), [2, 2]);
  await navigator.process(callback("ui:role:parent"));
  assert.equal(session.awaiting_role, "parent");
  assert.equal(calls.at(-1).payload.reply_markup.keyboard[0][0].request_contact, true);
});

test("Russian caregiver menu reopens without a main-menu message, including older text-only keyboards", async () => {
  const { navigator, calls, session } = setup({
    state: { language: "ru", contacts: { caregiver: parent.phoneNumber }, keyboard_cleared: true },
    query: async (sql) => ({ rows: sql.includes("FROM caregivers") ? [{ id: 9, name: "Caregiver" }] : [] })
  });
  await navigator.process({ message: { from, chat, text: "Я воспитатель" } });
  assert.equal(session.view.kind, "children");
  assert.ok(!calls.some((call) => call.payload.text === BOT_UI_TEXT.ru.main));
  const before = calls.length;
  await navigator.process({ message: { from, chat, text: BOT_UI_TEXT.ru.caregiver } });
  assert.equal(session.view.kind, "children");
  assert.equal(calls.slice(before).filter((call) => call.method === "sendMessage").length, 1);
  assert.ok(!calls.some((call) => call.payload.text === BOT_UI_TEXT.ru.main));
});

test("specialist contact flow never repeats the role title and reopening uses the saved contact", async () => {
  const { navigator, calls, session } = setup({ state: { language: "ru" },
    query: async (sql) => ({ rows: sql.includes("FROM users") ? [{ id: 8, name: "Ziyoda Usmanova" }] : [] })
  });
  await navigator.process({ message: { from, chat, text: BOT_UI_TEXT.ru.specialist } });
  assert.equal(calls.at(-1).payload.text, BOT_UI_TEXT.ru.askContact);
  await navigator.process(contact());
  assert.equal(session.awaiting_role, null);
  assert.equal(calls.at(-1).payload.text, "Ziyoda Usmanova");
  assert.ok(calls.every((call) => !call.payload.text?.includes(BOT_UI_TEXT.ru.specialist)));
  const before = calls.length;
  await navigator.process({ message: { from, chat, text: BOT_UI_TEXT.ru.specialist } });
  assert.equal(session.awaiting_role, null);
  assert.ok(!calls.slice(before).some((call) => call.payload.text === BOT_UI_TEXT.ru.askContact || call.payload.text === BOT_UI_TEXT.ru.contactSaved));
});

test("unknown specialist contact shows only the access error without repeating role and contact instructions", async () => {
  const { navigator, calls, session } = setup({ state: { language: "ru", awaiting_role: "specialist" } });
  await navigator.process(contact());
  assert.equal(calls.at(-1).payload.text, BOT_UI_TEXT.ru.noAccess);
  assert.equal(session.contacts.specialist, undefined);
  assert.equal(calls.at(-1).payload.reply_markup.keyboard[0][0].request_contact, true);
});

test("language changes refresh the keyboard without reporting a saved contact or changing identities", async () => {
  const contacts = { caregiver: parent.phoneNumber };
  const { navigator, session, calls } = setup({ state: { contacts: { ...contacts } } });
  await navigator.process(callback("ui:settings"));
  await navigator.process(callback("ui:language:ru"));
  assert.equal(session.language, "ru");
  assert.equal(session.view.kind, "main");
  assert.equal(session.ui_message_id, null);
  assert.equal(calls.at(-1).payload.text, "Язык изменён.");
  assert.ok(!calls.at(-1).payload.reply_markup.inline_keyboard);
  assert.deepEqual(session.contacts, contacts);
  assert.ok(!calls.some((call) => [BOT_UI_TEXT.uz.contactSaved, BOT_UI_TEXT.ru.contactSaved].includes(call.payload.text)));
  const keyboard = calls.find((call) => call.payload.reply_markup?.keyboard);
  assert.deepEqual(keyboard.payload.reply_markup.keyboard.flat().map((b) => b.text), [BOT_UI_TEXT.ru.parent, BOT_UI_TEXT.ru.caregiver, BOT_UI_TEXT.ru.specialist, BOT_UI_TEXT.ru.settings]);
});

test("settings only offer language and stale contact-change buttons cannot clear verified contacts", async () => {
  const { navigator, session, queries, calls } = setup({ state: { contacts: { parent: "one", caregiver: "two", specialist: "three" } } });
  await navigator.process(callback("ui:settings"));
  assert.deepEqual(calls.at(-1).payload.reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ["ui:language:uz", "ui:language:ru"]);
  await navigator.process(callback("ui:contact:parent"));
  assert.deepEqual(session.contacts, { parent: "one", caregiver: "two", specialist: "three" });
  assert.equal(session.awaiting_role, null);
  assert.ok(!queries.some(({ sql }) => sql.includes("is_active = FALSE")));
  assert.ok(!calls.some((call) => call.payload.reply_markup?.keyboard?.flat().some((b) => b.request_contact)));
});

test("unassigned caregiver children are denied on every day and cached text navigation", async () => {
  const { navigator, session, calls, queries } = setup({
    state: { active_role: "caregiver", contacts: { caregiver: "+998901234567" }, view: { kind: "school", clientId: 4, date: "2026-10-23", textPages: { pages: ["PRIVATE CHILD DATA"], rows: [] } } },
    query: async (sql) => sql.includes("FROM caregivers") ? { rows: [{ id: 9, name: "Caregiver" }] } : { rows: [] }
  });
  await navigator.process(callback("ui:text:0"));
  assert.ok(!calls.some((call) => call.payload.text?.includes("PRIVATE CHILD DATA")));
  await navigator.dayView("2026-10-23");
  assert.ok(!queries.some(({ sql }) => sql.includes("FROM internal_lesson_occurrences")));
  assert.equal(session.active_role, "caregiver");
});

test("specialist school and therapy views use separate data sources and the same calendar", async () => {
  const { navigator, session, calls, queries } = setup({
    state: { active_role: "specialist", contacts: { specialist: "+998901234567" }, view: { kind: "sections" } },
    query: async (sql) => {
      if (sql.includes("FROM users")) return { rows: [{ id: 8, name: "Specialist" }] };
      if (sql.includes("FROM internal_lesson_occurrences")) return { rows: [{ id: 1, child_name: "Child", specialist_name: "Specialist" }] };
      return { rows: [{ id: 2, child_name: "Child", specialist_name: "Specialist", start_time: "10:00", end_time: "10:30", service_name: "Therapy", status: "pending" }] };
    }
  });
  await navigator.process(callback("ui:section:school"));
  await navigator.process(callback("ui:day:2026-10-23"));
  const school = queries.find(({ sql }) => sql.includes("FROM internal_lesson_occurrences"));
  assert.equal(school.params[3], 8);
  assert.ok(!school.sql.includes("appointment_schedules"));
  assert.ok(!calls.at(-1).payload.text.includes("10:00"));
  await navigator.process(callback("ui:calendar:2026-10"));
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((button) => button.callback_data === "ui:day:2026-10-17"));
  await navigator.process(callback("ui:section:therapy"));
  assert.equal(session.view.kind, "therapy");
  assert.ok(queries.some(({ sql, params }) => sql.includes("FROM appointment_schedules") && params[3] === 8));
  assert.ok(!calls.at(-1).payload.text.includes("10:00"));
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((b) => b.text.includes("Child")));
});

test("therapy reads planner marks, renders child buttons only and blocks cancelled stale callbacks", async () => {
  const lessons = ["pending", "confirmed", "cancelled", "no-show"].map((status, i) => ({
    id: i + 1, client_id: 4, child_name: `Child ${i + 1}`, status
  }));
  const { navigator, calls, queries } = setup({
    state: { language: "ru", active_role: "specialist", contacts: { specialist: "+998901234567" }, view: { kind: "therapy" } },
    query: async (sql) => {
      if (sql.includes("FROM users")) return { rows: [{ id: 8, name: "Specialist" }] };
      if (sql.includes("FOR UPDATE")) return { rows: [{ status: "cancelled" }] };
      return { rows: lessons };
    }
  });
  const date = botToday();
  await navigator.process(callback(`ui:day:${date}`));
  let screen = calls.at(-1).payload;
  assert.equal(screen.text, `${BOT_UI_TEXT.ru.therapy}\n\n${botDayLabel(date, "ru")}`);
  const buttons = screen.reply_markup.inline_keyboard.slice(0, 4).flat();
  assert.deepEqual(buttons.map((b) => b.text), ["☐ Child 1", "✅ Child 2", "❌ Child 3", "❌ Child 4"]);
  assert.equal(buttons[0].callback_data, `ui:therapy:1:4:${date}:1`);
  assert.equal(buttons[1].callback_data, `ui:therapy:2:4:${date}:0`);
  assert.equal(buttons[2].callback_data, "ui:noop");
  assert.equal(buttons[3].callback_data, "ui:noop");
  await navigator.process(callback(`ui:therapy:1:4:${date}:1`));
  assert.ok(!queries.some(({ sql }) => /UPDATE appointment_schedules/.test(sql)));
  lessons[0].status = "confirmed";
  await navigator.process(callback(`ui:day:${date}`));
  screen = calls.at(-1).payload;
  assert.equal(screen.reply_markup.inline_keyboard[0][0].text, "✅ Child 1");
});

test("caregiver reads assigned child's current schedule and latest journal mark without editing it", async () => {
  let completed = true;
  const { navigator, calls, queries } = setup({
    state: { active_role: "caregiver", contacts: { caregiver: "+998901234567" }, view: { kind: "school", clientId: 4 } },
    query: async (sql) => {
      if (sql.includes("FROM caregivers")) return { rows: [{ id: 9, name: "Caregiver" }] };
      if (sql.includes("FROM internal_lesson_occurrences")) return { rows: [{ id: 1, child_name: "Child", specialist_name: "Updated specialist", position_name: "Logoped", service_name: "ABA", completed }] };
      if (sql.includes("caregiver_clients")) return { rows: [{ id: 4 }] };
      return { rows: [] };
    }
  });
  await navigator.dayView("2026-10-23");
  assert.ok(calls.at(-1).payload.text.includes("\u2705 1. Updated specialist-ABA"));
  assert.ok(!calls.at(-1).payload.text.includes("1. Child"));
  assert.ok(!calls.at(-1).payload.text.includes(`${BOT_UI_TEXT.uz.staff}:`));
  assert.ok(calls.at(-1).payload.text.includes("Updated specialist"));
  assert.ok(!calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((b) => b.callback_data.startsWith("ui:occcomplete:")));
  const school = queries.find(({ sql }) => sql.includes("FROM internal_lesson_occurrences"));
  assert.deepEqual(school.params, [7, 5, 4, null, 9, "2026-10-23"]);
  assert.ok(school.sql.includes("FROM internal_lesson_journal_events"));
  assert.ok(school.sql.includes("ORDER BY e.version DESC LIMIT 1"));
  completed = false;
  await navigator.dayView("2026-10-23");
  assert.ok(!calls.at(-1).payload.text.includes("\u2705"));
  const before = queries.length;
  await navigator.process(callback("ui:occcomplete:1:2026-10-23:1"));
  assert.equal(queries.length, before);
});

test("old recurring-rule completion buttons refresh dated school schedules without writing a mark", async () => {
  const { navigator, queries } = setup({
    state: { active_role: "specialist", contacts: { specialist: "+998901234567" }, view: { kind: "school", date: "2026-10-23" } },
    query: async (sql) => sql.includes("FROM users") ? { rows: [{ id: 8, name: "Specialist" }] } : { rows: [] }
  });
  await navigator.process(callback("ui:complete:1:4:2026-10-23:1"));
  assert.ok(queries.some(({sql})=>sql.includes("FROM internal_lesson_occurrences")));
  assert.ok(!queries.some(({sql})=>sql.includes("INSERT INTO internal_lesson_completions")));
});

test("school view retains standalone imported history and makes future dates read-only", async () => {
  const { navigator, calls, queries } = setup({
    state: { active_role: "specialist", contacts: { specialist: "+998901234567" }, view: { kind: "school" } },
    query: async (sql) => {
      if (sql.includes("FROM users")) return { rows: [{ id: 8, name: "Specialist" }] };
      if (sql.includes("FROM internal_lesson_completions j")) return { rows: [{ id: -1, completion_id: "20", client_id: 4, child_name: "Historical child", specialist_name: "Specialist", completed: true }] };
      if (sql.includes("FROM internal_lesson_occurrences")) return { rows: [{ id: 1, client_id: 4, child_name: "Current child", specialist_name: "Specialist", completed: true }] };
      return { rows: [] };
    }
  });
  await navigator.dayView("2026-10-23");
  assert.ok(!calls.at(-1).payload.text.includes("Historical child"));
  assert.ok(!calls.at(-1).payload.text.includes("Current child"));
  assert.ok(!calls.at(-1).payload.text.includes("Специалист:"));
  const buttons = calls.at(-1).payload.reply_markup.inline_keyboard.flat();
  assert.ok(buttons.some((b) => b.text.includes("Historical child")));
  assert.ok(buttons.some((b) => b.text.includes("Current child")));
  assert.ok(buttons.some((b) => b.callback_data === "ui:history:20:2026-10-23"));
  assert.ok(buttons.some((b) => b.callback_data === "ui:occcomplete:1:4:2026-10-23:0"));
  assert.ok(buttons.every((b) => Buffer.byteLength(b.callback_data) <= 64));
  const historicalQuery = queries.find(({ sql }) => sql.includes("FROM internal_lesson_completions j"));
  assert.deepEqual(historicalQuery.params, [7, "2026-10-23", null, 8, null]);
  assert.ok(historicalQuery.sql.includes("NOT EXISTS") && historicalQuery.sql.includes("latest.completed"));
  const before = queries.length;
  await navigator.dayView(shiftBotDate(botToday(), 1));
  assert.ok(!calls.at(-1).payload.text.includes("Historical child"));
  assert.ok(!calls.at(-1).payload.text.includes("\u2705"));
  assert.ok(!calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((b) => /^ui:(history|occcomplete):/.test(b.callback_data)));
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((b) => b.text.includes("Current child") && b.callback_data === "ui:noop"));
  assert.ok(!queries.slice(before).some(({ sql }) => sql.includes("FROM internal_lesson_completions j")));
});

test("parent linking keeps existing parent logic but suppresses its old extra menu messages", async () => {
  let linked = false;
  const { navigator, session, calls } = setup({
    state: { awaiting_role: "parent", contact_prompt_id: 22, keyboard_cleared: false },
    adapters: {
      getParent: async () => linked ? parent : null,
      linkParent: async () => {
        linked = true;
        const context = telegramInteractionContext.getStore();
        assert.equal(context.chatId, "101");
        await context.screen("Old menu");
      },
      children: async () => [{ id: 4, first_name: "Child", last_name: "One" }],
      day: async () => telegramInteractionContext.getStore().screen("Child schedule")
    }
  });
  await navigator.process(contact());
  assert.equal(session.contacts.parent, parent.phoneNumber);
  assert.equal(session.view.kind, "parent_day");
  assert.ok(!calls.some((call) => call.payload.text === "Old menu"));
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((button) => button.callback_data === `ui:pd:4:${botToday()}` || button.callback_data === `ui:pc:4:${botToday().slice(0, 7)}`));
});

test("each parent child has an independent schedule message, calendar and scoped appointment actions", async () => {
  const days = [], actions = [];
  let children = [{ id: 4, first_name: "Ali" }, { id: 5, first_name: "Madina" }];
  const { navigator, session, calls } = setup({
    state: { active_role: "parent", contacts: { parent: parent.phoneNumber } },
    adapters: {
      getParent: async () => parent, children: async () => children,
      day: async ({ clientId, dateYmd }) => {
        days.push({ clientId, dateYmd, scope: telegramInteractionContext.getStore().parentClientId });
        return telegramInteractionContext.getStore().screen(`Lessons for ${clientId}`, { inline_keyboard: [[{ text: "Confirm", callback_data: `week_all_coming:${dateYmd}` }]] });
      },
      callback: async (callback) => {
        actions.push({ data: callback.data, scope: telegramInteractionContext.getStore().parentClientId });
        return telegramInteractionContext.getStore().screen("Confirmed");
      }
    }
  });
  await navigator.process(callback("ui:parent"));
  assert.equal(Object.keys(session.view.parentScreens).length, 2);
  const firstId = session.view.parentScreens[4].messageId, secondId = session.view.parentScreens[5].messageId;
  assert.notEqual(firstId, secondId);
  assert.deepEqual(days.map((item) => item.scope), [4, 5]);
  assert.ok(calls.every((call) => !call.payload.reply_markup?.inline_keyboard?.flat().some((b) => /^ui:parent:(today|week)$/.test(b.callback_data))));
  await navigator.process(callback("ui:pd:4:2026-10-22"));
  assert.equal(calls.at(-1).payload.message_id, firstId);
  assert.equal(session.view.parentScreens[5].date, botToday());
  await navigator.process(callback("ui:pc:5:2028-02"));
  assert.equal(calls.at(-1).payload.message_id, secondId);
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === "ui:pd:5:2028-02-29"));
  await navigator.process(callback("ui:pa:4:week_all_coming:2026-10-22"));
  assert.deepEqual(actions, [{ data: "week_all_coming:2026-10-22", scope: 4 }]);
  assert.equal(calls.at(-1).payload.message_id, firstId);
  children = children.filter((child) => child.id !== 4);
  await navigator.process(callback("ui:pa:4:week_all_coming:2026-10-22"));
  assert.equal(actions.length, 1);
  await navigator.mainMenu();
  const cleared = calls.filter((call) => call.method === "editMessageReplyMarkup").map((call) => call.payload.message_id);
  assert.ok(cleared.includes(firstId) && cleared.includes(secondId));
  assert.ok(calls.every((call) => call.method !== "deleteMessage"));
});

test("parent schedule and calendar screens omit child patronymics in Uzbek and Russian",async()=>{
  for(const language of ['uz','ru']) {
    const {navigator,session,calls}=setup({state:{language,active_role:'parent',contacts:{parent:parent.phoneNumber}},
      adapters:{getParent:async()=>({...parent,language}),
        children:async()=>[{id:4,first_name:'Amir Temur',last_name:'Abdu Rahmon',middle_name:'ChildPatronymic'}],
        day:async()=>telegramInteractionContext.getStore().screen('Lessons')}});
    await navigator.process(callback('ui:parent'));
    assert.equal(session.view.parentScreens[4].name,'Amir Temur Abdu Rahmon');
    assert.ok(calls.at(-1).payload.text.includes('Amir Temur Abdu Rahmon'));
    assert.ok(!calls.at(-1).payload.text.includes('ChildPatronymic'));
    await navigator.process(callback('ui:pc:4:2026-12'));
    assert.ok(calls.at(-1).payload.text.includes('Amir Temur Abdu Rahmon'));
    assert.ok(!calls.at(-1).payload.text.includes('ChildPatronymic'));
  }
});

test("reminder callbacks and cancellation reasons update the pressed reminder instead of an unrelated menu", async () => {
  const { navigator, calls, session } = setup({
    state: { ui_message_id: 20 }, adapters: {
      getParent: async () => parent,
      callback: async () => telegramInteractionContext.getStore().screen("Confirmed"),
      hasPending: async () => true,
      text: async () => telegramInteractionContext.getStore().screen("Cancelled")
    }
  });
  await navigator.process(callback("resp:coming:50"));
  assert.equal(session.active_role, "parent");
  assert.equal(calls.at(-1).method, "editMessageText");
  assert.equal(calls.at(-1).payload.message_id, 44);
  await navigator.process({ message: { text: "Reason", from, chat } });
  assert.equal(calls.at(-1).payload.text, "Cancelled");
  assert.ok(calls.every((call) => call.method !== "sendMessage"));
});

test("not-coming reminder buttons show the reason prompt on the pressed message", async () => {
  const { navigator, calls } = setup({
    state: { ui_message_id: 99 },
    adapters: {
      getParent: async () => parent,
      callback: async () => {
        assert.equal(telegramInteractionContext.getStore().acknowledgedCallbackId, "callback");
        return telegramInteractionContext.getStore().screen("Reason?", {
          inline_keyboard: [[{ text: "Skip", callback_data: "resp:cancel-skip:50" }]]
        });
      }
    }
  });
  await navigator.process(callback("resp:cancel:50"));
  assert.equal(calls.at(-1).method, "editMessageText");
  assert.equal(calls.at(-1).payload.message_id, 44);
  assert.equal(calls.at(-1).payload.text, "Reason?");
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.flat().some(button => button.callback_data === "resp:cancel-skip:50"));
});

test("navigation is private, serialized per account, deduplicated, and stored persistently", async () => {
  const queryCalls = [];
  let released = false;
  const session = { language: "uz", contacts: {}, view: {}, keyboard_cleared: true, last_update_id: 5 };
  const dbPool = { connect: async () => ({ query: async (sql, params) => {
    queryCalls.push({ sql, params });
    return { rows: sql.includes("INSERT INTO telegram_bot_sessions") ? [session] : [] };
  }, release: () => { released = true; } }) };
  const { api, legacy, calls } = setup();
  await handleTelegramNavigation({ settings, update: { update_id: 5, ...callback("ui:home") }, api, legacy, dbPool });
  assert.ok(queryCalls.some(({ sql }) => sql.includes("pg_advisory_xact_lock")));
  assert.ok(!queryCalls.some(({ sql }) => sql.includes("UPDATE telegram_bot_sessions")));
  assert.equal(calls.filter((call) => call.method === "sendMessage").length, 0);
  assert.equal(released, true);
  queryCalls.length = 0;
  await handleTelegramNavigation({ settings, update: { message: { from, chat: { id: -12, type: "group" }, text: "/start" } }, api, legacy, dbPool });
  assert.equal(queryCalls.length, 0);
});


for (const language of ['ru','uz']) for (const role of ['specialist','caregiver']) {
  test(`school ${role} shows service names for current lessons and history instead of positions (${language})`,async()=>{
    const {navigator,calls,queries}=setup({state:{language,active_role:role,contacts:{[role]:'+998901234567'},view:{kind:'school',clientId:4}},
      query:async sql=>{
        if(sql.includes('FROM users'))return {rows:[{id:8,name:'Specialist'}]};
        if(sql.includes('FROM caregivers'))return {rows:[{id:9,name:'Caregiver'}]};
        if(sql.includes('FROM internal_lesson_completions j'))return {rows:[{id:2,completion_id:'20',client_id:4,child_name:'Historical Child',specialist_name:'Historical Specialist',service_name:'Logopedia',position_name:'Must not appear',completed:true}]};
        if(sql.includes('FROM internal_lesson_occurrences'))return {rows:[{id:1,client_id:4,child_name:'Current Child',specialist_name:'Current Specialist',service_name:'ABA',position_name:'Must not appear',completed:false}]};
        if(sql.includes('FROM caregiver_clients'))return {rows:[{id:4,name:'Child'}]};
        return {rows:[]};
      }});
    const date=botToday();await navigator.process(callback(`ui:day:${date}`));
    const screen=calls.at(-1).payload;
    const rendered=screen.text+' '+screen.reply_markup.inline_keyboard.flat().map(button=>button.text).join(' ');
    assert.ok(rendered.includes('ABA'));assert.ok(rendered.includes('Logopedia'));assert.ok(!rendered.includes('Must not appear'));
    if(role==='specialist'){
      const buttons=screen.reply_markup.inline_keyboard.flat();
      assert.ok(buttons.some(button=>button.text.includes('Current Child') && button.text.includes('ABA') && button.callback_data.startsWith('ui:occcomplete:')));
      assert.ok(buttons.some(button=>button.text.includes('Historical Child') && button.text.includes('Logopedia') && button.callback_data.startsWith('ui:history:')));
    }else{
      assert.ok(screen.text.includes('Current Specialist-ABA'));
      assert.ok(screen.text.includes('Historical Specialist-Logopedia'));
      assert.ok(!screen.reply_markup.inline_keyboard.flat().some(button=>button.callback_data.startsWith('ui:occcomplete:')));
    }
    assert.ok(queries.some(({sql})=>sql.includes('COALESCE(l.service_name')));
    assert.ok(queries.some(({sql})=>sql.includes('j.specialist_name, j.service_name')));
  });
}


test("school mark, repeated mark, unmark and remark keep Telegram buttons aligned with completion state",async()=>{
  const entry={id:'20',completed:false,version:0};let events=0;
  const {navigator,calls}=setup({state:{language:'ru',active_role:'specialist',contacts:{specialist:'+998901234567'},view:{kind:'school'}},
    query:async(sql,params)=>{
      if(sql.includes('FROM users'))return {rows:[{id:8,name:'Specialist'}]};
      if(sql.includes('FOR UPDATE OF l'))return {rows:[{id:1,series_id:1,source_lesson_id:1,client_id:4,specialist_id:8,client_name:'Child',specialist_name:'Specialist',service_id:1,service_name:'ABA'}]};
      if(sql.includes('INSERT INTO internal_lesson_completions'))return {rows:[{...entry}]};
      if(sql.includes('UPDATE internal_lesson_completions SET completed')){entry.completed=params[2];entry.version=params[3];}
      if(sql.includes('INSERT INTO internal_lesson_journal_events'))events++;
      if(sql.includes('FROM internal_lesson_completions j'))return {rows:[]};
      if(sql.includes('FROM internal_lesson_occurrences'))return {rows:[{id:1,client_id:4,child_name:'Child',specialist_name:'Specialist',service_name:'ABA',completed:entry.completed}]};
      return {rows:[]};
    }});
  const date=botToday();
  for(const [value,state,eventCount,next] of [['1',true,1,'0'],['1',true,1,'0'],['0',false,2,'1'],['1',true,3,'0']]){
    await navigator.process(callback(`ui:occcomplete:1:4:${date}:${value}`));
    assert.equal(entry.completed,state);assert.equal(events,eventCount);
    const button=calls.at(-1).payload.reply_markup.inline_keyboard[0][0];
    assert.equal(button.callback_data,`ui:occcomplete:1:4:${date}:${next}`);
    assert.ok(button.text.includes('ABA'));
  }
});
