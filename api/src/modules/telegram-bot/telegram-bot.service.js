import { fitTelegramCancellationMessage } from "./telegram-cancellation-message.js";
import { telegramChildName } from "./telegram-child-name.js";
import pool from "../../config/db.js";
import { executeTransaction } from "../../lib/db-utils.js";
import { normalizePermissionCodes } from "../../lib/permission-codes.js";
import { normalizePositiveInteger } from "../../lib/number.js";
import { normalizePhoneDigits, normalizePhoneNumber } from "../../lib/phone-number.js";
import { toBoundedInteger } from "../../lib/bounded-integer.js";
import { publishAppointmentEvent } from "../appointments/appointment-events.js";
import { prefixAppointmentCancellationNote } from "../appointments/appointment-route-helpers.js";
import { clearAppointmentSchedulesReadCache } from "../appointments/appointment-schedules-read-cache.js";
import { updateAppointmentSchedulesByIds } from "../appointments/appointment-settings.service.js";
import { createOrUpdateCrmLead } from "../crm/crm.service.js";
import { persistNotificationEvent } from "../notifications/notifications.service.js";
import { listPublicSiteContentItems } from "../site-content/site-content.service.js";
import { PERMISSIONS } from "../users/users.constants.js";
import { telegramInteractionContext } from "./telegram-interaction-context.js";
import { handleTelegramNavigation } from "./telegram-navigation.service.js";
import { botDayLabel } from "./telegram-calendar.js";

const DEFAULT_LANGUAGE = "ru";
const SUPPORTED_LANGUAGES = new Set(["uz", "ru"]);
const DEFAULT_CANCEL_LOCK_MINUTES = 60;
const DEFAULT_REMINDER_24H_HOURS = 24;
const DEFAULT_REMINDER_2H_HOURS = 2;
const MAX_REMINDER_HOURS = 168;
const MAX_REASON_LENGTH = 255;
const PENDING_ACTION_TTL_MINUTES = 30;
const REMINDER_SWEEP_INTERVAL_MS = 60 * 1000;
const DEFAULT_MANAGER_NOTIFICATION_PERMISSION_CODES = Object.freeze([
  PERMISSIONS.APPOINTMENTS_NOTIFICATIONS_RECEIVE || "appointments.notifications.receive"
]);
const ACTIVE_APPOINTMENT_STATUSES = new Set(["pending", "confirmed"]);
const CLIENT_PHONE_DIGITS_SQL = `(
  CASE
    WHEN regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g') LIKE '00%'
      THEN SUBSTRING(regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g') FROM 3)
    WHEN LENGTH(regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g')) = 9
      THEN '998' || regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g')
    WHEN LENGTH(regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g')) = 10
      THEN '7' || regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g')
    WHEN LENGTH(regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g')) = 11
      AND regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g') LIKE '8%'
      THEN '7' || SUBSTRING(regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g') FROM 2)
    ELSE regexp_replace(COALESCE(c.phone_number, ''), '\\D', '', 'g')
  END
)`;

const TEXT = Object.freeze({
  uz: Object.freeze({
    shareContact: "Telefon raqamingizni yuboring",
    contactButton: "📱 Kontakt yuborish",
    contactOnly: "Iltimos, kontaktni Telegram tugmasi orqali yuboring.",
    contactMismatch: "Faqat o'zingizning Telegram kontaktingizni yuborishingiz mumkin.",
    linked: "Kontakt saqlandi.",
    noChildren: "Bu telefon raqamga ulangan farzand topilmadi.",
    childrenTitle: "Mening farzandim:",
    noLessons: "Bu davr uchun dars topilmadi.",
    noLessonsThisDay: "Bu kunda darslar yo'q.",
    todaySchedule: "Bugungi dars jadvali",
    weekSchedule: "Bir haftalik jadval",
    weekDaysPrompt: "Hafta kunini tanlang:",
    weekDaySchedule: "{date} uchun dars jadvali",
    weekPrevious: "⬅️ Oldingi",
    weekNext: "Keyingi ➡️",
    weekAllComing: "✅ Hammasiga kelamiz",
    weekCancelDay: "❌ Shu kunni bekor qilish",
    weekCancelOne: "📝 Bitta darsni bekor qilish",
    weekChooseLesson: "Qaysi darsni bekor qilamiz?",
    weekConfirmCancelDay: "{date} dagi barcha darslarni bekor qilasizmi?",
    weekConfirmCancel: "✅ Ha, bekor qilish",
    weekDayComingSaved: "{date} dagi barcha darslar uchun javob saqlandi: kelamiz.",
    weekDayCancelSaved: "{date} dagi {count} ta dars bekor qilindi.",
    weekNoActiveLessons: "Bu kunda faol darslar yo'q.",
    backToWeekMenu: "⬅️ Hafta kunlari",
    backToWeekDay: "⬅️ Kunga qaytish",
    settingsTitle: "Sozlamalar",
    settingsPrompt: "Tilni tanlang yoki kontaktni o'zgartiring.",
    languageSaved: "Til sozlamasi saqlandi.",
    changeContact: "Kontaktni o'zgartirish",
    backToMainMenu: "🔙 Ortga",
    mainMenuTitle: "Bosh menyu",
    coming: "✅ Ha, kelamiz",
    notComing: "❌ Yo'q, bormaymiz",
    comingSaved: "Javob saqlandi: kelamiz.",
    reasonPrompt: "Bekor qilish sababini yozing yoki O'tkazib yuborish tugmasini bosing.",
    skipReason: "⏭ O'tkazib yuborish",
    cancelSaved: "Dars bekor qilindi.",
    cancelLocked: "Darsni bot orqali bekor qilish vaqti yopilgan. Iltimos, administrator bilan telefon orqali bog'laning: +998 95 455 00 33.",
    alreadyCancelled: "Bu dars allaqachon bekor qilingan.",
    notFound: "Dars topilmadi yoki bu raqamga ruxsat yo'q.",
    menuChildren: "👶 Farzandim",
    menuToday: "📅 Bugun",
    menuWeek: "🗓 Hafta",
    menuServices: "🧩 Xizmatlarimiz",
    menuSpecialists: "👩‍⚕️ Mutaxassislarimiz",
    menuSettings: "⚙️ Sozlamalar",
    servicesTitle: "Xizmatlarimiz",
    specialistsTitle: "Mutaxassislarimiz",
    specialistsEmpty: "Hozircha mutaxassislar ro'yxati yo'q.",
    fallbackReason: "Ota-ona Telegram bot orqali bekor qildi",
    botDisabled: "Bot hozircha faol emas."
  }),
  ru: Object.freeze({
    shareContact: "Отправьте ваш номер телефона",
    contactButton: "📱 Отправить контакт",
    contactOnly: "Пожалуйста, отправьте контакт через кнопку Telegram.",
    contactMismatch: "Можно отправить только свой Telegram контакт.",
    linked: "Контакт сохранен.",
    noChildren: "К этому номеру не привязан ребенок.",
    childrenTitle: "Мой ребенок:",
    noLessons: "На этот период уроки не найдены.",
    noLessonsThisDay: "В этот день занятий нет.",
    todaySchedule: "Расписание на сегодня",
    weekSchedule: "Расписание на неделю",
    weekDaysPrompt: "Выберите день недели:",
    weekDaySchedule: "Расписание на {date}",
    weekPrevious: "⬅️ Пред.",
    weekNext: "След. ➡️",
    weekAllComing: "✅ Придем на все",
    weekCancelDay: "❌ Отменить этот день",
    weekCancelOne: "📝 Отменить одно занятие",
    weekChooseLesson: "Какое занятие отменить?",
    weekConfirmCancelDay: "Отменить все занятия на {date}?",
    weekConfirmCancel: "✅ Да, отменить",
    weekDayComingSaved: "Ответ сохранен: придем на все занятия {date}.",
    weekDayCancelSaved: "{count} занятий на {date} отменено.",
    weekNoActiveLessons: "В этот день нет активных занятий.",
    backToWeekMenu: "⬅️ К дням недели",
    backToWeekDay: "⬅️ К дню",
    settingsTitle: "Настройки",
    settingsPrompt: "Выберите язык или измените контакт.",
    languageSaved: "Язык сохранен.",
    changeContact: "Изменить контакт",
    backToMainMenu: "🔙 Назад",
    mainMenuTitle: "Главное меню",
    coming: "✅ Да, придем",
    notComing: "❌ Нет, не придем",
    comingSaved: "Ответ сохранен: придем.",
    reasonPrompt: "Напишите причину отмены или нажмите Пропустить.",
    skipReason: "⏭ Пропустить",
    cancelSaved: "Урок отменен.",
    cancelLocked: "Время отмены через бот закрыто. Пожалуйста, свяжитесь с администратором по телефону: +998 95 455 00 33.",
    alreadyCancelled: "Это занятие уже отменено.",
    notFound: "Урок не найден или нет доступа для этого номера.",
    menuChildren: "👶 Ребенок",
    menuToday: "📅 Сегодня",
    menuWeek: "🗓 Неделя",
    menuServices: "🧩 Наши услуги",
    menuSpecialists: "👩‍⚕️ Специалисты",
    menuSettings: "⚙️ Настройки",
    servicesTitle: "Наши услуги",
    specialistsTitle: "Специалисты",
    specialistsEmpty: "Пока список специалистов пуст.",
    fallbackReason: "Родитель отменил через Telegram бот",
    botDisabled: "Бот пока не активен."
  })
});

const BOT_SERVICE_ITEMS = Object.freeze({
  uz: Object.freeze([
    { title: "Logoped", text: "Nutq nuqsonlarini bartaraf etish va nutqni rivojlantirish mashg'ulotlari." },
    { title: "Sopolchilik (loy) terapiyasi", text: "Loy bilan ishlash orqali mayda motorika va ijodkorlikni rivojlantirish." },
    { title: "Logoritmika", text: "Nutq, musiqa va harakatni birlashtirgan kompleks mashg'ulotlar." },
    { title: "Musiqa terapiyasi", text: "Musiqa orqali emotsional muvozanat va kommunikatsiyani rivojlantirish." },
    { title: "ART terapiya", text: "San'at va ijod orqali emotsional rivojlanishni qo'llab-quvvatlash." },
    { title: "ABA terapiya", text: "Xulq-atvor, muloqot va kundalik ko'nikmalarni bosqichma-bosqich shakllantirish." },
    { title: "Neyropsixologiya", text: "Diqqat, xotira, tafakkur va o'zini boshqarish ko'nikmalarini rivojlantirish." },
    { title: "Ijtimoiy-maishiy moslashuv", text: "Bolani kundalik hayot, muloqot va mustaqillik ko'nikmalariga o'rgatish." },
    { title: "Barokamera", text: "Mutaxassis nazoratida kislorod bilan qo'llab-quvvatlovchi sog'lomlashtirish seanslari." },
    { title: "Massaj", text: "Mushak tonusi, harakat faolligi va umumiy holatni qo'llab-quvvatlash." },
    { title: "Gidroterapiya", text: "Suv muhitida harakat, koordinatsiya va sezgi integratsiyasini rivojlantirish." },
    { title: "Ippoterapiya", text: "Ot bilan terapiya orqali muvozanat, ishonch va harakat ko'nikmalarini rivojlantirish." }
  ]),
  ru: Object.freeze([
    { title: "Логопед", text: "Занятия по коррекции речевых нарушений и развитию речи." },
    { title: "Глинотерапия", text: "Работа с глиной для развития мелкой моторики и творчества." },
    { title: "Логоритмика", text: "Комплекс занятий, объединяющий речь, музыку и движение." },
    { title: "Музыкальная терапия", text: "Развитие эмоционального баланса и коммуникации через музыку." },
    { title: "ART терапия", text: "Поддержка эмоционального развития через искусство и творчество." },
    { title: "ABA терапия", text: "Постепенное формирование поведения, общения и бытовых навыков." },
    { title: "Нейропсихология", text: "Развитие внимания, памяти, мышления и навыков саморегуляции." },
    { title: "СБО", text: "Формирование социально-бытовых навыков, самостоятельности и общения." },
    { title: "Барокамера", text: "Оздоровительные кислородные сеансы под наблюдением специалиста." },
    { title: "Массаж", text: "Поддержка мышечного тонуса, двигательной активности и общего состояния." },
    { title: "Гидротерапия", text: "Развитие движений, координации и сенсорной интеграции в водной среде." },
    { title: "Иппотерапия", text: "Терапия с лошадьми для развития равновесия, уверенности и моторики." }
  ])
});

const WEEKDAY_LABELS = Object.freeze({
  uz: Object.freeze(["Yakshanba", "Dushanba", "Seshanba", "Chorshanba", "Payshanba", "Juma", "Shanba"]),
  ru: Object.freeze(["Воскресенье", "Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота"])
});
const WORK_WEEK_OFFSETS = Object.freeze([0, 1, 2, 3, 4, 5]);
const parentWeekMenuState = new Map();

const DEFAULT_TEMPLATES = Object.freeze({
  uz: Object.freeze({
    lessonCancelled: "Farzandingizni {date} {time} dagi {service} darsi bekor qilindi. Mutaxassis: {specialist}. Sabab: {reason}. Buning uchun uzr so'raymiz.",
    scheduleChanged: "{child} uchun {date} {time} dagi {service} darsi jadvali o'zgartirildi. Mutaxassis: {specialist}.",
    scheduleSeriesChanged: "{child} uchun {service} darslari jadvali o'zgartirildi. Mutaxassis: {specialist}. Yangi vaqt: {time}. Sana: {dateFrom} - {dateTo}.",
    scheduleCreated: "{child} uchun {date} {time} dagi {service} darsi rejalashtirildi. Mutaxassis: {specialist}.",
    scheduleCreatedWeek: "{child} uchun yaqin haftalik darslar rejalashtirildi:\n{lessons}",
    scheduleDeleted: "{child} uchun {date} {time} dagi {service} darsi o'chirildi. Mutaxassis: {specialist}.",
    scheduleSeriesDeleted: "{child} uchun {service} darslari bekor qilindi. Mutaxassis: {specialist}.",
    specialistLessonsDeleted: "{child} uchun rejalashtirilgan darslar bekor qilindi:\n{lessons}",
    specialistLessonsCancelled: "{child} uchun quyidagi darslar bekor qilindi:\n{lessons}\nSabab: {reason}",
    reminder24h: "{date} {time} da {service} darsi bor. Mutaxassis: {specialist}. Kelasizmi?",
    reminder2h: "Bugun {time} da {service} darsingiz bor. Mutaxassis: {specialist}.",
    parentCancelNotification: "Ota-ona {child} uchun {date} {time} dagi {service} darsini bekor qildi. Mutaxassis: {specialist}. Sabab: {reason}."
  }),
  ru: Object.freeze({
    lessonCancelled: "Урок {service} для {child} на {date} {time} отменен. Специалист: {specialist}. Причина: {reason}. Приносим извинения.",
    scheduleChanged: "Расписание урока {service} для {child} на {date} {time} изменено. Специалист: {specialist}.",
    scheduleSeriesChanged: "Расписание занятий {service} для {child} изменено. Специалист: {specialist}. Новое время: {time}. Даты: {dateFrom} - {dateTo}.",
    scheduleCreated: "Урок {service} для {child} запланирован на {date} {time}. Специалист: {specialist}.",
    scheduleCreatedWeek: "Ближайшие занятия на неделю для {child} запланированы:\n{lessons}",
    scheduleDeleted: "Урок {service} для {child} на {date} {time} удален. Специалист: {specialist}.",
    scheduleSeriesDeleted: "Занятия {service} для {child} отменены. Специалист: {specialist}.",
    specialistLessonsDeleted: "Запланированные занятия для {child} отменены:\n{lessons}",
    specialistLessonsCancelled: "Следующие занятия для {child} отменены:\n{lessons}\nПричина: {reason}",
    reminder24h: "{date} в {time} урок {service}. Специалист: {specialist}. Вы придете?",
    reminder2h: "Сегодня в {time} у вас урок {service}. Специалист: {specialist}.",
    parentCancelNotification: "Родитель отменил урок {service} для {child} на {date} {time}. Специалист: {specialist}. Причина: {reason}."
  })
});

