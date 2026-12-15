export function getInternalLessonCards(items, day) {
  const lessons = items.filter((item) => item.weekDays.includes(day));
  return [...lessons, null];
}

export function getInternalLessonDaySummary(items, day) {
  const lessons = items.filter((item) => item.weekDays.includes(day));
  return { total: lessons.length, completed: lessons.filter((item) => Boolean(item.completionByDay?.[day])).length };
}

export function toggleInternalLessonDay(days, day) {
  return (days.includes(day) ? days.filter((value) => value !== day) : [...days, day]).sort((a, b) => a - b);
}

export function changeInternalLessonFilter(current, field, value) {
  return { ...current, [field]: value, [field === "clientId" ? "specialistId" : "clientId"]: "", mode: field === "clientId" ? "client" : "specialist" };
}

export function internalLessonToday() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tashkent", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
export function shiftInternalLessonDate(date, days) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
export function internalLessonWeek(date = internalLessonToday()) {
  const day = new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
  return shiftInternalLessonDate(date, 1 - day);
}
export function formatInternalLessonDate(date, compact = false) {
  const [year, month, day] = date.split("-");
  return compact ? `${day}.${month}` : `${day}.${month}.${year}`;
}

export function isSameInternalLessonGroup(left, right) {
  const group = left.groupId || left.seriesId;
  return Boolean(group && group === (right.groupId || right.seriesId) && left.clientId === right.clientId && left.specialistId === right.specialistId);
}

export function toggleInternalLessonSeriesSelection(items, item, selected, multiple = true) {
  const related = items.filter((other) => (other.id === item.id || (
    isSameInternalLessonGroup(item, other)
  ))).map((other) => other.id);
  if (!related.length) return selected;
  if (!multiple) return related;
  return related.every((id) => selected.includes(id))
    ? selected.filter((id) => !related.includes(id))
    : [...new Set([...selected, ...related])];
}

export function formatInternalJournalDate(value, language, timestamp = false) {
  if (!value) return "\u2014";
  const date = new Date(timestamp ? value : `${value}T12:00:00Z`);
  return Number.isNaN(date.getTime()) ? "\u2014" : date.toLocaleDateString(language === "ru" ? "ru-RU" : "uz-UZ", { timeZone: "Asia/Tashkent" });
}
