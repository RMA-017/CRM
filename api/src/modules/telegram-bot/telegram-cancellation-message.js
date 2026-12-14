// Keep bulk notices in one Telegram message (4096 UTF-16 code units at most).
function clip(value, limit) {
  let result = "";
  for (const char of String(value || "")) {
    if (result.length + char.length > limit) break;
    result += char;
  }
  return result;
}
export function fitTelegramCancellationMessage({ message, language, child, reason, lessons }) {
  if (message.length <= 4000) return message;
  const ru = language === "ru";
  const head = ru
    ? `${clip(child, 200)}: \u043e\u0442\u043c\u0435\u043d\u0435\u043d\u043e \u0437\u0430\u043d\u044f\u0442\u0438\u0439: ${lessons.length}.\n\u041f\u0440\u0438\u0447\u0438\u043d\u0430: ${clip(reason, 300)}`
    : `${clip(child, 200)}: ${lessons.length} ta dars bekor qilindi.\nSabab: ${clip(reason, 300)}`;
  const lines = [head];
  let used = head.length, shown = 0;
  for (const lesson of lessons) {
    const line = clip(lesson, 500);
    if (used + line.length + 100 > 4000) break;
    lines.push(line); used += line.length + 1; shown += 1;
  }
  if (shown < lessons.length) lines.push(ru
    ? `\u0415\u0449\u0451 \u0437\u0430\u043d\u044f\u0442\u0438\u0439: ${lessons.length - shown}.`
    : `Yana ${lessons.length - shown} ta dars.`);
  return lines.join("\n");
}