function isTelegramSchemaMissing(error) {
  if (error?.code !== "42P01" && error?.code !== "42703") {
    return false;
  }
  const message = String(error?.message || "").toLowerCase();
  return message.includes("telegram_")
    || message.includes("appointment_parent_responses")
    || message.includes("reminder_24h_hours")
    || message.includes("reminder_2h_hours")
    || message.includes("manager_notification_permission_codes");
}

function normalizeLanguage(value, fallback = DEFAULT_LANGUAGE) {
  const normalized = String(value || "").trim().toLowerCase();
  return SUPPORTED_LANGUAGES.has(normalized) ? normalized : fallback;
}

function normalizeTelegramUserLanguage(value, fallback = DEFAULT_LANGUAGE) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized.startsWith("ru")) {
    return "ru";
  }
  if (normalized.startsWith("uz")) {
    return "uz";
  }
  return normalizeLanguage(fallback);
}

function normalizeMessageText(value, fallback = "") {
  return String(value ?? fallback).trim();
}

function normalizeTemplateMap(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    uz: {
      ...DEFAULT_TEMPLATES.uz,
      ...(source.uz && typeof source.uz === "object" && !Array.isArray(source.uz) ? source.uz : {})
    },
    ru: {
      ...DEFAULT_TEMPLATES.ru,
      ...(source.ru && typeof source.ru === "object" && !Array.isArray(source.ru) ? source.ru : {})
    }
  };
}

function maskBotToken(value) {
  const token = String(value || "").trim();
  if (!token) {
    return "";
  }
  if (token.length <= 12) {
    return "********";
  }
  return `${token.slice(0, 6)}...${token.slice(-4)}`;
}

function mapSettingsRow(row, { includeToken = false } = {}) {
  const templates = normalizeTemplateMap(row?.templates);
  const token = String(row?.bot_token || "").trim();
  return {
    id: normalizePositiveInteger(row?.id),
    organizationId: normalizePositiveInteger(row?.organization_id),
    botToken: includeToken ? token : "",
    botTokenMasked: maskBotToken(token),
    hasBotToken: Boolean(token),
    isActive: Boolean(row?.is_active),
    webhookSecret: String(row?.webhook_secret || "").trim(),
    webhookUrl: String(row?.webhook_url || "").trim(),
    defaultLanguage: normalizeLanguage(row?.default_language),
    cancelLockMinutes: toBoundedInteger(row?.cancel_lock_minutes, DEFAULT_CANCEL_LOCK_MINUTES, 0, 10080),
    reminder24hHours: toBoundedInteger(row?.reminder_24h_hours, DEFAULT_REMINDER_24H_HOURS, 0, MAX_REMINDER_HOURS),
    reminder2hHours: toBoundedInteger(row?.reminder_2h_hours, DEFAULT_REMINDER_2H_HOURS, 0, MAX_REMINDER_HOURS),
    reminder24hEnabled: Boolean(row?.reminder_24h_enabled),
    reminder2hEnabled: Boolean(row?.reminder_2h_enabled),
    managerNotificationPermissionCodes: normalizePermissionCodes(row?.manager_notification_permission_codes)
      .length > 0
      ? normalizePermissionCodes(row?.manager_notification_permission_codes)
      : [...DEFAULT_MANAGER_NOTIFICATION_PERMISSION_CODES],
    templates,
    lastError: String(row?.last_error || "").trim(),
    updatedAt: row?.updated_at || null
  };
}

function getText(language, key) {
  const lang = normalizeLanguage(language);
  return TEXT[lang]?.[key] || TEXT[DEFAULT_LANGUAGE][key] || key;
}

function getInactiveCancelText(language, appointment) {
  return String(appointment?.status || "").trim().toLowerCase() === "cancelled"
    ? getText(language, "alreadyCancelled")
    : getText(language, "notFound");
}

function getWeekdayLabel(language, dateYmd) {
  const [year, month, day] = String(dateYmd || "").split("-").map((part) => Number.parseInt(part, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return "";
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  const dayIndex = date.getUTCDay();
  const lang = normalizeLanguage(language);
  return WEEKDAY_LABELS[lang]?.[dayIndex] || WEEKDAY_LABELS[DEFAULT_LANGUAGE][dayIndex] || "";
}

function toDateYmdInTashkent(value = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tashkent",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(value);
  const year = parts.find((part) => part.type === "year")?.value || "";
  const month = parts.find((part) => part.type === "month")?.value || "";
  const day = parts.find((part) => part.type === "day")?.value || "";
  return year && month && day ? `${year}-${month}-${day}` : "";
}

function shiftDateYmd(value, days) {
  const [year, month, day] = String(value || "").split("-").map((part) => Number.parseInt(part, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return "";
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function getWeekStartDateYmd(value = toDateYmdInTashkent()) {
  const [year, month, day] = String(value || "").split("-").map((part) => Number.parseInt(part, 10));
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return "";
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  const dayIndex = date.getUTCDay();
  const offsetToMonday = dayIndex === 0 ? -6 : 1 - dayIndex;
  date.setUTCDate(date.getUTCDate() + offsetToMonday);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function normalizeTimeHm(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(\d{2}):(\d{2})/);
  return match ? `${match[1]}:${match[2]}` : "";
}

function getClientName(item) {
  return telegramChildName(item) || "Client";
}

function getSpecialistName(item) {
  const explicitName = [
    item?.specialistName,
    item?.specialist_name,
    item?.specialistFullName,
    item?.specialist_full_name,
    item?.userName,
    item?.user_name
  ].map((value) => String(value || "").trim()).find((value) => value && !isFallbackSpecialistName(value));
  if (explicitName) {
    return explicitName;
  }
  const specialistId = normalizePositiveInteger(item?.specialistId || item?.specialist_id);
  return specialistId ? `Specialist #${specialistId}` : "Specialist";
}

function isFallbackSpecialistName(value) {
  const normalized = String(value || "").trim().toLowerCase();
  return !normalized || normalized === "specialist" || /^specialist\s*#\d+$/.test(normalized);
}

function renderTemplate(template, values) {
  return String(template || "").replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) => {
    const value = values?.[key];
    return value == null ? "" : String(value);
  }).replace(/\s+/g, " ").trim();
}

function renderTemplateWithLines(template, values) {
  return String(template || "")
    .replace(/\{([a-zA-Z0-9_]+)\}/g, (_match, key) => {
      const value = values?.[key];
      return value == null ? "" : String(value);
    })
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function textContainsPart(message, value) {
  const needle = String(value || "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return String(message || "").replace(/\s+/g, " ").trim().toLowerCase().includes(needle);
}

function appendRequiredAppointmentParts(message, {
  language,
  serviceName = "",
  specialistName = ""
}) {
  const normalizedLanguage = normalizeLanguage(language);
  const serviceText = String(serviceName || "").trim();
  const specialistText = String(specialistName || "").trim();
  const lines = [String(message || "").trim()].filter(Boolean);
  if (serviceText && !textContainsPart(lines.join("\n"), serviceText)) {
    lines.push(`${normalizedLanguage === "ru" ? "Урок" : "Dars"}: ${serviceText}`);
  }
  if (specialistText && !textContainsPart(lines.join("\n"), specialistText)) {
    lines.push(`${normalizedLanguage === "ru" ? "Специалист" : "Mutaxassis"}: ${specialistText}`);
  }
  return lines.join("\n");
}

function formatDateDmy(value) {
  const raw = String(value || "").trim();
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : raw;
}

function formatWeekInterval(startDate) {
  const weekStartDate = getWeekStartDateYmd(startDate);
  const weekEndDate = shiftDateYmd(weekStartDate, 5);
  return `${formatDateDmy(weekStartDate)} - ${formatDateDmy(weekEndDate)}`;
}

function getParentWeekStateKey(parent) {
  const organizationId = normalizePositiveInteger(parent?.organizationId);
  const parentId = normalizePositiveInteger(parent?.id);
  return organizationId && parentId ? `${organizationId}:${parentId}` : "";
}

function setParentWeekMenuState(parent, startDate) {
  const key = getParentWeekStateKey(parent);
  const weekStartDate = getWeekStartDateYmd(startDate);
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(weekStartDate)) {
    return "";
  }
  parentWeekMenuState.set(key, weekStartDate);
  return weekStartDate;
}

function getParentWeekMenuState(parent) {
  const key = getParentWeekStateKey(parent);
  const savedDate = key ? String(parentWeekMenuState.get(key) || "").trim() : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(savedDate) ? savedDate : getWeekStartDateYmd(toDateYmdInTashkent());
}

function clearParentWeekMenuState(parent) {
  const key = getParentWeekStateKey(parent);
  if (key) {
    parentWeekMenuState.delete(key);
  }
}

function buildMainMenuReplyMarkup(language) {
  return {
    keyboard: [
      [{ text: getText(language, "menuChildren") }],
      [{ text: getText(language, "menuToday") }, { text: getText(language, "menuWeek") }],
      [{ text: getText(language, "menuServices") }, { text: getText(language, "menuSpecialists") }],
      [{ text: getText(language, "menuSettings") }]
    ],
    resize_keyboard: true
  };
}

function buildContactReplyMarkup(language) {
  return {
    keyboard: [
      [{ text: getText(language, "contactButton"), request_contact: true }]
    ],
    resize_keyboard: true,
    one_time_keyboard: true
  };
}

function buildAppointmentButtons(language, appointmentId) {
  const id = normalizePositiveInteger(appointmentId);
  if (!id) {
    return undefined;
  }
  return {
    inline_keyboard: [
      [
        { text: getText(language, "coming"), callback_data: `resp:coming:${id}` },
        { text: getText(language, "notComing"), callback_data: `resp:cancel:${id}` }
      ]
    ]
  };
}

function buildWeekDaysReplyMarkup(language, startDate = toDateYmdInTashkent()) {
  const weekStartDate = getWeekStartDateYmd(startDate);
  const previousWeekStart = shiftDateYmd(weekStartDate, -7);
  const nextWeekStart = shiftDateYmd(weekStartDate, 7);
  const buttons = [];
  for (const offset of WORK_WEEK_OFFSETS) {
    const dateYmd = shiftDateYmd(weekStartDate, offset);
    if (!dateYmd) {
      continue;
    }
    const label = getWeekdayLabel(language, dateYmd);
    buttons.push({
      text: label,
      callback_data: `week_day:${dateYmd}`
    });
  }
  const inlineKeyboard = [
    [
      { text: getText(language, "weekPrevious"), callback_data: `week_nav:${previousWeekStart}` },
      { text: getText(language, "weekNext"), callback_data: `week_nav:${nextWeekStart}` }
    ]
  ];
  for (let index = 0; index < buttons.length; index += 2) {
    inlineKeyboard.push(buttons.slice(index, index + 2));
  }
  return {
    inline_keyboard: inlineKeyboard
  };
}

function resolveWeekNavigationAction(text, language) {
  const normalizedText = String(text || "").trim().toLowerCase();
  if (!normalizedText) {
    return "";
  }
  const previousLabels = new Set([
    getText(language, "weekPrevious"),
    getText("uz", "weekPrevious"),
    getText("ru", "weekPrevious")
  ].map((value) => String(value || "").trim().toLowerCase()).filter(Boolean));
  const nextLabels = new Set([
    getText(language, "weekNext"),
    getText("uz", "weekNext"),
    getText("ru", "weekNext")
  ].map((value) => String(value || "").trim().toLowerCase()).filter(Boolean));
  if (previousLabels.has(normalizedText)) {
    return "previous";
  }
  if (nextLabels.has(normalizedText)) {
    return "next";
  }
  return "";
}

function resolveWeekdayMenuDate(text, language, startDate = toDateYmdInTashkent()) {
  const normalizedText = String(text || "").trim().toLowerCase();
  if (!normalizedText) {
    return "";
  }
  const weekStartDate = getWeekStartDateYmd(startDate);
  for (const offset of WORK_WEEK_OFFSETS) {
    const dateYmd = shiftDateYmd(weekStartDate, offset);
    const labels = [
      getWeekdayLabel(language, dateYmd),
      getWeekdayLabel("uz", dateYmd),
      getWeekdayLabel("ru", dateYmd)
    ];
    if (labels.some((label) => String(label || "").trim().toLowerCase() === normalizedText)) {
      return dateYmd;
    }
  }
  return "";
}

function buildCancelReasonButtons(language, appointmentId) {
  return {
    inline_keyboard: [
      [{ text: getText(language, "skipReason"), callback_data: `resp:cancel-skip:${appointmentId}` }]
    ]
  };
}

function buildDayCancelReasonButtons(language, dateYmd) {
  return {
    inline_keyboard: [
      [{ text: getText(language, "skipReason"), callback_data: `week_cancel_day_skip:${dateYmd}` }],
      [{ text: getText(language, "backToWeekDay"), callback_data: `week_day:${dateYmd}` }]
    ]
  };
}

function buildWeekDayActionsReplyMarkup(language, dateYmd, items = [], options = {}) {
  const activeItems = (Array.isArray(items) ? items : []).filter((item) => ACTIVE_APPOINTMENT_STATUSES.has(item.status));
  const inlineKeyboard = [];
  if (activeItems.length > 0) {
    inlineKeyboard.push([{ text: getText(language, "weekAllComing"), callback_data: `week_all_coming:${dateYmd}` }]);
    inlineKeyboard.push([{ text: getText(language, "weekCancelDay"), callback_data: `week_cancel_day:${dateYmd}` }]);
    inlineKeyboard.push([{ text: getText(language, "weekCancelOne"), callback_data: `week_cancel_one:${dateYmd}` }]);
  }
  if (options.includeBack !== false) {
    inlineKeyboard.push([{ text: getText(language, "backToWeekMenu"), callback_data: `week_menu:${getWeekStartDateYmd(dateYmd)}` }]);
  }
  if (inlineKeyboard.length === 0) {
    return undefined;
  }
  return {
    inline_keyboard: inlineKeyboard
  };
}

function buildWeekCancelOneReplyMarkup(language, dateYmd, items = []) {
  const inlineKeyboard = (Array.isArray(items) ? items : [])
    .filter((item) => ACTIVE_APPOINTMENT_STATUSES.has(item.status))
    .map((item) => ([{
      text: `${item.startTime} ${getClientName(item)} - ${item.serviceName}`.trim(),
      callback_data: `week_cancel_single:${item.id}:${dateYmd}`
    }]));
  inlineKeyboard.push([{ text: getText(language, "backToWeekDay"), callback_data: `week_day:${dateYmd}` }]);
  return {
    inline_keyboard: inlineKeyboard
  };
}

function buildWeekSingleCancelReasonButtons(language, appointmentId, dateYmd) {
  return {
    inline_keyboard: [
      [{ text: getText(language, "skipReason"), callback_data: `week_cancel_single_skip:${appointmentId}` }],
      [{ text: getText(language, "backToWeekDay"), callback_data: `week_day:${dateYmd}` }]
    ]
  };
}

function buildWeekBackReplyMarkup(language, dateYmd) {
  return {
    inline_keyboard: [
      [{ text: getText(language, "backToWeekMenu"), callback_data: `week_menu:${getWeekStartDateYmd(dateYmd)}` }]
    ]
  };
}

function buildWeekDayReplyMarkup(language, dateYmd, items = []) {
  if ((Array.isArray(items) ? items : []).length === 0) {
    return buildWeekDaysReplyMarkup(language, getWeekStartDateYmd(dateYmd));
  }
  return {
    inline_keyboard: buildWeekDayActionsReplyMarkup(language, dateYmd, items)?.inline_keyboard || []
  };
}

function buildConfirmDayCancelButtons(language, dateYmd) {
  return {
    inline_keyboard: [
      [{ text: getText(language, "weekConfirmCancel"), callback_data: `week_cancel_day_confirm:${dateYmd}` }],
      [{ text: getText(language, "backToWeekDay"), callback_data: `week_day:${dateYmd}` }]
    ]
  };
}

function buildSettingsMenuReplyMarkup(language) {
  return {
    keyboard: [
      [{ text: "O'zbekcha" }, { text: "Русский" }],
      [{ text: getText(language, "changeContact") }],
      [{ text: getText(language, "backToMainMenu") }]
    ],
    resize_keyboard: true
  };
}

function resolveMenuAction(text) {
  const normalized = String(text || "").trim().toLowerCase();
  if (!normalized) {
    return "";
  }
  if (normalized.startsWith("/start")) {
    return "start";
  }
  if (normalized === "o'zbekcha" || normalized === "ozbekcha" || normalized === "uzbekcha") {
    return "language_uz";
  }
  if (normalized === "русский" || normalized === "ru") {
    return "language_ru";
  }
  if (normalized.includes("ortga") || normalized.includes("назад")) {
    return "main";
  }
  if (normalized.includes("kontakt") || normalized.includes("контакт")) {
    return "change_contact";
  }
  if (normalized.includes("farzand") || normalized.includes("ребен") || normalized.includes("ребён")) {
    return "children";
  }
  if (normalized.includes("bugun") || normalized.includes("bugungi") || normalized.includes("сегодня")) {
    return "today";
  }
  if (normalized.includes("xaft") || normalized.includes("haft") || normalized.includes("недел")) {
    return "week";
  }
  if (normalized.includes("xizmat") || normalized.includes("услуг")) {
    return "services";
  }
  if (normalized.includes("mutaxassis") || normalized.includes("специалист")) {
    return "specialists";
  }
  if (normalized.includes("sozlam") || normalized.includes("настрой")) {
    return "settings";
  }
  return "";
}

function toAppointmentStartDate(appointmentDate, startTime) {
  const date = String(appointmentDate || "").trim();
  const time = normalizeTimeHm(startTime);
  if (!date || !time) {
    return null;
  }
  const parsed = new Date(`${date}T${time}:00+05:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function isCancelLocked(appointmentDate, startTime, cancelLockMinutes) {
  const startDate = toAppointmentStartDate(appointmentDate, startTime);
  if (!startDate) {
    return true;
  }
  const minutesUntilStart = Math.floor((startDate.getTime() - Date.now()) / 60000);
  return minutesUntilStart < cancelLockMinutes;
}

function mapAppointmentRow(row) {
  return {
    id: normalizePositiveInteger(row?.id),
    organizationId: normalizePositiveInteger(row?.organization_id),
    specialistId: normalizePositiveInteger(row?.specialist_id),
    specialistName: String(row?.specialist_name || "").trim(),
    clientId: normalizePositiveInteger(row?.client_id),
    appointmentDate: String(row?.appointment_date || "").trim(),
    startTime: normalizeTimeHm(row?.start_time),
    endTime: normalizeTimeHm(row?.end_time),
    durationMinutes: normalizePositiveInteger(row?.duration_minutes),
    serviceName: String(row?.service_name || "").trim() || "Service",
    status: String(row?.status || "").trim().toLowerCase(),
    note: String(row?.note || "").trim(),
    first_name: String(row?.first_name || "").trim(),
    last_name: String(row?.last_name || "").trim(),
    middle_name: String(row?.middle_name || "").trim(),
    parentResponseStatus: String(row?.parent_response_status || "").trim().toLowerCase()
  };
}

function mapParentAccount(row) {
  return row ? {
    id: normalizePositiveInteger(row.id),
    organizationId: normalizePositiveInteger(row.organization_id),
    telegramUserId: String(row.telegram_user_id || "").trim(),
    chatId: String(row.chat_id || "").trim(),
    phoneNumber: String(row.phone_number || "").trim(),
    phoneDigits: String(row.phone_digits || "").trim(),
    language: normalizeLanguage(row.language),
    isActive: Boolean(row.is_active)
  } : null;
}

async function callTelegramApi(token, method, payload = {}) {
  const normalizedToken = String(token || "").trim();
  if (!normalizedToken) {
    throw new Error("Telegram bot token is missing.");
  }
  if (typeof fetch !== "function") {
    throw new Error("Global fetch is not available in this Node runtime.");
  }

  const response = await fetch(`https://api.telegram.org/bot${normalizedToken}/${method}`, {
    method: "POST",
    signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok !== true) {
    throw new Error(String(data?.description || `Telegram API ${method} failed.`).slice(0, 500));
  }
  return data.result;
}

async function sendTelegramMessage({ token, chatId, text, replyMarkup }) {
  const interaction = telegramInteractionContext.getStore();
  if (interaction?.token === token && interaction.chatId === String(chatId)) {
    return interaction.screen(text, replyMarkup);
  }
  return callTelegramApi(token, "sendMessage", {
    chat_id: chatId,
    text,
    disable_web_page_preview: true,
    reply_markup: replyMarkup || undefined
  });
}

async function editTelegramMessageText({ token, chatId, messageId, text, replyMarkup }) {
  const normalizedMessageId = normalizePositiveInteger(messageId);
  if (!normalizedMessageId) {
    return null;
  }
  try {
    return await callTelegramApi(token, "editMessageText", {
      chat_id: chatId,
      message_id: normalizedMessageId,
      text,
      disable_web_page_preview: true,
      reply_markup: replyMarkup || undefined
    });
  } catch (error) {
    if (String(error?.message || "").toLowerCase().includes("message is not modified")) {
      return null;
    }
    throw error;
  }
}

async function editTelegramMessageOrSend({ token, chatId, messageId, text, replyMarkup }) {
  const interaction = telegramInteractionContext.getStore();
  if (interaction?.token === token && interaction.chatId === String(chatId)) {
    return interaction.screen(text, replyMarkup);
  }
  const normalizedMessageId = normalizePositiveInteger(messageId);
  if (normalizedMessageId) {
    try {
      return await editTelegramMessageText({
        token,
        chatId,
        messageId: normalizedMessageId,
        text,
        replyMarkup
      });
    } catch (_error) {
      return sendTelegramMessage({ token, chatId, text, replyMarkup });
    }
  }
  return sendTelegramMessage({ token, chatId, text, replyMarkup });
}

async function answerCallbackQuery({ token, callbackQueryId, text = "" }) {
  const interaction = telegramInteractionContext.getStore();
  if (interaction?.acknowledgedCallbackId === callbackQueryId && !text) return;
  if (!callbackQueryId) {
    return;
  }
  await callTelegramApi(token, "answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    text: text || undefined
  }).catch(() => {});
}

async function logParentMessage({
  organizationId,
  parentAccountId,
  appointmentScheduleId = null,
  eventType,
  message,
  dedupeKey = ""
}) {
  const normalizedDedupeKey = String(dedupeKey || "").trim() || null;
  if (!organizationId || !parentAccountId || !eventType || !message) {
    return { inserted: false };
  }

  const { rows } = await pool.query(
    `INSERT INTO telegram_parent_messages (
       organization_id,
       parent_account_id,
       appointment_schedule_id,
       event_type,
       message,
       dedupe_key
     ) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (organization_id, parent_account_id, dedupe_key) DO NOTHING
     RETURNING id`,
    [
      organizationId,
      parentAccountId,
      appointmentScheduleId || null,
      eventType,
      message,
      normalizedDedupeKey
    ]
  );
  return { inserted: !normalizedDedupeKey || rows.length > 0 };
}

async function sendAndLogParentMessage({
  settings,
  parent,
  appointmentScheduleId = null,
  eventType,
  message,
  replyMarkup,
  dedupeKey = "",
  beforeSend = null
}) {
  const normalizedDedupeKey = String(dedupeKey || "").trim();
  if (normalizedDedupeKey) {
    const { rows } = await pool.query(
      `SELECT id
         FROM telegram_parent_messages
        WHERE organization_id = $1
          AND parent_account_id = $2
          AND dedupe_key = $3
        LIMIT 1`,
      [parent.organizationId, parent.id, normalizedDedupeKey]
    );
    if (rows.length > 0) {
      return { skipped: true };
    }
    if (beforeSend && !(await beforeSend())) return { skipped: true };
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: message,
      replyMarkup
    });
    const logResult = await logParentMessage({
      organizationId: parent.organizationId,
      parentAccountId: parent.id,
      appointmentScheduleId,
      eventType,
      message,
      dedupeKey: normalizedDedupeKey
    });
    if (!logResult.inserted) {
      return { skipped: true };
    }
    return { skipped: false };
  }

  if (beforeSend && !(await beforeSend())) return { skipped: true };
  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: message,
    replyMarkup
  });
  await logParentMessage({
    organizationId: parent.organizationId,
    parentAccountId: parent.id,
    appointmentScheduleId,
    eventType,
    message
  });
  return { skipped: false };
}

