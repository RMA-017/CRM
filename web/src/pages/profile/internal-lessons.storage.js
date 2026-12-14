import { internalLessonWeek } from "./internal-lessons.helpers.js";

function browserStorage() {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

const validId = value => /^[1-9][0-9]{0,9}$/.test(String(value ?? "")) && Number(value) <= 2147483647 ? String(value) : "";
export function internalLessonStorageKey(userId, organizationId) {
  return validId(userId) && validId(organizationId) ? `crm_internal_lessons:${organizationId}:${userId}` : "";
}
export function readInternalLessonSelection(key, storage = browserStorage()) {
  const currentWeek = internalLessonWeek();
  const empty = { filter: { clientId: "", specialistId: "", mode: "client" }, weekStart: currentWeek };
  if (!key || !storage) return empty;
  try {
    const saved = JSON.parse(storage.getItem(key) || "null");
    if (!saved || typeof saved !== "object") return empty;
    const clientId = validId(saved.filter?.clientId), specialistId = validId(saved.filter?.specialistId);
    const mode = specialistId && (saved.filter?.mode === "specialist" || !clientId) ? "specialist" : "client";
    return { filter: { clientId: mode === "client" ? clientId : "", specialistId: mode === "specialist" ? specialistId : "", mode },
      weekStart: currentWeek };
  } catch { return empty; }
}
export function saveInternalLessonSelection(key, selection, storage = browserStorage()) {
  if (!key || !storage) return;
  try { storage.setItem(key, JSON.stringify({ filter: selection.filter })); } catch { /* The page still works when browser storage is unavailable. */ }
}