async function getRawSettingsRow(organizationId, db = pool) {
  const { rows } = await db.query(
    `SELECT *
       FROM telegram_bot_settings
      WHERE organization_id = $1
      LIMIT 1`,
    [organizationId]
  );
  return rows[0] || null;
}

async function ensureSettingsRow({ organizationId, actorUserId = null, db = pool }) {
  const { rows } = await db.query(
    `INSERT INTO telegram_bot_settings (organization_id, created_by, updated_by)
     VALUES ($1,$2,$2)
     ON CONFLICT (organization_id) DO UPDATE
       SET updated_at = telegram_bot_settings.updated_at
     RETURNING *`,
    [organizationId, actorUserId || null]
  );
  return rows[0] || null;
}

export async function getTelegramBotSettingsByOrganization(organizationId, options = {}) {
  const normalizedOrganizationId = normalizePositiveInteger(organizationId);
  if (!normalizedOrganizationId) {
    return null;
  }
  try {
    const row = await ensureSettingsRow({
      organizationId: normalizedOrganizationId,
      actorUserId: options.actorUserId || null
    });
    return row ? mapSettingsRow(row, options) : null;
  } catch (error) {
    if (isTelegramSchemaMissing(error)) {
      return null;
    }
    throw error;
  }
}

export async function saveTelegramBotSettings({
  organizationId,
  actorUserId = null,
  botToken,
  clearBotToken = false,
  isActive,
  defaultLanguage,
  cancelLockMinutes,
  reminder24hHours,
  reminder2hHours,
  reminder24hEnabled,
  reminder2hEnabled,
  managerNotificationPermissionCodes,
  templates
}) {
  const normalizedOrganizationId = normalizePositiveInteger(organizationId);
  if (!normalizedOrganizationId) {
    return null;
  }

  const existingRow = await ensureSettingsRow({
    organizationId: normalizedOrganizationId,
    actorUserId
  });
  const existing = mapSettingsRow(existingRow, { includeToken: true });
  const nextToken = clearBotToken
    ? ""
    : (
      botToken === undefined
        ? existing.botToken
        : String(botToken || "").trim()
    );
  const nextTemplates = normalizeTemplateMap(templates === undefined ? existing.templates : templates);
  const nextManagerCodes = normalizePermissionCodes(
    managerNotificationPermissionCodes === undefined
      ? existing.managerNotificationPermissionCodes
      : managerNotificationPermissionCodes
  );

  const { rows } = await pool.query(
    `UPDATE telegram_bot_settings
        SET bot_token = NULLIF($2::text, ''),
            is_active = $3,
            default_language = $4,
            cancel_lock_minutes = $5,
            reminder_24h_hours = $6,
            reminder_2h_hours = $7,
            reminder_24h_enabled = $8,
            reminder_2h_enabled = $9,
            manager_notification_permission_codes = $10::text[],
            templates = $11::jsonb,
            updated_by = $12,
            updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = $1
      RETURNING *`,
    [
      normalizedOrganizationId,
      nextToken,
      isActive === undefined ? existing.isActive : Boolean(isActive),
      defaultLanguage === undefined ? DEFAULT_LANGUAGE : normalizeLanguage(defaultLanguage, DEFAULT_LANGUAGE),
      toBoundedInteger(cancelLockMinutes, existing.cancelLockMinutes, 0, 10080),
      toBoundedInteger(reminder24hHours, existing.reminder24hHours, 0, MAX_REMINDER_HOURS),
      toBoundedInteger(reminder2hHours, existing.reminder2hHours, 0, MAX_REMINDER_HOURS),
      reminder24hEnabled === undefined ? existing.reminder24hEnabled : Boolean(reminder24hEnabled),
      reminder2hEnabled === undefined ? existing.reminder2hEnabled : Boolean(reminder2hEnabled),
      nextManagerCodes.length > 0 ? nextManagerCodes : [...DEFAULT_MANAGER_NOTIFICATION_PERMISSION_CODES],
      JSON.stringify(nextTemplates),
      actorUserId || null
    ]
  );
  return rows[0] ? mapSettingsRow(rows[0]) : null;
}

export async function setTelegramWebhookForOrganization({
  organizationId,
  baseUrl,
  actorUserId = null
}) {
  const settings = await getTelegramBotSettingsByOrganization(organizationId, { includeToken: true, actorUserId });
  if (!settings?.botToken) {
    const error = new Error("Telegram bot token is required.");
    error.statusCode = 400;
    throw error;
  }
  const normalizedBaseUrl = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(normalizedBaseUrl)) {
    const error = new Error("Webhook base URL must use HTTPS.");
    error.statusCode = 400;
    throw error;
  }
  const webhookUrl = `${normalizedBaseUrl}/api/telegram/webhook/${settings.organizationId}/${settings.webhookSecret}`;
  await callTelegramApi(settings.botToken, "setWebhook", {
    url: webhookUrl,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: false
  });
  const { rows } = await pool.query(
    `UPDATE telegram_bot_settings
        SET webhook_url = $2,
            last_error = NULL,
            updated_by = $3,
            updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = $1
      RETURNING *`,
    [settings.organizationId, webhookUrl, actorUserId || null]
  );
  return rows[0] ? mapSettingsRow(rows[0]) : null;
}

export async function deleteTelegramWebhookForOrganization({ organizationId, actorUserId = null }) {
  const settings = await getTelegramBotSettingsByOrganization(organizationId, { includeToken: true, actorUserId });
  if (!settings?.botToken) {
    const error = new Error("Telegram bot token is required.");
    error.statusCode = 400;
    throw error;
  }
  await callTelegramApi(settings.botToken, "deleteWebhook", { drop_pending_updates: false });
  const { rows } = await pool.query(
    `UPDATE telegram_bot_settings
        SET webhook_url = NULL,
            last_error = NULL,
            updated_by = $2,
            updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = $1
      RETURNING *`,
    [settings.organizationId, actorUserId || null]
  );
  return rows[0] ? mapSettingsRow(rows[0]) : null;
}

export async function testTelegramBotToken(organizationId) {
  const settings = await getTelegramBotSettingsByOrganization(organizationId, { includeToken: true });
  if (!settings?.botToken) {
    const error = new Error("Telegram bot token is required.");
    error.statusCode = 400;
    throw error;
  }
  return callTelegramApi(settings.botToken, "getMe", {});
}

export async function sendTelegramBroadcastToParents({
  organizationId,
  actorUserId = null,
  message,
  messages
}) {
  const normalizedOrganizationId = normalizePositiveInteger(organizationId);
  const normalizedMessages = {
    uz: normalizeMessageText(messages?.uz ?? message).slice(0, 4000),
    ru: normalizeMessageText(messages?.ru ?? message).slice(0, 4000)
  };
  if (!normalizedOrganizationId) {
    const error = new Error("Organization is required.");
    error.statusCode = 400;
    throw error;
  }
  if (!normalizedMessages.uz || !normalizedMessages.ru) {
    const error = new Error("Message is required.");
    error.statusCode = 400;
    throw error;
  }

  const settings = await getTelegramBotSettingsByOrganization(normalizedOrganizationId, { includeToken: true });
  if (!settings?.isActive || !settings.botToken) {
    const error = new Error("Telegram bot is not active.");
    error.statusCode = 409;
    throw error;
  }

  const { rows } = await pool.query(
    `SELECT *
       FROM telegram_parent_accounts
      WHERE organization_id = $1
        AND is_active = TRUE
        AND chat_id IS NOT NULL
      ORDER BY id ASC`,
    [normalizedOrganizationId]
  );
  const parents = (rows || []).map(mapParentAccount).filter((parent) => parent.chatId);
  let sentCount = 0;
  let failedCount = 0;

  for (const parent of parents) {
    const parentLanguage = normalizeLanguage(parent.language);
    const localizedMessage = normalizedMessages[parentLanguage] || normalizedMessages.uz || normalizedMessages.ru;
    try {
      await sendTelegramMessage({
        token: settings.botToken,
        chatId: parent.chatId,
        text: localizedMessage
      });
      await logParentMessage({
        organizationId: parent.organizationId,
        parentAccountId: parent.id,
        appointmentScheduleId: null,
        eventType: "manual-broadcast",
        message: localizedMessage
      }).catch(() => {});
      sentCount += 1;
    } catch {
      failedCount += 1;
    }
  }

  return {
    message: "Broadcast sent.",
    recipientCount: parents.length,
    sentCount,
    failedCount,
    actorUserId: normalizePositiveInteger(actorUserId) || null
  };
}

async function findParentAccount({ organizationId, telegramUserId, chatId, db = pool }) {
  const { rows } = await db.query(
    `SELECT *
       FROM telegram_parent_accounts
      WHERE organization_id = $1
        AND (
          telegram_user_id = $2::bigint
          OR chat_id = $3::bigint
        )
      ORDER BY is_active DESC, updated_at DESC
      LIMIT 1`,
    [organizationId, telegramUserId || null, chatId || null]
  );
  return mapParentAccount(rows[0] || null);
}

async function upsertParentAccount({
  organizationId,
  telegramUserId,
  chatId,
  phoneNumber,
  language
}) {
  const normalizedPhoneNumber = normalizePhoneNumber(phoneNumber);
  const phoneDigits = normalizePhoneDigits(phoneNumber);
  const normalizedLanguage = normalizeLanguage(language);
  const { rows } = await pool.query(
    `INSERT INTO telegram_parent_accounts (
       organization_id,
       telegram_user_id,
       chat_id,
       phone_number,
       phone_digits,
       language,
       is_active
     ) VALUES ($1,$2,$3,$4,$5,$6,TRUE)
     ON CONFLICT (organization_id, telegram_user_id)
     DO UPDATE SET
       chat_id = EXCLUDED.chat_id,
       phone_number = EXCLUDED.phone_number,
       phone_digits = EXCLUDED.phone_digits,
       language = EXCLUDED.language,
       is_active = TRUE,
       updated_at = CURRENT_TIMESTAMP
     RETURNING *`,
    [
      organizationId,
      telegramUserId,
      chatId,
      normalizedPhoneNumber,
      phoneDigits,
      normalizedLanguage
    ]
  );
  return findParentAccount({
    organizationId,
    telegramUserId: rows[0]?.telegram_user_id,
    chatId: rows[0]?.chat_id
  });
}

async function listParentClients(parent) {
  if (!parent?.phoneDigits) {
    return [];
  }
  const { rows } = await pool.query(
    `SELECT
       c.id,
       c.first_name,
       c.last_name,
       c.middle_name,
       c.birthday
     FROM clients c
     WHERE c.organization_id = $1
       AND ${CLIENT_PHONE_DIGITS_SQL} = $2
     ORDER BY LOWER(TRIM(c.first_name)) ASC, LOWER(TRIM(c.last_name)) ASC, c.id ASC`,
    [parent.organizationId, parent.phoneDigits]
  );
  return rows || [];
}

async function getParentAppointment({ parent, appointmentId }) {
  const normalizedAppointmentId = normalizePositiveInteger(appointmentId);
  if (!parent?.phoneDigits || !normalizedAppointmentId) {
    return null;
  }
  const { rows } = await pool.query(
    `SELECT
       s.id,
       s.organization_id,
       s.specialist_id,
       s.client_id,
       s.appointment_date::text AS appointment_date,
       COALESCE(TO_CHAR(s.start_time, 'HH24:MI'), '') AS start_time,
       COALESCE(TO_CHAR(s.end_time, 'HH24:MI'), '') AS end_time,
       s.duration_minutes,
       s.service_name,
       s.status,
       s.note,
       c.first_name,
       c.last_name,
       c.middle_name,
       COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(u.username), ''), 'Specialist #' || s.specialist_id::text) AS specialist_name,
       COALESCE(apr.response_status, '') AS parent_response_status
      FROM appointment_schedules s
      JOIN clients c
        ON c.id = s.client_id
       AND c.organization_id = s.organization_id
      LEFT JOIN users u
        ON u.id = s.specialist_id
       AND u.organization_id = s.organization_id
      LEFT JOIN LATERAL (
        SELECT response_status
          FROM appointment_parent_responses apr
         WHERE apr.organization_id = s.organization_id
           AND apr.appointment_schedule_id = s.id
           AND apr.parent_account_id = $3
         ORDER BY apr.responded_at DESC, apr.id DESC
         LIMIT 1
      ) apr ON TRUE
     WHERE s.organization_id = $1
       AND s.id = $2
       AND ${CLIENT_PHONE_DIGITS_SQL} = $4
       AND ($5::integer IS NULL OR s.client_id = $5)
     LIMIT 1`,
    [parent.organizationId, normalizedAppointmentId, parent.id, parent.phoneDigits, telegramInteractionContext.getStore()?.parentClientId || null]
  );
  return rows[0] ? mapAppointmentRow(rows[0]) : null;
}

async function listParentAppointments({ parent, dateFrom, dateTo }) {
  if (!parent?.phoneDigits || !dateFrom || !dateTo) {
    return [];
  }
  const { rows } = await pool.query(
    `SELECT
       s.id,
       s.organization_id,
       s.specialist_id,
       s.client_id,
       s.appointment_date::text AS appointment_date,
       COALESCE(TO_CHAR(s.start_time, 'HH24:MI'), '') AS start_time,
       COALESCE(TO_CHAR(s.end_time, 'HH24:MI'), '') AS end_time,
       s.duration_minutes,
       s.service_name,
       s.status,
       s.note,
       c.first_name,
       c.last_name,
       c.middle_name,
       COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(u.username), ''), 'Specialist #' || s.specialist_id::text) AS specialist_name,
       COALESCE(apr.response_status, '') AS parent_response_status
      FROM appointment_schedules s
      JOIN clients c
        ON c.id = s.client_id
       AND c.organization_id = s.organization_id
      LEFT JOIN users u
        ON u.id = s.specialist_id
       AND u.organization_id = s.organization_id
      LEFT JOIN LATERAL (
        SELECT response_status
          FROM appointment_parent_responses apr
         WHERE apr.organization_id = s.organization_id
           AND apr.appointment_schedule_id = s.id
           AND apr.parent_account_id = $4
         ORDER BY apr.responded_at DESC, apr.id DESC
         LIMIT 1
      ) apr ON TRUE
     WHERE s.organization_id = $1
       AND s.appointment_date BETWEEN $2::date AND $3::date
       AND ${CLIENT_PHONE_DIGITS_SQL} = $5
       AND ($6::integer IS NULL OR s.client_id = $6)
     ORDER BY s.appointment_date ASC, s.start_time ASC, s.id ASC`,
    [parent.organizationId, dateFrom, dateTo, parent.id, parent.phoneDigits, telegramInteractionContext.getStore()?.parentClientId || null]
  );
  return (rows || []).map(mapAppointmentRow);
}

async function upsertParentResponse({ parent, appointment, responseStatus, reason = "", db = pool }) {
  await db.query(
    `INSERT INTO appointment_parent_responses (
       organization_id,
       appointment_schedule_id,
       parent_account_id,
       client_id,
       response_status,
       reason,
       responded_at
     ) VALUES ($1,$2,$3,$4,$5,NULLIF($6::text, ''),CURRENT_TIMESTAMP)
     ON CONFLICT (organization_id, appointment_schedule_id, parent_account_id)
     DO UPDATE SET
       response_status = EXCLUDED.response_status,
       reason = EXCLUDED.reason,
       responded_at = CURRENT_TIMESTAMP`,
    [
      parent.organizationId,
      appointment.id,
      parent.id,
      appointment.clientId,
      responseStatus,
      String(reason || "").trim().slice(0, MAX_REASON_LENGTH)
    ]
  );
}

async function setPendingCancelReason({ parent, appointmentId, payload = {} }) {
  const expiresAt = new Date(Date.now() + PENDING_ACTION_TTL_MINUTES * 60000);
  const normalizedPayload = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload
    : {};
  await pool.query(
    `INSERT INTO telegram_parent_pending_actions (
       organization_id,
       parent_account_id,
       action_type,
       appointment_schedule_id,
       payload,
       expires_at
     ) VALUES ($1,$2,'cancel_reason',$3,$4::jsonb,$5)
     ON CONFLICT (organization_id, parent_account_id, action_type)
     DO UPDATE SET
       appointment_schedule_id = EXCLUDED.appointment_schedule_id,
       payload = EXCLUDED.payload,
       expires_at = EXCLUDED.expires_at,
       created_at = CURRENT_TIMESTAMP`,
    [parent.organizationId, parent.id, appointmentId, JSON.stringify(normalizedPayload), expiresAt]
  );
}

async function setPendingCancelDayReason({ parent, dateYmd, appointmentIds, telegramMessageId = null }) {
  const normalizedAppointmentIds = (Array.isArray(appointmentIds) ? appointmentIds : [])
    .map((value) => normalizePositiveInteger(value))
    .filter(Boolean);
  if (!dateYmd || normalizedAppointmentIds.length === 0) {
    return false;
  }
  const expiresAt = new Date(Date.now() + PENDING_ACTION_TTL_MINUTES * 60000);
  await pool.query(
    `INSERT INTO telegram_parent_pending_actions (
       organization_id,
       parent_account_id,
       action_type,
       appointment_schedule_id,
       payload,
       expires_at
     ) VALUES ($1,$2,'cancel_reason',$3,$4::jsonb,$5)
     ON CONFLICT (organization_id, parent_account_id, action_type)
     DO UPDATE SET
       appointment_schedule_id = EXCLUDED.appointment_schedule_id,
       payload = EXCLUDED.payload,
       expires_at = EXCLUDED.expires_at,
       created_at = CURRENT_TIMESTAMP`,
    [
      parent.organizationId,
      parent.id,
      normalizedAppointmentIds[0],
      JSON.stringify({
        mode: "day",
        date: dateYmd,
        telegramMessageId: normalizePositiveInteger(telegramMessageId) || null,
        appointmentIds: normalizedAppointmentIds
      }),
      expiresAt
    ]
  );
  return true;
}

async function popPendingAction(parent) {
  const { rows } = await pool.query(
    `DELETE FROM telegram_parent_pending_actions
      WHERE organization_id = $1
        AND parent_account_id = $2
        AND expires_at > CURRENT_TIMESTAMP
      RETURNING *`,
    [parent.organizationId, parent.id]
  );
  return rows[0] || null;
}

function parsePendingActionPayload(pending) {
  const payload = pending?.payload;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {};
  }
  return payload;
}

async function deletePendingCancelAction({ parent, appointmentId = null }) {
  const params = [parent.organizationId, parent.id];
  let appointmentSql = "";
  if (appointmentId) {
    params.push(appointmentId);
    appointmentSql = `AND appointment_schedule_id = $${params.length}`;
  }
  await pool.query(
    `DELETE FROM telegram_parent_pending_actions
      WHERE organization_id = $1
        AND parent_account_id = $2
        AND action_type = 'cancel_reason'
        ${appointmentSql}`,
    params
  );
}

function formatAppointmentMessage(language, appointment, options = {}) {
  const statusText = appointment.parentResponseStatus === "coming"
    ? " ✅"
    : (appointment.status === "cancelled" ? " ❌" : "");
  const includeDateTime = options.includeDateTime !== false;
  return [
    includeDateTime ? `${appointment.appointmentDate} ${appointment.startTime}${statusText}` : statusText.trim(),
    `${getClientName(appointment)} - ${appointment.serviceName}`,
    getSpecialistName(appointment)
  ].filter(Boolean).join("\n");
}

function getActiveAppointments(items) {
  return (Array.isArray(items) ? items : []).filter((item) => ACTIVE_APPOINTMENT_STATUSES.has(item.status));
}

function formatWeekDayScheduleMessage({ language, title, items }) {
  const lines = [title, ""];
  if (!Array.isArray(items) || items.length === 0) {
    return lines.concat(getText(language, "noLessonsThisDay")).join("\n");
  }
  items.forEach((item, index) => {
    const statusText = item.parentResponseStatus === "coming"
      ? " ✅"
      : (item.status === "cancelled" ? " ❌" : "");
    lines.push(`${index + 1}. ${item.startTime} - ${getClientName(item)} - ${item.serviceName}${statusText}`);
    lines.push(`   ${getSpecialistName(item)}`);
  });
  return lines.join("\n");
}

async function sendChildrenList({ settings, parent }) {
  const clients = await listParentClients(parent);
  if (clients.length === 0) {
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "noChildren"),
      replyMarkup: buildMainMenuReplyMarkup(parent.language)
    });
    return;
  }
  const lines = [
    getText(parent.language, "childrenTitle"),
    ...clients.map((client, index) => `${index + 1}. ${getClientName(client)}`)
  ];
  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: lines.join("\n"),
    replyMarkup: buildMainMenuReplyMarkup(parent.language)
  });
}

function getLocalizedSiteContentValue(item, field, language) {
  const lang = normalizeLanguage(language);
  const suffix = lang === "ru" ? "Ru" : "Uz";
  return String(item?.[`${field}${suffix}`] || item?.[field] || "").trim();
}

async function sendServicesList({ settings, parent }) {
  const language = normalizeLanguage(parent.language);
  const items = BOT_SERVICE_ITEMS[language] || BOT_SERVICE_ITEMS[DEFAULT_LANGUAGE];
  const lines = [
    getText(language, "servicesTitle"),
    "",
    ...items.map((item, index) => `${index + 1}. ${item.title}\n${item.text}`)
  ];
  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: lines.join("\n"),
    replyMarkup: buildMainMenuReplyMarkup(language)
  });
}

async function sendSpecialistsList({ settings, parent }) {
  const language = normalizeLanguage(parent.language);
  const items = (await listPublicSiteContentItems())
    .filter((item) => item?.sectionKey === "team" && item?.isActive !== false);

  if (items.length === 0) {
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: `${getText(language, "specialistsTitle")}\n${getText(language, "specialistsEmpty")}`,
      replyMarkup: buildMainMenuReplyMarkup(language)
    });
    return;
  }

  const lines = [
    getText(language, "specialistsTitle"),
    "",
    ...items.map((item, index) => {
      const name = getLocalizedSiteContentValue(item, "name", language);
      const role = getLocalizedSiteContentValue(item, "role", language);
      const description = getLocalizedSiteContentValue(item, "description", language);
      return [
        `${index + 1}. ${name || role || getText(language, "specialistsTitle")}`,
        role && role !== name ? role : "",
        description
      ].filter(Boolean).join("\n");
    })
  ];

  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: lines.join("\n"),
    replyMarkup: buildMainMenuReplyMarkup(language)
  });
}

async function sendScheduleList({
  settings,
  parent,
  dateFrom,
  dateTo,
  title,
  replyMarkup,
  emptyText,
  includeDateTime = true
}) {
  const items = await listParentAppointments({ parent, dateFrom, dateTo });
  const nextReplyMarkup = replyMarkup || buildMainMenuReplyMarkup(parent.language);
  if (items.length === 0) {
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: `${title}\n${emptyText || getText(parent.language, "noLessons")}`,
      replyMarkup: nextReplyMarkup
    });
    return;
  }

  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: title,
    replyMarkup: nextReplyMarkup
  });

  for (const item of items) {
    const replyMarkup = ACTIVE_APPOINTMENT_STATUSES.has(item.status)
      ? buildAppointmentButtons(parent.language, item.id)
      : undefined;
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: formatAppointmentMessage(parent.language, item, { includeDateTime }),
      replyMarkup
    });
  }
}

async function sendWeekDaySchedule({ settings, parent, dateYmd, messageId = null }) {
  const selectedDate = String(dateYmd || "").trim();
  const title = botDayLabel(selectedDate, parent.language);
  const items = await listParentAppointments({
    parent,
    dateFrom: selectedDate,
    dateTo: selectedDate
  });
  await editTelegramMessageOrSend({
    token: settings.botToken,
    chatId: parent.chatId,
    messageId,
    text: formatWeekDayScheduleMessage({
      language: parent.language,
      title,
      items
    }),
    replyMarkup: buildWeekDayReplyMarkup(parent.language, selectedDate, items)
  });
}

async function sendWeekDaysMenu({ settings, parent, startDate = toDateYmdInTashkent(), messageId = null }) {
  const weekStartDate = setParentWeekMenuState(parent, startDate) || getWeekStartDateYmd(startDate);
  await editTelegramMessageOrSend({
    token: settings.botToken,
    chatId: parent.chatId,
    messageId,
    text: [
      getText(parent.language, "weekSchedule"),
      formatWeekInterval(weekStartDate),
      getText(parent.language, "weekDaysPrompt")
    ].join("\n"),
    replyMarkup: buildWeekDaysReplyMarkup(parent.language, weekStartDate)
  });
}

async function sendSettingsMenu({ settings, parent, messagePrefix = "" }) {
  const lines = [
    String(messagePrefix || "").trim(),
    getText(parent.language, "settingsTitle"),
    getText(parent.language, "settingsPrompt")
  ].filter(Boolean);
  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: lines.join("\n"),
    replyMarkup: buildSettingsMenuReplyMarkup(parent.language)
  });
}

async function markParentComing({ settings, parent, appointmentId }) {
  const appointment = await getParentAppointment({ parent, appointmentId });
  if (!appointment || !ACTIVE_APPOINTMENT_STATUSES.has(appointment.status)) {
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "notFound")
    });
    return;
  }
  await upsertParentResponse({
    parent,
    appointment,
    responseStatus: "coming"
  });
  clearAppointmentSchedulesReadCache();
  publishAppointmentEvent({
    organizationId: appointment.organizationId,
    type: "appointment-parent-response",
    message: "Parent confirmed appointment.",
    targetUserIds: [appointment.specialistId].filter(Boolean),
    targetRoles: ["manager"],
    data: {
      appointmentId: appointment.id,
      clientId: appointment.clientId,
      clientName: getClientName(appointment),
      specialistId: appointment.specialistId,
      specialistName: getSpecialistName(appointment),
      appointmentDate: appointment.appointmentDate,
      startTime: appointment.startTime,
      parentResponseStatus: "coming"
    }
  });
  await deletePendingCancelAction({ parent, appointmentId: appointment.id });
  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: getText(parent.language, "comingSaved")
  });
}

function getUniqueAppointmentSpecialistIds(items) {
  return Array.from(new Set(
    (Array.isArray(items) ? items : [])
      .map((item) => normalizePositiveInteger(item?.specialistId || item?.specialist_id))
      .filter(Boolean)
  ));
}

function publishParentBulkResponseEvent({ appointments, responseStatus, message }) {
  const items = Array.isArray(appointments) ? appointments : [];
  const firstAppointment = items[0] || null;
  if (!firstAppointment) {
    return;
  }
  publishAppointmentEvent({
    organizationId: firstAppointment.organizationId,
    type: "appointment-parent-response",
    message,
    targetUserIds: getUniqueAppointmentSpecialistIds(items),
    targetRoles: ["manager"],
    data: {
      appointmentIds: items.map((item) => item.id).filter(Boolean),
      appointmentId: firstAppointment.id,
      clientId: firstAppointment.clientId,
      clientName: getClientName(firstAppointment),
      specialistId: firstAppointment.specialistId,
      specialistName: getSpecialistName(firstAppointment),
      appointmentDate: firstAppointment.appointmentDate,
      startTime: firstAppointment.startTime,
      parentResponseStatus: responseStatus,
      changedCount: items.length
    }
  });
}

async function markParentDayComing({ settings, parent, dateYmd, messageId = null }) {
  const selectedDate = String(dateYmd || "").trim();
  const items = getActiveAppointments(await listParentAppointments({
    parent,
    dateFrom: selectedDate,
    dateTo: selectedDate
  }));
  if (items.length === 0) {
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId,
      text: getText(parent.language, "weekNoActiveLessons"),
      replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
    });
    return;
  }

  await executeTransaction(async (db) => {
    for (const appointment of items) {
      await upsertParentResponse({
        parent,
        appointment,
        responseStatus: "coming",
        db
      });
    }
    await db.query(
      `DELETE FROM telegram_parent_pending_actions
        WHERE organization_id = $1
          AND parent_account_id = $2
          AND action_type = 'cancel_reason'`,
      [parent.organizationId, parent.id]
    );
  });

  clearAppointmentSchedulesReadCache();
  publishParentBulkResponseEvent({
    appointments: items,
    responseStatus: "coming",
    message: "Parent confirmed day appointments."
  });
  await editTelegramMessageOrSend({
    token: settings.botToken,
    chatId: parent.chatId,
    messageId,
    text: renderTemplate(getText(parent.language, "weekDayComingSaved"), {
      date: formatDateDmy(selectedDate),
      count: items.length
    }),
    replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
  });
}

async function notifyStaffAboutParentCancel({ settings, appointment, reason }) {
  const messageTemplate = settings.templates?.uz?.parentCancelNotification
    || DEFAULT_TEMPLATES.uz.parentCancelNotification;
  const specialistName = getSpecialistName(appointment);
  const message = renderTemplate(messageTemplate, {
    child: getClientName(appointment),
    date: appointment.appointmentDate,
    time: appointment.startTime,
    service: appointment.serviceName,
    specialist: specialistName,
    reason
  });
  await persistNotificationEvent({
    organizationId: appointment.organizationId,
    sourceUserId: 0,
    eventType: "appointment-parent-cancelled",
    message,
    targetUserIds: [appointment.specialistId].filter(Boolean),
    targetRoles: ["manager"],
    payload: {
      appointmentId: appointment.id,
      clientId: appointment.clientId,
      clientName: getClientName(appointment),
      specialistId: appointment.specialistId,
      specialistName,
      appointmentDate: appointment.appointmentDate,
      startTime: appointment.startTime,
      endTime: appointment.endTime,
      serviceName: appointment.serviceName,
      reason
    },
    aggregateType: "appointment",
    aggregateId: String(appointment.id)
  }).catch(() => {});
}

async function notifyStaffAboutParentDayCancel({ appointments, reason }) {
  const items = Array.isArray(appointments) ? appointments : [];
  const groups = new Map();
  for (const item of items) {
    const specialistId = normalizePositiveInteger(item?.specialistId);
    const key = specialistId || `unknown:${item?.id || ""}`;
    const group = groups.get(key) || [];
    group.push(item);
    groups.set(key, group);
  }

  for (const groupItems of groups.values()) {
    const firstAppointment = groupItems[0] || null;
    if (!firstAppointment) {
      continue;
    }
    const firstSpecialistName = getSpecialistName(firstAppointment);
    const message = `Parent cancelled ${groupItems.length} appointments on ${firstAppointment.appointmentDate}.`;
    await persistNotificationEvent({
      organizationId: firstAppointment.organizationId,
      sourceUserId: 0,
      eventType: "appointment-parent-cancelled",
      message,
      targetUserIds: [firstAppointment.specialistId].filter(Boolean),
      targetRoles: ["manager"],
      payload: {
        appointmentId: firstAppointment.id,
        appointmentIds: groupItems.map((item) => item.id).filter(Boolean),
        clientId: firstAppointment.clientId,
        clientName: getClientName(firstAppointment),
        specialistId: firstAppointment.specialistId,
        specialistName: firstSpecialistName,
        appointmentDate: firstAppointment.appointmentDate,
        appointmentDateText: formatDateDmy(firstAppointment.appointmentDate),
        startTime: firstAppointment.startTime,
        endTime: firstAppointment.endTime,
        serviceName: firstAppointment.serviceName,
        reason,
        cancelledCount: groupItems.length,
        items: groupItems.map((item) => ({
          appointmentId: item.id,
          clientId: item.clientId,
          clientName: getClientName(item),
          specialistId: item.specialistId,
          specialistName: getSpecialistName(item),
          appointmentDate: item.appointmentDate,
          startTime: item.startTime,
          endTime: item.endTime,
          serviceName: item.serviceName
        }))
      },
      aggregateType: "appointment",
      aggregateId: `parent-day-cancel:${firstAppointment.appointmentDate}:${firstAppointment.specialistId || 0}`
    }).catch(() => {});
  }
}

async function cancelParentAppointment({ settings, parent, appointmentId, reason = "", messageId = null }) {
  const appointment = await getParentAppointment({ parent, appointmentId });
  if (!appointment || !ACTIVE_APPOINTMENT_STATUSES.has(appointment.status)) {
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId,
      text: getInactiveCancelText(parent.language, appointment)
    });
    return;
  }

  if (isCancelLocked(appointment.appointmentDate, appointment.startTime, settings.cancelLockMinutes)) {
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId,
      text: getText(parent.language, "cancelLocked"),
      replyMarkup: messageId ? buildWeekBackReplyMarkup(parent.language, appointment.appointmentDate) : undefined
    });
    return;
  }

  const normalizedReason = String(reason || "").trim().slice(0, MAX_REASON_LENGTH)
    || getText(parent.language, "fallbackReason");
  const scheduleNote = prefixAppointmentCancellationNote(normalizedReason, "Parent");

  await executeTransaction(async (db) => {
    await updateAppointmentSchedulesByIds({
      organizationId: appointment.organizationId,
      actorUserId: null,
      ids: [appointment.id],
      specialistId: appointment.specialistId,
      clientId: appointment.clientId,
      appointmentDate: appointment.appointmentDate,
      startTime: appointment.startTime,
      endTime: appointment.endTime,
      durationMinutes: appointment.durationMinutes,
      serviceName: appointment.serviceName,
      status: "cancelled",
      note: scheduleNote,
      db
    });
    await upsertParentResponse({
      parent,
      appointment,
      responseStatus: "not_coming",
      reason: normalizedReason,
      db
    });
    await db.query(
      `DELETE FROM telegram_parent_pending_actions
        WHERE organization_id = $1
          AND parent_account_id = $2
          AND action_type = 'cancel_reason'`,
      [parent.organizationId, parent.id]
    );
  });

  clearAppointmentSchedulesReadCache();
  publishAppointmentEvent({
    organizationId: appointment.organizationId,
    type: "appointment-parent-response",
    message: "Parent cancelled appointment.",
    targetUserIds: [appointment.specialistId].filter(Boolean),
    targetRoles: ["manager"],
    data: {
      appointmentId: appointment.id,
      clientId: appointment.clientId,
      clientName: getClientName(appointment),
      specialistId: appointment.specialistId,
      specialistName: getSpecialistName(appointment),
      appointmentDate: appointment.appointmentDate,
      startTime: appointment.startTime,
      parentResponseStatus: "not_coming"
    }
  });
  await notifyStaffAboutParentCancel({ settings, appointment, reason: normalizedReason });
  await editTelegramMessageOrSend({
    token: settings.botToken,
    chatId: parent.chatId,
    messageId,
    text: getText(parent.language, "cancelSaved"),
    replyMarkup: messageId ? buildWeekBackReplyMarkup(parent.language, appointment.appointmentDate) : undefined
  });
}

async function getPendingDayCancelAppointments({ parent, pending }) {
  const payload = parsePendingActionPayload(pending);
  const selectedDate = String(payload.date || "").trim();
  const appointmentIds = (Array.isArray(payload.appointmentIds) ? payload.appointmentIds : [])
    .map((value) => normalizePositiveInteger(value))
    .filter(Boolean);
  if (payload.mode !== "day" || !selectedDate || appointmentIds.length === 0) {
    return {
      selectedDate,
      payload,
      items: []
    };
  }

  const fetchedItems = [];
  for (const appointmentId of appointmentIds) {
    const appointment = await getParentAppointment({ parent, appointmentId });
    if (
      appointment
      && appointment.appointmentDate === selectedDate
      && ACTIVE_APPOINTMENT_STATUSES.has(appointment.status)
    ) {
      fetchedItems.push(appointment);
    }
  }
  return {
    selectedDate,
    payload,
    items: fetchedItems
  };
}

async function cancelPendingDayAppointments({ settings, parent, pending, reason = "", messageId = null }) {
  const { selectedDate, items, payload } = await getPendingDayCancelAppointments({ parent, pending });
  const telegramMessageId = normalizePositiveInteger(messageId || payload?.telegramMessageId);
  if (items.length === 0) {
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId: telegramMessageId,
      text: getText(parent.language, "weekNoActiveLessons"),
      replyMarkup: selectedDate ? buildWeekBackReplyMarkup(parent.language, selectedDate) : undefined
    });
    return;
  }

  const lockedItem = items.find((item) => isCancelLocked(item.appointmentDate, item.startTime, settings.cancelLockMinutes));
  if (lockedItem) {
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId: telegramMessageId,
      text: getText(parent.language, "cancelLocked"),
      replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
    });
    return;
  }

  const normalizedReason = String(reason || "").trim().slice(0, MAX_REASON_LENGTH)
    || getText(parent.language, "fallbackReason");
  const scheduleNote = prefixAppointmentCancellationNote(normalizedReason, "Parent");

  await executeTransaction(async (db) => {
    for (const appointment of items) {
      await updateAppointmentSchedulesByIds({
        organizationId: appointment.organizationId,
        actorUserId: null,
        ids: [appointment.id],
        specialistId: appointment.specialistId,
        clientId: appointment.clientId,
        appointmentDate: appointment.appointmentDate,
        startTime: appointment.startTime,
        endTime: appointment.endTime,
        durationMinutes: appointment.durationMinutes,
        serviceName: appointment.serviceName,
        status: "cancelled",
        note: scheduleNote,
        db
      });
      await upsertParentResponse({
        parent,
        appointment,
        responseStatus: "not_coming",
        reason: normalizedReason,
        db
      });
    }
    await db.query(
      `DELETE FROM telegram_parent_pending_actions
        WHERE organization_id = $1
          AND parent_account_id = $2
          AND action_type = 'cancel_reason'`,
      [parent.organizationId, parent.id]
    );
  });

  clearAppointmentSchedulesReadCache();
  publishParentBulkResponseEvent({
    appointments: items,
    responseStatus: "not_coming",
    message: "Parent cancelled day appointments."
  });
  await notifyStaffAboutParentDayCancel({ appointments: items, reason: normalizedReason });
  await editTelegramMessageOrSend({
    token: settings.botToken,
    chatId: parent.chatId,
    messageId: telegramMessageId,
    text: renderTemplate(getText(parent.language, "weekDayCancelSaved"), {
      date: formatDateDmy(selectedDate),
      count: items.length
    }),
    replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
  });
}

async function handleContactMessage({ settings, message }) {
  const contact = message?.contact;
  const from = message?.from || {};
  const chat = message?.chat || {};
  const language = normalizeTelegramUserLanguage(from.language_code, settings.defaultLanguage);
  if (!contact?.phone_number) {
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: chat.id,
      text: getText(language, "contactOnly"),
      replyMarkup: buildContactReplyMarkup(language)
    });
    return;
  }
  if (contact.user_id && String(contact.user_id) !== String(from.id)) {
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: chat.id,
      text: getText(language, "contactMismatch"),
      replyMarkup: buildContactReplyMarkup(language)
    });
    return;
  }

  const parent = await upsertParentAccount({
    organizationId: settings.organizationId,
    telegramUserId: from.id,
    chatId: chat.id,
    phoneNumber: contact.phone_number,
    language
  });
  await createOrUpdateCrmLead({
    organizationId: settings.organizationId,
    fullName: [contact.first_name, contact.last_name].filter(Boolean).join(" ") || "Telegram contact",
    phoneNumber: contact.phone_number,
    source: "telegram",
    telegramUserId: from.id,
    telegramChatId: chat.id,
    payload: {
      source: "telegram",
      telegramUserId: from.id,
      chatId: chat.id,
      username: from.username || "",
      firstName: contact.first_name || from.first_name || "",
      lastName: contact.last_name || from.last_name || "",
      linkedAt: new Date().toISOString()
    }
  }).catch(() => {});
  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: getText(parent.language, "linked"),
    replyMarkup: buildMainMenuReplyMarkup(parent.language)
  });
  await sendChildrenList({ settings, parent });
}

async function requireParentOrAskContact({ settings, from, chat }) {
  const language = normalizeLanguage(settings.defaultLanguage);
  const parent = await findParentAccount({
    organizationId: settings.organizationId,
    telegramUserId: from?.id,
    chatId: chat?.id
  });
  if (parent?.isActive && parent.phoneDigits) {
    return parent;
  }
  await sendTelegramMessage({
    token: settings.botToken,
    chatId: chat.id,
    text: getText(language, "shareContact"),
    replyMarkup: buildContactReplyMarkup(language)
  });
  return null;
}

async function handleTextMessage({ settings, message }) {
  const from = message?.from || {};
  const chat = message?.chat || {};
  const text = String(message?.text || "").trim();
  const parent = await requireParentOrAskContact({ settings, from, chat });
  if (!parent) {
    return;
  }

  const weekNavigationAction = resolveWeekNavigationAction(text, parent.language);
  if (weekNavigationAction) {
    const currentWeekStart = getParentWeekMenuState(parent);
    await sendWeekDaysMenu({
      settings,
      parent,
      startDate: shiftDateYmd(currentWeekStart, weekNavigationAction === "previous" ? -7 : 7)
    });
    return;
  }

  const selectedWeekdayDate = resolveWeekdayMenuDate(text, parent.language, getParentWeekMenuState(parent));
  if (selectedWeekdayDate) {
    await sendWeekDaySchedule({
      settings,
      parent,
      dateYmd: selectedWeekdayDate
    });
    return;
  }

  const action = resolveMenuAction(text);
  if (!action) {
    const pending = await popPendingAction(parent);
    if (pending?.action_type === "cancel_reason") {
      const pendingPayload = parsePendingActionPayload(pending);
      if (pendingPayload.mode === "day") {
        await cancelPendingDayAppointments({
          settings,
          parent,
          pending,
          reason: text
        });
        return;
      }
      await cancelParentAppointment({
        settings,
        parent,
        appointmentId: pending.appointment_schedule_id,
        reason: text,
        messageId: normalizePositiveInteger(pendingPayload.telegramMessageId)
      });
      return;
    }
  }

  if (action === "start") {
    clearParentWeekMenuState(parent);
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "linked"),
      replyMarkup: buildMainMenuReplyMarkup(parent.language)
    });
    return;
  }
  if (action === "language_uz" || action === "language_ru") {
    const nextParent = await updateParentLanguage({
      parent,
      language: action === "language_ru" ? "ru" : "uz"
    });
    await sendSettingsMenu({
      settings,
      parent: nextParent,
      messagePrefix: getText(nextParent.language, "languageSaved")
    });
    return;
  }
  if (action === "main") {
    clearParentWeekMenuState(parent);
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "mainMenuTitle"),
      replyMarkup: buildMainMenuReplyMarkup(parent.language)
    });
    return;
  }
  if (action === "change_contact") {
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "shareContact"),
      replyMarkup: buildContactReplyMarkup(parent.language)
    });
    return;
  }
  if (action === "children") {
    await sendChildrenList({ settings, parent });
    return;
  }
  if (action === "today") {
    const today = toDateYmdInTashkent();
    await sendScheduleList({
      settings,
      parent,
      dateFrom: today,
      dateTo: today,
      title: getText(parent.language, "todaySchedule")
    });
    return;
  }
  if (action === "week") {
    const today = toDateYmdInTashkent();
    await sendWeekDaysMenu({
      settings,
      parent,
      startDate: today
    });
    return;
  }
  if (action === "services") {
    await sendServicesList({ settings, parent });
    return;
  }
  if (action === "specialists") {
    await sendSpecialistsList({ settings, parent });
    return;
  }
  if (action === "settings") {
    await sendSettingsMenu({ settings, parent });
    return;
  }

  await sendTelegramMessage({
    token: settings.botToken,
    chatId: parent.chatId,
    text: getText(parent.language, "shareContact"),
    replyMarkup: buildMainMenuReplyMarkup(parent.language)
  });
}

async function updateParentLanguage({ parent, language }) {
  const normalizedLanguage = normalizeLanguage(language, parent.language);
  await pool.query(
    `UPDATE telegram_parent_accounts
        SET language = $3,
            updated_at = CURRENT_TIMESTAMP
      WHERE organization_id = $1
        AND id = $2`,
    [parent.organizationId, parent.id, normalizedLanguage]
  );
  return { ...parent, language: normalizedLanguage };
}

async function handleCallbackQuery({ settings, callbackQuery }) {
  const from = callbackQuery?.from || {};
  const message = callbackQuery?.message || {};
  const chat = message?.chat || {};
  const callbackMessageId = normalizePositiveInteger(message?.message_id);
  const data = String(callbackQuery?.data || "").trim();
  if (data.startsWith("resp:coming:")) {
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
  }
  const parent = await requireParentOrAskContact({ settings, from, chat });
  if (!parent) {
    return;
  }

  if (data.startsWith("lang:")) {
    const nextParent = await updateParentLanguage({ parent, language: data.slice(5) });
    await answerCallbackQuery({
      token: settings.botToken,
      callbackQueryId: callbackQuery.id,
      text: getText(nextParent.language, "languageSaved")
    });
    await sendSettingsMenu({
      settings,
      parent: nextParent,
      messagePrefix: getText(nextParent.language, "languageSaved")
    });
    return;
  }

  if (data === "settings:contact") {
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "shareContact"),
      replyMarkup: buildContactReplyMarkup(parent.language)
    });
    return;
  }

  if (data === "settings:back") {
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "mainMenuTitle"),
      replyMarkup: buildMainMenuReplyMarkup(parent.language)
    });
    return;
  }

  if (data === "week_back") {
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId: callbackMessageId,
      text: getText(parent.language, "mainMenuTitle"),
      replyMarkup: buildMainMenuReplyMarkup(parent.language)
    });
    return;
  }

  if (data.startsWith("week_nav:")) {
    const selectedWeekStart = String(data.slice("week_nav:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await sendWeekDaysMenu({
      settings,
      parent,
      messageId: callbackMessageId,
      startDate: /^\d{4}-\d{2}-\d{2}$/.test(selectedWeekStart)
        ? selectedWeekStart
        : toDateYmdInTashkent()
    });
    return;
  }

  if (data.startsWith("week_menu:")) {
    const selectedWeekStart = String(data.slice("week_menu:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await sendWeekDaysMenu({
      settings,
      parent,
      messageId: callbackMessageId,
      startDate: /^\d{4}-\d{2}-\d{2}$/.test(selectedWeekStart)
        ? selectedWeekStart
        : toDateYmdInTashkent()
    });
    return;
  }

  if (data.startsWith("week_all_coming:")) {
    const selectedDate = String(data.slice("week_all_coming:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      await sendWeekDaysMenu({ settings, parent, messageId: callbackMessageId });
      return;
    }
    await markParentDayComing({ settings, parent, dateYmd: selectedDate, messageId: callbackMessageId });
    return;
  }

  if (data.startsWith("week_cancel_one:")) {
    const selectedDate = String(data.slice("week_cancel_one:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      await sendWeekDaysMenu({ settings, parent, messageId: callbackMessageId });
      return;
    }
    const items = await listParentAppointments({
      parent,
      dateFrom: selectedDate,
      dateTo: selectedDate
    });
    const activeItems = getActiveAppointments(items);
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId: callbackMessageId,
      text: activeItems.length > 0
        ? getText(parent.language, "weekChooseLesson")
        : getText(parent.language, "weekNoActiveLessons"),
      replyMarkup: activeItems.length > 0
        ? buildWeekCancelOneReplyMarkup(parent.language, selectedDate, activeItems)
        : buildWeekBackReplyMarkup(parent.language, selectedDate)
    });
    return;
  }

  if (data.startsWith("week_cancel_single:")) {
    const [, rawAppointmentId, selectedDate = ""] = data.split(":");
    const appointmentId = normalizePositiveInteger(rawAppointmentId);
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    const appointment = appointmentId ? await getParentAppointment({ parent, appointmentId }) : null;
    if (!appointment || !ACTIVE_APPOINTMENT_STATUSES.has(appointment.status)) {
      await editTelegramMessageOrSend({
        token: settings.botToken,
        chatId: parent.chatId,
        messageId: callbackMessageId,
        text: getInactiveCancelText(parent.language, appointment),
        replyMarkup: selectedDate ? buildWeekBackReplyMarkup(parent.language, selectedDate) : undefined
      });
      return;
    }
    if (isCancelLocked(appointment.appointmentDate, appointment.startTime, settings.cancelLockMinutes)) {
      await editTelegramMessageOrSend({
        token: settings.botToken,
        chatId: parent.chatId,
        messageId: callbackMessageId,
        text: getText(parent.language, "cancelLocked"),
        replyMarkup: buildWeekBackReplyMarkup(parent.language, appointment.appointmentDate)
      });
      return;
    }
    await setPendingCancelReason({
      parent,
      appointmentId,
      payload: {
        mode: "single",
        date: selectedDate || appointment.appointmentDate,
        telegramMessageId: callbackMessageId || null
      }
    });
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId: callbackMessageId,
      text: getText(parent.language, "reasonPrompt"),
      replyMarkup: buildWeekSingleCancelReasonButtons(parent.language, appointmentId, selectedDate || appointment.appointmentDate)
    });
    return;
  }

  if (data.startsWith("week_cancel_single_skip:")) {
    const appointmentId = normalizePositiveInteger(data.slice("week_cancel_single_skip:".length));
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    if (!appointmentId) {
      return;
    }
    await cancelParentAppointment({
      settings,
      parent,
      appointmentId,
      reason: "",
      messageId: callbackMessageId
    });
    return;
  }

  if (data.startsWith("week_cancel_day_confirm:")) {
    const selectedDate = String(data.slice("week_cancel_day_confirm:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      await sendWeekDaysMenu({ settings, parent, messageId: callbackMessageId });
      return;
    }
    const items = getActiveAppointments(await listParentAppointments({
      parent,
      dateFrom: selectedDate,
      dateTo: selectedDate
    }));
    if (items.length === 0) {
      await editTelegramMessageOrSend({
        token: settings.botToken,
        chatId: parent.chatId,
        messageId: callbackMessageId,
        text: getText(parent.language, "weekNoActiveLessons"),
        replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
      });
      return;
    }
    const lockedItem = items.find((item) => isCancelLocked(item.appointmentDate, item.startTime, settings.cancelLockMinutes));
    if (lockedItem) {
      await editTelegramMessageOrSend({
        token: settings.botToken,
        chatId: parent.chatId,
        messageId: callbackMessageId,
        text: getText(parent.language, "cancelLocked"),
        replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
      });
      return;
    }
    await setPendingCancelDayReason({
      parent,
      dateYmd: selectedDate,
      appointmentIds: items.map((item) => item.id),
      telegramMessageId: callbackMessageId
    });
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId: callbackMessageId,
      text: getText(parent.language, "reasonPrompt"),
      replyMarkup: buildDayCancelReasonButtons(parent.language, selectedDate)
    });
    return;
  }

  if (data.startsWith("week_cancel_day_skip:")) {
    const selectedDate = String(data.slice("week_cancel_day_skip:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    const pending = await popPendingAction(parent);
    const pendingPayload = parsePendingActionPayload(pending);
    if (pendingPayload.mode !== "day" || pendingPayload.date !== selectedDate) {
      await editTelegramMessageOrSend({
        token: settings.botToken,
        chatId: parent.chatId,
        messageId: callbackMessageId,
        text: getText(parent.language, "weekNoActiveLessons"),
        replyMarkup: /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)
          ? buildWeekBackReplyMarkup(parent.language, selectedDate)
          : undefined
      });
      return;
    }
    await cancelPendingDayAppointments({ settings, parent, pending, reason: "", messageId: callbackMessageId });
    return;
  }

  if (data.startsWith("week_cancel_day:")) {
    const selectedDate = String(data.slice("week_cancel_day:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      await sendWeekDaysMenu({ settings, parent, messageId: callbackMessageId });
      return;
    }
    const items = getActiveAppointments(await listParentAppointments({
      parent,
      dateFrom: selectedDate,
      dateTo: selectedDate
    }));
    if (items.length === 0) {
      await editTelegramMessageOrSend({
        token: settings.botToken,
        chatId: parent.chatId,
        messageId: callbackMessageId,
        text: getText(parent.language, "weekNoActiveLessons"),
        replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
      });
      return;
    }
    const lockedItem = items.find((item) => isCancelLocked(item.appointmentDate, item.startTime, settings.cancelLockMinutes));
    if (lockedItem) {
      await editTelegramMessageOrSend({
        token: settings.botToken,
        chatId: parent.chatId,
        messageId: callbackMessageId,
        text: getText(parent.language, "cancelLocked"),
        replyMarkup: buildWeekBackReplyMarkup(parent.language, selectedDate)
      });
      return;
    }
    await editTelegramMessageOrSend({
      token: settings.botToken,
      chatId: parent.chatId,
      messageId: callbackMessageId,
      text: renderTemplate(getText(parent.language, "weekConfirmCancelDay"), {
        date: formatDateDmy(selectedDate),
        count: items.length
      }),
      replyMarkup: buildConfirmDayCancelButtons(parent.language, selectedDate)
    });
    return;
  }

  if (data.startsWith("week_day:")) {
    const selectedDate = String(data.slice("week_day:".length) || "").trim();
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate)) {
      await sendWeekDaysMenu({ settings, parent, messageId: callbackMessageId });
      return;
    }
    await sendWeekDaySchedule({
      settings,
      parent,
      dateYmd: selectedDate,
      messageId: callbackMessageId
    });
    return;
  }

  const [, action, rawId] = data.split(":");
  const appointmentId = normalizePositiveInteger(rawId);
  if (!appointmentId) {
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    return;
  }

  if (action === "coming") {
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await markParentComing({ settings, parent, appointmentId });
    return;
  }

  if (action === "cancel") {
    const appointment = await getParentAppointment({ parent, appointmentId });
    if (!appointment || !ACTIVE_APPOINTMENT_STATUSES.has(appointment.status)) {
      await answerCallbackQuery({
        token: settings.botToken,
        callbackQueryId: callbackQuery.id,
        text: getInactiveCancelText(parent.language, appointment)
      });
      return;
    }
    if (isCancelLocked(appointment.appointmentDate, appointment.startTime, settings.cancelLockMinutes)) {
      await answerCallbackQuery({
        token: settings.botToken,
        callbackQueryId: callbackQuery.id,
        text: getText(parent.language, "cancelLocked")
      });
      await sendTelegramMessage({
        token: settings.botToken,
        chatId: parent.chatId,
        text: getText(parent.language, "cancelLocked")
      });
      return;
    }
    await setPendingCancelReason({ parent, appointmentId });
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await sendTelegramMessage({
      token: settings.botToken,
      chatId: parent.chatId,
      text: getText(parent.language, "reasonPrompt"),
      replyMarkup: buildCancelReasonButtons(parent.language, appointmentId)
    });
    return;
  }

  if (action === "cancel-skip") {
    await answerCallbackQuery({ token: settings.botToken, callbackQueryId: callbackQuery.id });
    await cancelParentAppointment({ settings, parent, appointmentId, reason: "" });
  }
}

export async function handleTelegramUpdate({ organizationId, webhookSecret, update }) {
  const normalizedOrganizationId = normalizePositiveInteger(organizationId);
  if (!normalizedOrganizationId || !update || typeof update !== "object") {
    return { ok: true };
  }
  const settings = await getTelegramBotSettingsByOrganization(normalizedOrganizationId, { includeToken: true });
  if (
    !settings?.isActive
    || !settings.botToken
    || String(settings.webhookSecret || "") !== String(webhookSecret || "")
  ) {
    return { ok: true };
  }

  const message = update.message || update.callback_query?.message;
  const from = update.message?.from || update.callback_query?.from;
  return handleTelegramNavigation({
    settings,
    update,
    api: callTelegramApi,
    legacy: {
      getParent: () => findParentAccount({ organizationId: settings.organizationId, telegramUserId: from?.id, chatId: message?.chat?.id }),
      linkParent: (contactMessage) => handleContactMessage({ settings, message: contactMessage }),
      parentLanguage: (parent, language) => updateParentLanguage({ parent, language }),
      children: (parent) => listParentClients(parent),
      day: ({ parent, dateYmd }) => sendWeekDaySchedule({ settings, parent, dateYmd }),
      appointment: (parent, appointmentId) => getParentAppointment({ parent, appointmentId }),
      callback: (callbackQuery) => handleCallbackQuery({ settings, callbackQuery }),
      text: (textMessage) => handleTextMessage({ settings, message: textMessage }),
      clearPending: (parent) => deletePendingCancelAction({ parent }),
      hasPending: async (parent) => {
        const { rows } = await pool.query(
          `SELECT id FROM telegram_parent_pending_actions
           WHERE organization_id = $1 AND parent_account_id = $2 AND expires_at > CURRENT_TIMESTAMP LIMIT 1`,
          [parent.organizationId, parent.id]
        );
        return rows.length > 0;
      }
    }
  });
}

async function listParentsForClient({ organizationId, clientId }) {
  const { rows } = await pool.query(
    `SELECT
       pa.id,
       pa.organization_id,
       pa.telegram_user_id,
       pa.chat_id,
       pa.phone_number,
       pa.phone_digits,
       pa.language,
       c.first_name,
       c.last_name,
       c.middle_name
      FROM clients c
      JOIN telegram_parent_accounts pa
        ON pa.organization_id = c.organization_id
       AND pa.is_active = TRUE
       AND pa.phone_digits = ${CLIENT_PHONE_DIGITS_SQL}
     WHERE c.organization_id = $1
       AND c.id = $2`,
    [organizationId, clientId]
  );
  return (rows || []).map((row) => ({
    id: normalizePositiveInteger(row.id),
    organizationId: normalizePositiveInteger(row.organization_id),
    chatId: String(row.chat_id || "").trim(),
    language: normalizeLanguage(row.language),
    first_name: row.first_name,
    last_name: row.last_name,
    middle_name: row.middle_name
  })).filter((item) => item.id && item.chatId);
}

async function hasParentNotComingResponse({ organizationId, parentId, appointmentId }) {
  const normalizedOrganizationId = normalizePositiveInteger(organizationId);
  const normalizedParentId = normalizePositiveInteger(parentId);
  const normalizedAppointmentId = normalizePositiveInteger(appointmentId);
  if (!normalizedOrganizationId || !normalizedParentId || !normalizedAppointmentId) {
    return false;
  }
  try {
    const { rows } = await pool.query(
      `SELECT 1
         FROM appointment_parent_responses
        WHERE organization_id = $1
          AND parent_account_id = $2
          AND appointment_schedule_id = $3
          AND response_status = 'not_coming'
        LIMIT 1`,
      [normalizedOrganizationId, normalizedParentId, normalizedAppointmentId]
    );
    return Boolean(rows?.[0]);
  } catch (error) {
    if (isTelegramSchemaMissing(error)) {
      return false;
    }
    throw error;
  }
}

function normalizeNotificationItem(item) {
  const repeatType = String(item?.repeatType || item?.repeat_type || "").trim().toLowerCase();
  const repeatGroupKey = String(item?.repeatGroupKey || item?.repeat_group_key || "").trim();
  return {
    id: normalizePositiveInteger(item?.id || item?.appointmentId),
    organizationId: normalizePositiveInteger(item?.organizationId || item?.organization_id),
    specialistId: normalizePositiveInteger(item?.specialistId || item?.specialist_id),
    specialistName: String(
      item?.specialistName
      || item?.specialist_name
      || item?.specialistFullName
      || item?.specialist_full_name
      || item?.userName
      || item?.user_name
      || ""
    ).trim(),
    clientId: normalizePositiveInteger(item?.clientId || item?.client_id),
    appointmentDate: String(item?.appointmentDate || item?.appointment_date || "").trim(),
    startTime: normalizeTimeHm(item?.startTime || item?.start_time),
    endTime: normalizeTimeHm(item?.endTime || item?.end_time),
    serviceName: String(item?.serviceName || item?.service_name || "Service").trim(),
    status: String(item?.status || "").trim().toLowerCase(),
    note: String(item?.note || "").trim(),
    first_name: String(item?.firstName || item?.first_name || "").trim(),
    last_name: String(item?.lastName || item?.last_name || "").trim(),
    middle_name: String(item?.middleName || item?.middle_name || "").trim(),
    repeatType,
    repeatGroupKey,
    repeatUntilDate: String(item?.repeatUntilDate || item?.repeat_until_date || "").trim(),
    repeatAnchorDate: String(item?.repeatAnchorDate || item?.repeat_anchor_date || "").trim(),
    isRepeatRoot: Boolean(item?.isRepeatRoot ?? item?.is_repeat_root),
    isRecurring: Boolean(item?.isRecurring ?? item?.is_recurring) || (repeatType === "weekly" && Boolean(repeatGroupKey))
  };
}

async function hydrateNotificationSpecialistNames({ organizationId, items }) {
  const sourceItems = Array.isArray(items) ? items : [];
  const missingSpecialistIds = Array.from(new Set(
    sourceItems
      .filter((item) => isFallbackSpecialistName(item?.specialistName))
      .map((item) => normalizePositiveInteger(item?.specialistId))
      .filter(Boolean)
  ));
  if (missingSpecialistIds.length === 0) {
    return sourceItems;
  }

  const { rows } = await pool.query(
    `SELECT
       id,
       COALESCE(NULLIF(TRIM(full_name), ''), NULLIF(TRIM(username), ''), CONCAT('Specialist #', id::text)) AS specialist_name
      FROM users
     WHERE organization_id = $1
       AND id = ANY($2::int[])`,
    [organizationId, missingSpecialistIds]
  );
  const specialistNameById = new Map(
    (rows || [])
      .map((row) => [
        normalizePositiveInteger(row?.id),
        String(row?.specialist_name || "").trim()
      ])
      .filter(([id, name]) => Boolean(id) && Boolean(name))
  );

  return sourceItems.map((item) => {
    if (!isFallbackSpecialistName(item?.specialistName)) {
      return item;
    }
    const specialistId = normalizePositiveInteger(item?.specialistId);
    const specialistName = specialistNameById.get(specialistId) || getSpecialistName(item);
    return {
      ...item,
      specialistName
    };
  });
}

function getTemplateKeyForEvent(eventType, item) {
  const type = String(eventType || "").trim().toLowerCase();
  if (type.includes("deleted")) {
    return "scheduleDeleted";
  }
  if (String(item?.status || "").trim().toLowerCase() === "cancelled") {
    return "lessonCancelled";
  }
  if (type.includes("created")) {
    return "scheduleCreated";
  }
  return "scheduleChanged";
}

function buildParentNotificationMessage({ settings, parent, item, eventType, actorName }) {
  const language = normalizeLanguage(parent.language, settings.defaultLanguage);
  const templates = settings.templates?.[language] || DEFAULT_TEMPLATES[language];
  const templateKey = getTemplateKeyForEvent(eventType, item);
  const reason = String(item.note || "").trim()
    || (language === "ru" ? "не указано" : "ko'rsatilmagan");
  const specialistName = getSpecialistName(item);
  const message = renderTemplate(templates[templateKey] || DEFAULT_TEMPLATES[language][templateKey], {
    child: getClientName({ ...item, ...parent }),
    date: item.appointmentDate,
    time: item.startTime,
    service: item.serviceName,
    specialist: specialistName,
    actor: String(actorName || specialistName || "CRM").trim(),
    reason
  });
  return appendRequiredAppointmentParts(message, {
    language,
    serviceName: item.serviceName,
    specialistName
  });
}

function isDeletedEvent(eventType) {
  return String(eventType || "").trim().toLowerCase().includes("deleted");
}

function isCreatedEvent(eventType) {
  return String(eventType || "").trim().toLowerCase().includes("created");
}

function isRecurringCreateNotification({ eventType, items }) {
  return isCreatedEvent(eventType)
    && items.length > 1
    && items.some((item) => item.isRecurring || item.repeatGroupKey || item.repeatType === "weekly");
}

function isSeriesDeleteNotification({ eventType, notificationContext, items }) {
  if (!isDeletedEvent(eventType)) {
    return false;
  }
  const scope = String(notificationContext?.scope || "").trim().toLowerCase();
  if (scope !== "future" && scope !== "all") {
    return false;
  }
  const deletedCount = normalizePositiveInteger(
    notificationContext?.deletedCount || notificationContext?.deleted_count
  );
  return deletedCount > 1 || items.length > 1;
}

function isRecurringUpdateNotification({ eventType, notificationContext, items }) {
  const type = String(eventType || "").trim().toLowerCase();
  if (isCreatedEvent(type) || isDeletedEvent(type) || !type.includes("updated")) {
    return false;
  }
  if (String(notificationContext?.statusChangedTo || "").trim().toLowerCase() === "cancelled") {
    return false;
  }
  return items.length > 1
    && items.some((item) => item.isRecurring || item.repeatGroupKey || item.repeatType === "weekly");
}

function isSpecialistLessonsDeleteNotification({ eventType, notificationContext, items }) {
  if (!isDeletedEvent(eventType) || items.length === 0) {
    return false;
  }
  const type = String(eventType || "").trim().toLowerCase();
  const scope = String(notificationContext?.scope || "").trim().toLowerCase();
  return type === "specialist-lessons-deleted"
    || type === "client-lessons-deleted"
    || scope === "specialist_removed"
    || scope === "client_deactivated";
}

function isBulkSpecialistCancellationNotification({ eventType, notificationContext, items }) {
  const type = String(eventType || "").trim().toLowerCase();
  if (isCreatedEvent(type) || isDeletedEvent(type) || !type.includes("updated")) {
    return false;
  }
  const statusChangedTo = String(notificationContext?.statusChangedTo || "").trim().toLowerCase();
  const cancellationScope = String(notificationContext?.cancellationScope || "").trim().toLowerCase();
  if (statusChangedTo === "cancelled" && cancellationScope === "client_range"
    && notificationContext?.bulkClientCancellation === true && items.length > 0) return true;
  return statusChangedTo === "cancelled"
    && cancellationScope === "specialist_range"
    && notificationContext?.bulkSpecialistCancellation === true
    && items.length > 0;
}

function compareNotificationItemsByDateTime(left, right) {
  return [
    String(left?.appointmentDate || "").trim(),
    String(left?.startTime || "").trim(),
    String(left?.id || "").trim()
  ].join(" ").localeCompare([
    String(right?.appointmentDate || "").trim(),
    String(right?.startTime || "").trim(),
    String(right?.id || "").trim()
  ].join(" "));
}

function buildSeriesDeleteGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const key = [
      item.clientId,
      String(item.serviceName || "").trim().toLowerCase(),
      getSpecialistName(item).toLowerCase()
    ].join(":");
    const group = groups.get(key) || {
      clientId: item.clientId,
      serviceName: item.serviceName,
      specialistName: getSpecialistName(item),
      items: []
    };
    group.items.push(item);
    groups.set(key, group);
  }
  return Array.from(groups.values()).map((group) => ({
    ...group,
    items: group.items.sort(compareNotificationItemsByDateTime)
  }));
}

function buildSeriesUpdateGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const key = [
      item.clientId,
      String(item.serviceName || "").trim().toLowerCase(),
      getSpecialistName(item).toLowerCase()
    ].join(":");
    const group = groups.get(key) || {
      clientId: item.clientId,
      serviceName: item.serviceName,
      specialistName: getSpecialistName(item),
      items: []
    };
    group.items.push(item);
    groups.set(key, group);
  }
  return Array.from(groups.values()).map((group) => ({
    ...group,
    items: group.items.sort(compareNotificationItemsByDateTime)
  }));
}

function buildClientDeleteGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const group = groups.get(item.clientId) || {
      clientId: item.clientId,
      items: []
    };
    group.items.push(item);
    groups.set(item.clientId, group);
  }
  return Array.from(groups.values()).map((group) => ({
    ...group,
    items: group.items.sort(compareNotificationItemsByDateTime)
  }));
}

function buildRecurringCreateGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const group = groups.get(item.clientId) || {
      clientId: item.clientId,
      items: []
    };
    group.items.push(item);
    groups.set(item.clientId, group);
  }
  return Array.from(groups.values()).map((group) => {
    const sortedItems = group.items.sort(compareNotificationItemsByDateTime);
    const firstDate = sortedItems[0]?.appointmentDate || "";
    const lastWeekDate = firstDate ? shiftDateYmd(firstDate, 6) : "";
    const weekItems = firstDate && lastWeekDate
      ? sortedItems.filter((item) => item.appointmentDate >= firstDate && item.appointmentDate <= lastWeekDate)
      : sortedItems;
    return {
      ...group,
      items: weekItems
    };
  });
}

function buildRecurringCreatedNotificationMessage({ settings, parent, group }) {
  const language = normalizeLanguage(parent.language, settings.defaultLanguage);
  const templates = settings.templates?.[language] || DEFAULT_TEMPLATES[language];
  const items = Array.isArray(group?.items) ? group.items : [];
  const firstItem = items[0] || {};
  const lessons = items.map((item, index) => [
    `${index + 1}. ${formatDateDmy(item.appointmentDate)} ${item.startTime}`,
    item.serviceName,
    getSpecialistName(item)
  ].filter(Boolean).join(" - ")).join("\n");
  const message = renderTemplateWithLines(
    templates.scheduleCreatedWeek || DEFAULT_TEMPLATES[language].scheduleCreatedWeek,
    {
      child: getClientName({ ...firstItem, ...parent }),
      lessons
    }
  );
  return appendRequiredAppointmentParts(message, {
    language,
    serviceName: firstItem.serviceName,
    specialistName: getSpecialistName(firstItem)
  });
}

function buildSeriesChangedNotificationMessage({ settings, parent, group, actorName }) {
  const language = normalizeLanguage(parent.language, settings.defaultLanguage);
  const templates = settings.templates?.[language] || DEFAULT_TEMPLATES[language];
  const items = Array.isArray(group?.items) ? group.items : [];
  const firstItem = items[0] || {};
  const lastItem = items[items.length - 1] || firstItem;
  const specialistName = getSpecialistName(firstItem);
  const serviceName = firstItem.serviceName || group?.serviceName || "Service";
  const message = renderTemplate(templates.scheduleSeriesChanged || DEFAULT_TEMPLATES[language].scheduleSeriesChanged, {
    child: getClientName({ ...firstItem, ...parent }),
    date: firstItem.appointmentDate,
    time: firstItem.startTime,
    dateFrom: firstItem.appointmentDate,
    dateTo: lastItem.appointmentDate,
    count: items.length,
    service: serviceName,
    specialist: specialistName,
    actor: String(actorName || specialistName || "CRM").trim()
  });
  return appendRequiredAppointmentParts(message, {
    language,
    serviceName,
    specialistName
  });
}

function buildSeriesDeletedNotificationMessage({ settings, parent, group, actorName }) {
  const language = normalizeLanguage(parent.language, settings.defaultLanguage);
  const templates = settings.templates?.[language] || DEFAULT_TEMPLATES[language];
  const items = Array.isArray(group?.items) ? group.items : [];
  const firstItem = items[0] || {};
  const lastItem = items[items.length - 1] || firstItem;
  const reason = String(items.find((item) => String(item?.note || "").trim())?.note || "").trim()
    || (language === "ru" ? "не указано" : "ko'rsatilmagan");
  const specialistName = getSpecialistName(firstItem);
  const serviceName = firstItem.serviceName || group?.serviceName || "Service";
  const message = renderTemplate(templates.scheduleSeriesDeleted || DEFAULT_TEMPLATES[language].scheduleSeriesDeleted, {
    child: getClientName({ ...firstItem, ...parent }),
    date: firstItem.appointmentDate,
    time: firstItem.startTime,
    dateFrom: firstItem.appointmentDate,
    dateTo: lastItem.appointmentDate,
    count: items.length,
    service: serviceName,
    specialist: specialistName,
    actor: String(actorName || specialistName || "CRM").trim(),
    reason
  });
  return appendRequiredAppointmentParts(message, {
    language,
    serviceName,
    specialistName
  });
}

function buildSpecialistLessonsDeletedNotificationMessage({ settings, parent, group, actorName }) {
  const language = normalizeLanguage(parent.language, settings.defaultLanguage);
  const templates = settings.templates?.[language] || DEFAULT_TEMPLATES[language];
  const items = Array.isArray(group?.items) ? group.items : [];
  const firstItem = items[0] || {};
  const lastItem = items[items.length - 1] || firstItem;
  const lessons = items.map((item, index) => [
    `${index + 1}. ${formatDateDmy(item.appointmentDate)} ${item.startTime}`,
    item.serviceName,
    getSpecialistName(item)
  ].filter(Boolean).join(" - ")).join("\n");
  const serviceName = firstItem.serviceName || "Service";
  const specialistName = getSpecialistName(firstItem);
  const message = renderTemplateWithLines(
    templates.specialistLessonsDeleted || DEFAULT_TEMPLATES[language].specialistLessonsDeleted,
    {
      child: getClientName({ ...firstItem, ...parent }),
      date: firstItem.appointmentDate,
      time: firstItem.startTime,
      dateFrom: firstItem.appointmentDate,
      dateTo: lastItem.appointmentDate,
      count: items.length,
      service: serviceName,
      specialist: specialistName,
      actor: String(actorName || specialistName || "CRM").trim(),
      lessons
    }
  );
  return appendRequiredAppointmentParts(message, {
    language,
    serviceName,
    specialistName
  });
}

function buildSpecialistLessonsCancelledNotificationMessage({ settings, parent, group, actorName }) {
  const language = normalizeLanguage(parent.language, settings.defaultLanguage);
  const templates = settings.templates?.[language] || DEFAULT_TEMPLATES[language];
  const items = Array.isArray(group?.items) ? group.items : [];
  const firstItem = items[0] || {};
  const lastItem = items[items.length - 1] || firstItem;
  const reason = String(items.find((item) => String(item?.note || "").trim())?.note || "").trim()
    || (language === "ru" ? "не указано" : "ko'rsatilmagan");
  const lessons = items.map((item, index) => [
    `${index + 1}. ${formatDateDmy(item.appointmentDate)} ${item.startTime}`,
    item.serviceName,
    getSpecialistName(item)
  ].filter(Boolean).join(" - ")).join("\n");
  const serviceName = firstItem.serviceName || "Service";
  const specialistName = getSpecialistName(firstItem);
  const message = renderTemplateWithLines(
    templates.specialistLessonsCancelled || DEFAULT_TEMPLATES[language].specialistLessonsCancelled,
    {
      child: getClientName({ ...firstItem, ...parent }),
      date: firstItem.appointmentDate,
      time: firstItem.startTime,
      dateFrom: firstItem.appointmentDate,
      dateTo: lastItem.appointmentDate,
      count: items.length,
      service: serviceName,
      specialist: specialistName,
      actor: String(actorName || specialistName || "CRM").trim(),
      reason,
      lessons
    }
  );
  const fullMessage = appendRequiredAppointmentParts(message, {
    language,
    serviceName,
    specialistName
  });
  return fitTelegramCancellationMessage({ message: fullMessage, language,
    child: getClientName({ ...firstItem, ...parent }), reason, lessons: lessons.split("\n") });
}

export async function notifyTelegramParentsForAppointmentChange({
  organizationId,
  eventType,
  items = [],
  actorName = "",
  notificationContext = {}
}) {
  const normalizedOrganizationId = normalizePositiveInteger(organizationId);
  let normalizedItems = (Array.isArray(items) ? items : [])
    .map(normalizeNotificationItem)
    .filter((item) => item.id && item.clientId);
  if (!normalizedOrganizationId || normalizedItems.length === 0) {
    return { sentCount: 0 };
  }

  try {
    normalizedItems = await hydrateNotificationSpecialistNames({
      organizationId: normalizedOrganizationId,
      items: normalizedItems
    });
    const settings = await getTelegramBotSettingsByOrganization(normalizedOrganizationId, { includeToken: true });
    if (!settings?.isActive || !settings.botToken) {
      return { sentCount: 0 };
    }

    let sentCount = 0;
    const parentsByClientId = new Map();
    const skipCancelledParentNotificationByKey = new Map();
    const getParentsForClient = async (clientId) => {
      const normalizedClientId = normalizePositiveInteger(clientId);
      if (!normalizedClientId) {
        return [];
      }
      if (!parentsByClientId.has(normalizedClientId)) {
        parentsByClientId.set(
          normalizedClientId,
          await listParentsForClient({
            organizationId: normalizedOrganizationId,
            clientId: normalizedClientId
          })
        );
      }
      return parentsByClientId.get(normalizedClientId);
    };
    const shouldSkipCancelledParentNotification = async ({ parent, item }) => {
      if (String(notificationContext?.statusChangedTo || "").trim().toLowerCase() !== "cancelled") {
        return false;
      }
      const key = `${parent.id}:${item.id}`;
      if (!skipCancelledParentNotificationByKey.has(key)) {
        skipCancelledParentNotificationByKey.set(
          key,
          await hasParentNotComingResponse({
            organizationId: normalizedOrganizationId,
            parentId: parent.id,
            appointmentId: item.id
          })
        );
      }
      return skipCancelledParentNotificationByKey.get(key) === true;
    };

    if (isRecurringCreateNotification({ eventType, items: normalizedItems })) {
      for (const group of buildRecurringCreateGroups(normalizedItems)) {
        const parents = await getParentsForClient(group.clientId);
        for (const parent of parents) {
          const message = buildRecurringCreatedNotificationMessage({
            settings,
            parent,
            group
          });
          await sendAndLogParentMessage({
            settings,
            parent,
            appointmentScheduleId: null,
            eventType,
            message
          });
          sentCount += 1;
        }
      }
      return { sentCount };
    }

    if (isSpecialistLessonsDeleteNotification({ eventType, notificationContext, items: normalizedItems })) {
      for (const group of buildClientDeleteGroups(normalizedItems)) {
        const parents = await getParentsForClient(group.clientId);
        for (const parent of parents) {
          const message = buildSpecialistLessonsDeletedNotificationMessage({
            settings,
            parent,
            group,
            actorName
          });
          await sendAndLogParentMessage({
            settings,
            parent,
            appointmentScheduleId: null,
            eventType,
            message
          });
          sentCount += 1;
        }
      }
      return { sentCount };
    }

    if (isBulkSpecialistCancellationNotification({ eventType, notificationContext, items: normalizedItems })) {
      for (const group of buildClientDeleteGroups(normalizedItems)) {
        const parents = await getParentsForClient(group.clientId);
        for (const parent of parents) {
          // A manager's bulk cancellation is a separate notice, even if the parent declined a reminder.
          const parentItems = group.items;
          const message = buildSpecialistLessonsCancelledNotificationMessage({
            settings,
            parent,
            group: {
              ...group,
              items: parentItems
            },
            actorName
          });
          await sendAndLogParentMessage({
            settings,
            parent,
            appointmentScheduleId: null,
            eventType,
            message
          });
          sentCount += 1;
        }
      }
      return { sentCount };
    }

    if (isRecurringUpdateNotification({ eventType, notificationContext, items: normalizedItems })) {
      for (const group of buildSeriesUpdateGroups(normalizedItems)) {
        const parents = await getParentsForClient(group.clientId);
        for (const parent of parents) {
          const message = buildSeriesChangedNotificationMessage({
            settings,
            parent,
            group,
            actorName
          });
          await sendAndLogParentMessage({
            settings,
            parent,
            appointmentScheduleId: null,
            eventType,
            message
          });
          sentCount += 1;
        }
      }
      return { sentCount };
    }

    if (isSeriesDeleteNotification({ eventType, notificationContext, items: normalizedItems })) {
      for (const group of buildSeriesDeleteGroups(normalizedItems)) {
        const parents = await getParentsForClient(group.clientId);
        for (const parent of parents) {
          const message = buildSeriesDeletedNotificationMessage({
            settings,
            parent,
            group,
            actorName
          });
          await sendAndLogParentMessage({
            settings,
            parent,
            appointmentScheduleId: null,
            eventType,
            message
          });
          sentCount += 1;
        }
      }
      return { sentCount };
    }

    for (const item of normalizedItems) {
      const parents = await getParentsForClient(item.clientId);
      for (const parent of parents) {
        if (await shouldSkipCancelledParentNotification({ parent, item })) {
          continue;
        }
        const message = buildParentNotificationMessage({
          settings,
          parent,
          item,
          eventType,
          actorName
        });
        await sendAndLogParentMessage({
          settings,
          parent,
          appointmentScheduleId: isDeletedEvent(eventType) ? null : item.id,
          eventType,
          message
        });
        sentCount += 1;
      }
    }
    return { sentCount };
  } catch (error) {
    if (isTelegramSchemaMissing(error)) {
      return { sentCount: 0 };
    }
    throw error;
  }
}

async function listReminderTargets({ reminderType, limit = 100 }) {
  const enabledColumn = reminderType === "reminder_24h" ? "reminder_24h_enabled" : "reminder_2h_enabled";
  const hoursColumn = reminderType === "reminder_24h" ? "reminder_24h_hours" : "reminder_2h_hours";
  const { rows } = await pool.query(
    `SELECT
       tbs.*,
       pa.id AS parent_account_id,
       pa.chat_id,
       pa.language,
       s.id AS appointment_id,
       s.appointment_date::text AS appointment_date,
       COALESCE(TO_CHAR(s.start_time, 'HH24:MI'), '') AS start_time,
       COALESCE(TO_CHAR(s.end_time, 'HH24:MI'), '') AS end_time,
       s.service_name,
       s.status,
       s.note,
       s.client_id,
       s.specialist_id,
       c.first_name,
       c.last_name,
       c.middle_name,
       COALESCE(NULLIF(TRIM(u.full_name), ''), NULLIF(TRIM(u.username), ''), 'Specialist #' || s.specialist_id::text) AS specialist_name
      FROM telegram_bot_settings tbs
      JOIN telegram_parent_accounts pa
        ON pa.organization_id = tbs.organization_id
       AND pa.is_active = TRUE
      JOIN clients c
        ON c.organization_id = tbs.organization_id
       AND ${CLIENT_PHONE_DIGITS_SQL} = pa.phone_digits
      JOIN appointment_schedules s
        ON s.organization_id = c.organization_id
       AND s.client_id = c.id
      LEFT JOIN users u
        ON u.organization_id = s.organization_id
       AND u.id = s.specialist_id
     WHERE tbs.is_active = TRUE
       AND tbs.bot_token IS NOT NULL
       AND tbs.${enabledColumn} = TRUE
       AND tbs.${hoursColumn} > 0
       AND s.status IN ('pending', 'confirmed')
       AND (s.appointment_date + s.start_time) > TIMEZONE('Asia/Tashkent', NOW())
       AND (s.appointment_date + s.start_time) <= (TIMEZONE('Asia/Tashkent', NOW()) + (tbs.${hoursColumn}::text || ' hours')::interval)
       AND NOT EXISTS (
         SELECT 1
           FROM telegram_parent_messages tpm
          WHERE tpm.organization_id = tbs.organization_id
            AND tpm.parent_account_id = pa.id
            AND tpm.dedupe_key = ($2 || ':' || s.id::text || ':' || pa.id::text)
       )
     ORDER BY s.appointment_date ASC, s.start_time ASC, s.id ASC
     LIMIT $1`,
    [limit, reminderType]
  );
  return rows || [];
}

async function sendReminderRow({ row, reminderType }) {
  const settings = mapSettingsRow(row, { includeToken: true });
  const parent = {
    id: normalizePositiveInteger(row.parent_account_id),
    organizationId: normalizePositiveInteger(row.organization_id),
    chatId: String(row.chat_id || "").trim(),
    language: normalizeLanguage(row.language, settings.defaultLanguage)
  };
  const item = mapAppointmentRow({
    ...row,
    id: row.appointment_id,
    organization_id: row.organization_id,
    specialist_name: row.specialist_name
  });
  const language = parent.language;
  const templateKey = reminderType === "reminder_24h" ? "reminder24h" : "reminder2h";
  const template = settings.templates?.[language]?.[templateKey] || DEFAULT_TEMPLATES[language][templateKey];
  const specialistName = getSpecialistName(item);
  const message = appendRequiredAppointmentParts(renderTemplate(template, {
    child: getClientName(item),
    date: item.appointmentDate,
    time: item.startTime,
    service: item.serviceName,
    specialist: specialistName
  }), {
    language,
    serviceName: item.serviceName,
    specialistName
  });
  return sendAndLogParentMessage({
    settings,
    parent,
    appointmentScheduleId: item.id,
    eventType: reminderType,
    message,
    replyMarkup: reminderType === "reminder_24h" ? buildAppointmentButtons(language, item.id) : null,
    dedupeKey: `${reminderType}:${item.id}:${parent.id}`,
    beforeSend: async () => {
      // The sweep snapshot can become stale while earlier messages are sent.
      // Check after deduplication, immediately before contacting Telegram.
      const { rows } = await pool.query(
        `SELECT 1 FROM appointment_schedules s
         JOIN clients c ON c.organization_id = s.organization_id AND c.id = s.client_id
         JOIN telegram_parent_accounts pa ON pa.organization_id = s.organization_id
           AND pa.id = $3 AND pa.is_active = TRUE AND pa.phone_digits = ${CLIENT_PHONE_DIGITS_SQL}
         WHERE s.organization_id = $1 AND s.id = $2
           AND s.status IN ('pending', 'confirmed')
           AND s.client_id = $4 AND s.specialist_id = $5
           AND s.appointment_date = $6::date AND s.start_time = $7::time
           AND s.service_name IS NOT DISTINCT FROM $8::text
           AND (s.appointment_date + s.start_time) > TIMEZONE('Asia/Tashkent', NOW())`,
        [parent.organizationId, item.id, parent.id, item.clientId, item.specialistId,
          item.appointmentDate, item.startTime, item.serviceName]
      );
      return rows.length > 0;
    }
  });
}

async function sendReminderRows({ rows, reminderType, logger = null }) {
  let sentCount = 0;
  let failedCount = 0;
  for (const row of Array.isArray(rows) ? rows : []) {
    try {
      const result = await sendReminderRow({ row, reminderType });
      if (!result?.skipped) {
        sentCount += 1;
      }
    } catch (error) {
      if (!isTelegramSchemaMissing(error)) {
        failedCount += 1;
        logger?.error?.({
          err: error,
          reminderType,
          organizationId: row?.organization_id,
          parentAccountId: row?.parent_account_id,
          appointmentId: row?.appointment_id
        }, "Telegram reminder row failed");
      }
    }
  }
  return {
    targetCount: Array.isArray(rows) ? rows.length : 0,
    sentCount,
    failedCount
  };
}

export async function runTelegramReminderSweep({ logger = null } = {}) {
  try {
    const reminder24hRows = await listReminderTargets({
      reminderType: "reminder_24h"
    });
    const reminder24hResult = await sendReminderRows({
      rows: reminder24hRows,
      reminderType: "reminder_24h",
      logger
    });

    const reminder2hRows = await listReminderTargets({
      reminderType: "reminder_2h"
    });
    const reminder2hResult = await sendReminderRows({
      rows: reminder2hRows,
      reminderType: "reminder_2h",
      logger
    });
    if (reminder24hResult.targetCount > 0 || reminder2hResult.targetCount > 0) {
      logger?.info?.({
        reminder24h: reminder24hResult,
        reminder2h: reminder2hResult
      }, "Telegram reminder sweep completed");
    }
  } catch (error) {
    if (!isTelegramSchemaMissing(error)) {
      logger?.error?.({ err: error }, "Telegram reminder sweep failed");
    }
  }
}

export function startTelegramReminderWorker({ logger = null } = {}) {
  if (String(process.env.TELEGRAM_REMINDER_WORKER_ENABLED || "true").trim().toLowerCase() === "false") {
    return () => {};
  }
  void runTelegramReminderSweep({ logger });
  const timer = setInterval(() => {
    void runTelegramReminderSweep({ logger });
  }, REMINDER_SWEEP_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export const __telegramBotServiceContracts = Object.freeze({
  normalizePhoneDigits,
  normalizeTemplateMap,
  renderTemplate,
  isCancelLocked
});
