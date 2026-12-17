import { internalLessonStorageKey, readInternalLessonSelection, saveInternalLessonSelection } from "../internal-lessons.storage.js";
import ActionIconButton from "../../../components/ActionIconButton.jsx";
import CompactDialog from "../../../components/CompactDialog.jsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import CustomSelect from "../../../components/CustomSelect.jsx";
import InternalLessonBulkEditor from "./InternalLessonBulkEditor.jsx";
import { useI18n } from "../../../i18n/I18nProvider.jsx";
import { apiFetch, readApiResponseData } from "../../../lib/api.js";
import { buildExportFilename, exportExcelWorkbook } from "../../../lib/excel-export.js";
import { changeInternalLessonFilter, getInternalLessonCards, getInternalLessonDaySummary, toggleInternalLessonDay, internalLessonWeek, shiftInternalLessonDate, formatInternalLessonDate, toggleInternalLessonSeriesSelection, isSameInternalLessonGroup } from "../internal-lessons.helpers.js";
import "../../../css/components/internal-lessons.css";

const PLANNER_DAY_LABELS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const TEXT = {
  uz: {
    cardClickHint: "Bir marta bosish — shu darslarni tanlash. Ikki marta bosish yoki Enter — tahrirlash.",
    normWillExceed: "Haftalik norma oshadi",
    normLimit: "norma", normWeek: "bu haftada", normExceeded: "Haftalik norma oshmoqda", normCheckFailed: "Normani tekshirib bo‘lmadi.",
    theseLessons: "Faqat shu haftadagi darslar", futureWeeks: "Shu va keyingi haftalar",
    single: "Faqat shu dars", future: "Shu va keyingi darslar", scope: "Qo‘llash",
    completedLocked: "Dars belgilangan. Avval jurnaldagi belgini o‘chiring.",
    seriesEnded: "Bu takroriy jadval tugatilgan. Keyingi haftadagi amaldagi darsni tanlang.",
    invalidRange: "Sanalarni tekshiring. Eksport davri bir yildan oshmasin; kelgusi sanalar chegarasi ikki yil.",
    period: "Eksport davri", from: "Dan", to: "Gacha", date: "Sana", status: "Holat", todayWeek: "Joriy hafta",
    clearChild: "Bola tanlovini tozalash", clearSpecialist: "Mutaxassis tanlovini tozalash",
    previousWeek: "Oldingi hafta", nextWeek: "Keyingi hafta",
    showPositions: "Lavozimlarni ko‘rsatish", showNames: "Mutaxassis ismlarini ko‘rsatish",
    service: "Xizmat turi", chooseService: "Xizmatni tanlang",
    position: "Lavozim",
    selectMode: "Bir nechta darsni tanlash", selected: "Tanlangan darslar", selectAll: "Barchasini tanlash", clearSelection: "Tanlashni tugatish",
    bulkEdit: "Tanlangan darslarni o‘zgartirish", bulkDelete: "Tanlangan darslarni o‘chirish", keepCurrent: "O‘zgartirmaslik",
    allDaysNotice: "Tanlangan sanalardan keyingi darslarga ta’sir qiladi. O‘tgan sanalar saqlanadi.", completedCount: "Tanlangan haftada bajarilgan / jami",
    dataChanged: "Jadval o‘zgargan. Yangilab, qayta urinib ko‘ring.", dayAlreadyAssigned: "Bu dars tanlangan kunda allaqachon bor. Qo‘shimcha darsni + orqali yarating.",
    pending: "Kutilmoqda", confirmed: "Tasdiqlangan",
    title: "Maktab-bog‘cha", subtitle: "Doimiy ichki dars jadvali", child: "Bola", specialist: "Mutaxassis",
    chooseChild: "Bolani tanlang", chooseSpecialist: "Mutaxassisni tanlang",
    search: "Qidirish...", noOptions: "Topilmadi",
    choose: "Jadvalni ochish uchun bola yoki mutaxassisni tanlang.", add: "Dars qo‘shish", edit: "Darsni o‘zgartirish",
    save: "Saqlash", remove: "Darsni o‘chirish", close: "Yopish", loading: "Yuklanmoqda...", retry: "Yangilash",
    days: "Hafta kunlari",
    inactive: "Faol emas", closed: "Ish kuni emas",
    hidden: "Sozlamada yopilgan kunlardagi darslar", noDays: "Ish kunlari belgilanmagan.",
    failure: "Amalni bajarib bo‘lmadi.",
    dayNames: { 1: "Dushanba", 2: "Seshanba", 3: "Chorshanba", 4: "Payshanba", 5: "Juma", 6: "Shanba", 7: "Yakshanba" },
    errors: { SERVICE_REQUIRED: "Xizmatni tanlang.", INVALID_SERVICE: "Faol xizmatni tanlang.", INVALID_CLIENT: "Bolani Tarbiyachilar bo‘limidagi ro‘yxatdan tanlang.", INVALID_SPECIALIST: "Faol mutaxassisni tanlang.",
      INVALID_DAYS: "Kamida bitta hafta kunini belgilang.", CLOSED_DAY: "Tanlangan kun sozlamada ish kuni sifatida belgilanmagan.",
      LESSON_NOT_FOUND: "Dars topilmadi. Jadvalni yangilang.", MIGRATION_REQUIRED: "Ma’lumotlar bazasi migratsiyasini bajarish kerak.",
      DATA_CHANGED: "Ma’lumotlar o‘zgargan. Jadvalni yangilang.", "Forbidden.": "Bu amal uchun ruxsat yo‘q." }
  },
  ru: {
    cardClickHint: "Один щелчок — выбрать связанные занятия. Двойной щелчок или Enter — изменить занятие.",
    normWillExceed: "Недельная норма будет превышена",
    normLimit: "норма", normWeek: "за неделю", normExceeded: "Недельная норма превышена", normCheckFailed: "Не удалось проверить норму.",
    theseLessons: "Только эти занятия", futureWeeks: "Эта и последующие недели",
    single: "Только это занятие", future: "Это и последующие занятия", scope: "Применить",
    completedLocked: "Занятие отмечено. Сначала удалите отметку в журнале.",
    seriesEnded: "Это повторение уже завершено. Выберите актуальное занятие в следующей неделе.",
    invalidRange: "Проверьте даты. Период экспорта — не более года; будущие даты — в пределах двух лет.",
    period: "Период экспорта", from: "С", to: "По", date: "Дата", status: "Статус", todayWeek: "Текущая неделя",
    clearChild: "Сбросить выбор ребёнка", clearSpecialist: "Сбросить выбор специалиста",
    previousWeek: "Предыдущая неделя", nextWeek: "Следующая неделя",
    showPositions: "Показать должности", showNames: "Показать имена специалистов",
    service: "Услуга", chooseService: "Выберите услугу",
    position: "Должность",
    selectMode: "Выбрать несколько занятий", selected: "Выбрано занятий", selectAll: "Выбрать все", clearSelection: "Завершить выбор",
    bulkEdit: "Изменить выбранные занятия", bulkDelete: "Удалить выбранные занятия", keepCurrent: "Не изменять",
    allDaysNotice: "Изменения действуют с выбранных дат на последующие занятия. Прошедшие даты сохраняются.", completedCount: "Выполнено за выбранную неделю / всего",
    dataChanged: "Расписание изменилось. Обновите его и повторите попытку.", dayAlreadyAssigned: "Это занятие уже есть в выбранном дне. Дополнительное занятие можно создать через +.",
    pending: "Ожидается", confirmed: "Подтверждено",
    title: "Школа-садик", subtitle: "Постоянное расписание внутренних занятий", child: "Ребёнок", specialist: "Специалист",
    chooseChild: "Выберите ребёнка", chooseSpecialist: "Выберите специалиста",
    search: "Поиск...", noOptions: "Не найдено",
    choose: "Выберите ребёнка или специалиста, чтобы открыть расписание.", add: "Добавить занятие", edit: "Изменить занятие",
    save: "Сохранить", remove: "Удалить занятие", close: "Закрыть", loading: "Загрузка...", retry: "Обновить",
    days: "Дни недели",
    inactive: "Неактивен", closed: "Нерабочий день",
    hidden: "Занятия в днях, закрытых в настройках", noDays: "Рабочие дни не указаны.",
    failure: "Не удалось выполнить действие.",
    dayNames: { 1: "Понедельник", 2: "Вторник", 3: "Среда", 4: "Четверг", 5: "Пятница", 6: "Суббота", 7: "Воскресенье" },
    errors: { SERVICE_REQUIRED: "Выберите услугу.", INVALID_SERVICE: "Выберите активную услугу.", INVALID_CLIENT: "Выберите ребёнка из списка раздела «Воспитатели».", INVALID_SPECIALIST: "Выберите активного специалиста.",
      INVALID_DAYS: "Выберите хотя бы один день недели.", CLOSED_DAY: "Выбранный день не указан как рабочий в настройках.",
      LESSON_NOT_FOUND: "Занятие не найдено. Обновите расписание.", MIGRATION_REQUIRED: "Необходимо выполнить миграцию базы данных.",
      DATA_CHANGED: "Данные изменились. Обновите расписание.", "Forbidden.": "Нет доступа для этого действия." }
  }
};

async function request(path, options = {}) {
  const response = await apiFetch(`/api/internal-lessons${path}`, options);
  const data = await readApiResponseData(response);
  if (!response.ok) throw new Error(data?.message || "Request failed");
  return data;
}

function normWarningText(ui, warning) {
  const current = warning.currentTotal ?? warning.total;
  return `${warning.service}: ${ui.normLimit} ${warning.limit}, ${ui.normWeek} ${current}`;
}

function LessonEditor({ form, setForm, options, ui, access, saving, error, weekStart, onSave, onDelete, onClose }) {
  const dialogRef = useRef(null);
  const [normWarning,setNormWarning]=useState(null);
  const [normCheckFailed,setNormCheckFailed]=useState(false);
  useEffect(()=>{
    setNormWarning(null);setNormCheckFailed(false);
    if(!form.serviceId || !form.clientId || !form.specialistId || !form.weekDays.length || form.completed || weekStart!==internalLessonWeek()) return undefined;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      request("/norms/preview",{method:"POST",signal:controller.signal,headers:{"Content-Type":"application/json"},body:JSON.stringify({
        clientId:Number(form.clientId),specialistId:Number(form.specialistId),serviceId:Number(form.serviceId),weekDays:form.weekDays,weekStart,
        scope:form.scope, ...(form.id?{lessonId:form.id,targetWeekDays:form.weekDays}:{})
      })}).then(data=>{if(!controller.signal.aborted)setNormWarning(data.warning);})
        .catch(()=>{if(!controller.signal.aborted)setNormCheckFailed(true);});
    },200);
    return()=>{clearTimeout(timer);controller.abort();};
  },[form.serviceId,form.clientId,form.specialistId,form.weekDays,form.scope,form.id,form.completed,weekStart]);
  const titleId = "internalLessonEditorTitle";
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const editable = !form.completed && (form.id ? access.update : access.create);
  const days = [...new Set([...options.weekDays, ...form.originalDays])].sort((a, b) => a - b);
  const specialistOptions = options.specialists.filter((s) => s.isActive || s.id === Number(form.specialistId));
  return createPortal(
    <dialog className="internal-lesson-dialog" ref={dialogRef} aria-labelledby={titleId}
      onClick={(event) => {
        if (saving || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}
      onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
      <form onSubmit={onSave}>
        <div className="all-users-head"><h3 id={titleId}>{form.id ? ui.edit : ui.add}</h3>
          <ActionIconButton type="button" className="header-btn panel-close-btn" disabled={saving}  onClick={onClose} label={ui.close} icon="close" />
        </div>
        {error && <p role="alert" className="internal-lesson-error">{error}</p>}
        <div className="internal-lesson-editor-fields">
          {form.fixedField !== "clientId" && <div className="field"><span id="internalLessonClientLabel">{ui.child}</span>
            <CustomSelect value={form.clientId} onChange={(value) => setForm({ ...form, clientId: value })}
              options={options.clients.map((c) => ({ value: String(c.id), label: `${c.name} (#${c.id})` }))}
              placeholder={ui.chooseChild} searchable searchPlaceholder={ui.search} emptyText={ui.noOptions}
              disabled={saving || !editable} />
          </div>}
          {form.fixedField !== "specialistId" && <div className="field"><span>{ui.specialist}</span>
            <CustomSelect value={form.specialistId} onChange={(value) => setForm({ ...form, specialistId: value })}
              options={specialistOptions.map((s) => ({ value: String(s.id), label: `${s.name}${s.isActive ? "" : ` (${ui.inactive})`}`, endLabel: s.positionName }))}
              placeholder={ui.chooseSpecialist} searchable searchPlaceholder={ui.search} emptyText={ui.noOptions}
              disabled={saving || !editable} />
          </div>}
          <div className="field"><span>{ui.service}</span>
            <CustomSelect value={form.serviceId} onChange={(serviceId) => setForm({ ...form, serviceId })}
              options={(options.services || []).filter(s => s.isActive || s.id === Number(form.serviceId)).map(s => ({ value: String(s.id), label: s.name }))}
              placeholder={ui.chooseService} searchable menuPortal searchPlaceholder={ui.search} emptyText={ui.noOptions}
              disabled={saving || !editable} />
          </div>
        </div>
        {(!form.id || (form.seriesId && !form.isSingleLesson)) && <div className="field internal-lesson-scope"><span>{ui.scope}</span>
          <CustomSelect value={form.scope} disabled={saving || form.completed}
            options={[{ value: form.id ? "week" : "single", label: form.id ? ui.theseLessons : ui.single }, { value: "future", label: form.id ? ui.futureWeeks : ui.future }]}
            onChange={(scope) => setForm({ ...form, scope, weekDays: form.id ? [...form.currentWeekDays] : scope === "single" ? form.weekDays.slice(0,1) : [...form.weekDays] })} />
        </div>}
        <fieldset className="internal-lesson-days" disabled={saving || !(access.update || access.create)}><legend>{ui.days}</legend>
          {days.map((day) => <label key={day} className={`${form.weekDays.includes(day) || form.completedDays.includes(day) ? "is-selected" : ""} ${form.completedDays.includes(day) ? "is-locked" : ""}`}>
            <input type="checkbox" disabled={form.completedDays.includes(day)} checked={form.weekDays.includes(day) || form.completedDays.includes(day)}
              onChange={() => setForm({ ...form, weekDays: form.scope === "single" ? form.weekDays.includes(day) ? [] : [day] : toggleInternalLessonDay(form.weekDays, day) })} />
            {ui.dayNames[day]}{options.weekDays.includes(day) ? "" : ` (${ui.closed})`}
          </label>)}
        </fieldset>
        {normWarning && <p role="status" className="internal-lesson-norm-hint">{normWarning.currentTotal !== undefined && normWarning.currentTotal <= normWarning.limit ? ui.normWillExceed : ui.normExceeded}: {normWarningText(ui,normWarning)}</p>}
        {normCheckFailed && <p role="status" className="internal-lesson-norm-hint">{ui.normCheckFailed}</p>}
        <div className="internal-lesson-editor-actions">
          {form.id && access.delete && <ActionIconButton type="button" className="header-btn internal-lesson-delete" disabled={saving || !form.weekDays.length}
            onClick={onDelete} label={ui.remove} icon="remove" />}
          <ActionIconButton type="submit" className="btn" disabled={saving || !form.weekDays.length || (form.completed ? !access.update : !editable)} label={saving ? ui.loading : ui.save} icon="save" />
        </div>
      </form>
    </dialog>, document.body
  );
}

export default function InternalLessonsPanel({ access, onClose, currentUserId = "", organizationId = "" }) {
  const { language, t, translate } = useI18n();
  const ui = TEXT[language] || TEXT.uz;
  const [options, setOptions] = useState({ clients: [], specialists: [], weekDays: [] });
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [optionsError, setOptionsError] = useState("");
  const storageKey = internalLessonStorageKey(currentUserId, organizationId);
  const [initialSelection] = useState(() => readInternalLessonSelection(storageKey));
  const [filter, setFilter] = useState(initialSelection.filter);
  const [items, setItems] = useState([]);
  const [weekStart, setWeekStart] = useState(initialSelection.weekStart);
  const weekEnd = shiftInternalLessonDate(weekStart, 6);
  const [exportRange, setExportRange] = useState(null);
  const [exportError, setExportError] = useState("");
  const [loading, setLoading] = useState(false);
  const calendarBusy = loading || optionsLoading;
  const [listError, setListError] = useState("");
  const [actionError, setActionError] = useState("");
  const [revision, setRevision] = useState(0);
  const [form, setForm] = useState(null);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [multipleSelection, setMultipleSelection] = useState(false);
  const [showPositions, setShowPositions] = useState(false);
  const [selected, setSelected] = useState([]);
  const [bulk, setBulk] = useState(null);
  const [dragOverDay, setDragOverDay] = useState(null);
  const drag = useRef(null);
  const suppressClickUntil = useRef(0);
  const [exporting, setExporting] = useState(false);
  async function exportAll() {
    setExporting(true);
    setExportError("");
    try {
      const data = await request(`/calendar/export?${new URLSearchParams({ dateFrom: exportRange.dateFrom, dateTo: exportRange.dateTo })}`);
      exportExcelWorkbook(buildExportFilename("school-kindergarten"), [{ name: ui.title, rows: [
        [ui.date, "ID", ui.child, ui.specialist, ui.position, ui.service, ui.status],
        ...data.items.map((item) => [formatInternalLessonDate(item.scheduleDate), item.clientId, item.clientName,
          item.specialistName, item.positionName || "", item.serviceName || "", item.completed ? ui.confirmed : ui.pending])
      ] }]);
      setExportRange(null);
    } catch (err) { setExportError(errorText(err.message)); }
    finally { setExporting(false); }
  }
  const busyRef = useRef(false);
  const errorText = useCallback((message) => message === "DATA_CHANGED" ? ui.dataChanged : message === "DAY_ALREADY_ASSIGNED" ? ui.dayAlreadyAssigned : message === "LESSON_COMPLETED" ? ui.completedLocked : message === "SERIES_ENDED" ? ui.seriesEnded : message === "INVALID_DATE_RANGE" ? ui.invalidRange : message === "SINGLE_DAY_REQUIRED" ? ui.single : ui.errors[message] || ui.failure, [ui]);

  useEffect(() => {
    const controller = new AbortController();
    setOptionsLoading(true);
    setOptionsError("");
    request("/options", { signal: controller.signal }).then((data) => {
      if (controller.signal.aborted) return;
      setOptions(data);
      setFilter((current) => ({ ...current,
        clientId: data.clients.some((c) => String(c.id) === current.clientId) ? current.clientId : "",
        specialistId: data.specialists.some((s) => String(s.id) === current.specialistId) ? current.specialistId : ""
      }));
    }).catch((err) => { if (!controller.signal.aborted) setOptionsError(errorText(err.message)); })
      .finally(() => { if (!controller.signal.aborted) setOptionsLoading(false); });
    return () => controller.abort();
  }, [revision, errorText]);

  useEffect(() => {
    if (!optionsLoading && !optionsError) saveInternalLessonSelection(storageKey, { filter });
  }, [storageKey, filter, optionsLoading, optionsError]);

  useEffect(() => {
    const controller = new AbortController();
    setListError("");
    if (!filter.clientId && !filter.specialistId) { setItems([]); setLoading(false); return () => controller.abort(); }
    if (optionsLoading || optionsError) { setLoading(false); return () => controller.abort(); }
    setLoading(true);
    const params = new URLSearchParams();
    if (filter.clientId) params.set("clientId", filter.clientId);
    if (filter.specialistId) params.set("specialistId", filter.specialistId);
    params.set("dateFrom", weekStart); params.set("dateTo", weekEnd);
    request(`/calendar?${params}`, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setItems(data.items);
    }).catch((err) => { if (!controller.signal.aborted) setListError(errorText(err.message)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [filter.clientId, filter.specialistId, errorText, weekStart, weekEnd, optionsLoading, optionsError]);

  const specialistMode = filter.mode === "specialist" && Boolean(filter.specialistId);
  const hasSelection = Boolean(filter.clientId || filter.specialistId);
  const hiddenLessons = useMemo(() => items.filter((item) => item.weekDays.some((day) => !options.weekDays.includes(day))), [items, options.weekDays]);

  function changeFilter(field, value) {
    setActionError("");
    setSelected([]); setSelectionMode(false); setMultipleSelection(false); drag.current = null; setDragOverDay(null);
    setLoading(Boolean(value || (field === "clientId" ? filter.specialistId : filter.clientId)));
    setFilter((current) => changeInternalLessonFilter(current, field, value));
  }

  function openEditor(day, item = null) {
    if(calendarBusy || saving) return;
    if (!item && !access.create) return;
    setFormError("");
    const related = item ? items.filter(other => other.id === item.id || isSameInternalLessonGroup(item, other)) : [];
    const currentWeekDays = [...new Set(related.flatMap(other => other.weekDays))].sort((a,b)=>a-b);
    const completedDays = [...new Set(related.filter(other => other.completed).flatMap(other => other.weekDays))];
    setForm({ completedDays, currentWeekDays, id: item?.id || null, revision: item?.revision, clientId: String(item?.clientId || filter.clientId || ""),
      specialistId: String(item?.specialistId || filter.specialistId || ""), serviceId: String(item?.serviceId || ""),
      fixedField: filter.clientId ? "clientId" : "specialistId",
      weekDays: item ? [...(item.isSingleLesson ? item.weekDays : currentWeekDays)] : [], originalDays: item ? [...new Set([...item.seriesWeekDays, ...completedDays])] : [],
      seriesWeekDays: item ? [...item.seriesWeekDays] : [], occurrenceDays: item ? [...item.weekDays] : [],
      isSingleLesson: Boolean(item?.isSingleLesson), scheduleDate: item?.scheduleDate, seriesId: item?.seriesId, completed: Boolean(item?.completed), scope: !item ? "future" : item.isSingleLesson ? "single" : "week" });
  }

  async function save(event, forceDelete = false) {
    event.preventDefault();
    if (busyRef.current) return;
    if (form.completed) { window.alert(ui.completedLocked); return; }
    if(!form.weekDays.length) { setFormError(errorText('INVALID_DAYS')); return; }
    const deleting = form.id && forceDelete;
    if (deleting && !access.delete) return;
    if (!deleting && (!form.clientId || !form.specialistId || !form.weekDays.length)) {
      setFormError(errorText(!form.clientId ? "INVALID_CLIENT" : !form.specialistId ? "INVALID_SPECIALIST" : "INVALID_DAYS")); return;
    }
    if (!deleting && !form.id && !form.serviceId) { setFormError(errorText("SERVICE_REQUIRED")); return; }
    busyRef.current = true;
    setSaving(true);
    setFormError("");
    try {
      const kind = deleting ? "delete" : form.id ? "update" : "create";
      await request("/calendar/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, weekStart, scope: form.scope,
        ...(form.id ? { items: [{ id: form.id, revision: form.revision }], targetWeekDays: form.weekDays } : {}),
        ...(!deleting ? { input: { clientId: Number(form.clientId), specialistId: Number(form.specialistId), ...(form.serviceId ? { serviceId: Number(form.serviceId) } : {}), weekDays: form.weekDays } } : {}) }) });
      setSelected([]);
      setForm(null);
      setRevision((value) => value + 1);
    } catch (err) { setFormError(errorText(err.message)); }
    finally { busyRef.current = false; setSaving(false); }
  }

  async function runAction(action) {
    if (busyRef.current) return;
    busyRef.current = true; setSaving(true); setFormError(""); setActionError("");
    try {
      await request("/calendar/actions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...action, weekStart }) });
      setSelected([]); setBulk(null); setSelectionMode(false); setMultipleSelection(false); setRevision((value) => value + 1);
    } catch (error) { if (bulk) setFormError(errorText(error.message)); else setActionError(errorText(error.message)); }
    finally { busyRef.current = false; setSaving(false); }
  }

  function openBulk(kind) {
    if(calendarBusy || saving) return;
    setFormError("");
    const lessons = items.filter((item) => selected.includes(item.id));
    setBulk({ kind, scope: "future", items: lessons.map((item) => ({ id: item.id, revision: item.revision })),
      lessons: lessons.map((item) => ({ weekDays: [...item.seriesWeekDays], occurrenceDays: [...item.weekDays], completed: item.completed })) });
  }

  function dropLesson(event, day) {
    event.preventDefault(); event.stopPropagation(); setDragOverDay(null);
    const source = drag.current; drag.current = null;
    if (!source || source.day === day || !access.update || calendarBusy || saving || selectionMode) return;
    suppressClickUntil.current = Date.now() + 300;
    void runAction({ kind: "move", items: [{ id: source.id, revision: source.revision }], fromDay: source.day, toDay: day });
  }

  function renderCard(item, index, day) {
    const cardLabel = item ? specialistMode ? item.clientShortName || item.clientName : showPositions ? item.positionName || "—" : item.specialistName : "";
    return item ? <button type="button" key={item.id} className={`internal-lesson-card ${item.completionByDay?.[day] ? "is-confirmed" : "is-pending"} ${item.normWarning ? "has-norm-warning" : ""} ${selectionMode && selected.includes(item.id) ? "is-selected" : ""}`}
      disabled={saving || calendarBusy} draggable={access.update && !item.completed && !saving && !calendarBusy && !selectionMode}
      aria-pressed={selectionMode ? selected.includes(item.id) : undefined}
      onDragStart={(event) => { drag.current = { id: item.id, revision: item.revision, day }; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", String(item.id)); }}
      onDragEnd={() => { drag.current = null; setDragOverDay(null); suppressClickUntil.current = Date.now() + 300; }}
      aria-label={`${ui.edit}: ${item.clientName}, ${item.specialistName}, ${item.serviceName || ""}, ${ui.dayNames[day]}, ${item.completionByDay?.[day] ? ui.confirmed : ui.pending}`}
      aria-description={ui.cardClickHint}
      onClick={(event) => {
        if (Date.now() < suppressClickUntil.current || event.detail > 1 || !(access.update || access.delete)) return;
        setSelectionMode(true);
        setSelected((current) => toggleInternalLessonSeriesSelection(items, item, current, multipleSelection));
      }}
      onDoubleClick={() => {
        if (Date.now() < suppressClickUntil.current) return;
        setSelected([]); setSelectionMode(false); setMultipleSelection(false); setActionError(""); openEditor(day, item);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); setSelected([]); setSelectionMode(false); setMultipleSelection(false); openEditor(day, item); }
      }}>
      <strong title={!specialistMode ? [item.specialistName, item.positionName].filter(Boolean).join(" · ") : item.clientName}>{cardLabel}</strong>
      {item.serviceName && <small className="internal-lesson-card-service" title={item.serviceName}>{item.serviceName}</small>}
      {item.normWarning && <span className="internal-lesson-norm-warning" title={normWarningText(ui,item.normWarning)} aria-label={normWarningText(ui,item.normWarning)}>!</span>}
    </button> : <button type="button" key={`empty-${index}`} className="internal-lesson-card is-empty"
      disabled={!access.create || saving || calendarBusy} aria-label={`${ui.add}: ${ui.dayNames[day]}, ${index + 1}`}
      onClick={() => openEditor(day)}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M12 5v14M5 12h14" /></svg></button>;
  }

  return <section className="all-users-panel crm-compact-panel internal-lessons-panel">
    <div className="all-users-head"><div className="internal-lesson-heading"><h3>{ui.title}</h3><p className="internal-lesson-hint">{ui.subtitle}</p></div>

    <div className="internal-lesson-filters">
      <div className="appointment-toolbar-block"><div className="appointment-specialist-control"><span className="appointment-toolbar-label">{ui.child}</span>
        <div className="appointment-specialist-select-wrap">
        <CustomSelect value={filter.clientId} onChange={(value) => changeFilter("clientId", value)}
          maxVisibleOptions={12}
          options={options.clients.map((c) => ({ value: String(c.id), label: `${c.name} (#${c.id})` }))}
          placeholder={ui.chooseChild} disabled={optionsLoading || Boolean(optionsError)} searchable searchPlaceholder={ui.search} emptyText={ui.noOptions} />
          <button type="button" className="appointment-toolbar-clear-btn" title={ui.clearChild} aria-label={ui.clearChild}
            disabled={!filter.clientId || saving} onClick={() => changeFilter("clientId", "")}>&times;</button>
        </div>
      </div></div>
      <div className="appointment-toolbar-block"><div className="appointment-specialist-control"><span className="appointment-toolbar-label">{ui.specialist}</span>
        <div className="appointment-specialist-select-wrap">
        <CustomSelect value={filter.specialistId} onChange={(value) => changeFilter("specialistId", value)}
          maxVisibleOptions={12}
          options={options.specialists.map((s) => ({ value: String(s.id), label: `${s.name}${s.isActive ? "" : ` (${ui.inactive})`}`, endLabel: s.positionName }))}
          placeholder={ui.chooseSpecialist} disabled={optionsLoading || Boolean(optionsError)} searchable searchPlaceholder={ui.search} emptyText={ui.noOptions} />
          <button type="button" className="appointment-toolbar-clear-btn" title={ui.clearSpecialist} aria-label={ui.clearSpecialist}
            disabled={!filter.specialistId || saving} onClick={() => changeFilter("specialistId", "")}>&times;</button>
        </div>
      </div></div>
    <div className="appointment-toolbar-block appointment-week-switcher internal-lesson-week-switcher">
      <button type="button" className="header-btn" aria-label={ui.previousWeek} disabled={saving} onClick={() => { setWeekStart(shiftInternalLessonDate(weekStart, -7)); setSelected([]); }}>{t("planner.previousWeek")}</button>
      <button type="button" className="appointment-week-range internal-lesson-week-range" disabled={saving} title={ui.todayWeek} onClick={() => { setWeekStart(internalLessonWeek()); setSelected([]); }}>{formatInternalLessonDate(weekStart)} — {formatInternalLessonDate(weekEnd)}</button>
      <button type="button" className="header-btn" aria-label={ui.nextWeek} disabled={saving} onClick={() => { setWeekStart(shiftInternalLessonDate(weekStart, 7)); setSelected([]); }}>{t("planner.nextWeek")}</button>
    </div>
    </div>
      <div className="all-users-head-actions">
        <div className="internal-lesson-selection-controls">
    {selectionMode && <div className="internal-lesson-bulk-toolbar" role="group" aria-label={ui.selected} title={ui.allDaysNotice}>
      <span className="internal-lesson-selection-count" aria-label={`${ui.selected}: ${selected.length}`}>{selected.length}</span>
      <ActionIconButton className="header-btn" label={ui.selectAll} icon="check" disabled={saving || calendarBusy} onClick={() => setSelected(items.map((item) => item.id))} />
      {access.update && <ActionIconButton className="header-btn" label={ui.bulkEdit} icon="edit" disabled={saving || calendarBusy || !selected.length} onClick={() => openBulk("bulkUpdate")} />}
      {access.delete && <ActionIconButton className="header-btn" label={ui.bulkDelete} icon="remove" disabled={saving || calendarBusy || !selected.length} onClick={() => openBulk("bulkDelete")} />}
    </div>}
        {hasSelection && (access.update || access.delete) && <ActionIconButton className="header-btn" label={selectionMode ? ui.clearSelection : ui.selectMode} icon={selectionMode ? "close" : "check"}
          disabled={saving || calendarBusy} aria-pressed={selectionMode} onClick={() => { setMultipleSelection(!selectionMode); setSelectionMode((value) => !value); setSelected([]); }} />}
        </div>
        {filter.clientId && <ActionIconButton className="header-btn" icon="swap" aria-pressed={showPositions}
          label={showPositions ? ui.showNames : ui.showPositions} onClick={() => setShowPositions((value) => !value)} />}
        <ActionIconButton type="button" className="header-btn" disabled={exporting} onClick={() => { setExportError(""); setExportRange({ dateFrom: weekStart, dateTo: weekEnd }); }} label={exporting ? ui.loading : language === "ru" ? "Экспорт всех данных в Excel" : "Barchasini Excel’ga eksport"} icon="export" />
        <ActionIconButton type="button" className="header-btn" disabled={loading || optionsLoading || saving} onClick={() => { setSelected([]); setRevision((value) => value + 1); }} label={ui.retry} icon="refresh" />
        <ActionIconButton type="button" className="header-btn panel-close-btn"  onClick={onClose} label={ui.close} icon="close" />
      </div>
    </div>
    {(optionsError || listError) && <p role="alert" className="internal-lesson-error">{optionsError || listError}</p>}
    {actionError && <p role="alert" className="internal-lesson-error">{actionError}</p>}
    {optionsLoading && !options.weekDays.length ? <p role="status">{ui.loading}</p> : optionsError ? null : <>
      {!hasSelection ? <p className="all-users-state">{ui.choose}</p> : !listError && <div className="internal-lesson-calendar" aria-busy={calendarBusy}>
        <div className="internal-lesson-calendar-content" inert={calendarBusy ? "" : undefined}>
        <div className="internal-lesson-grid-scroll"><div className="internal-lesson-grid" style={{ "--internal-days": Math.max(1, options.weekDays.length) }}>
          {options.weekDays.map((day) => <section key={day} className={`internal-lesson-day ${dragOverDay === day ? "is-drop-target" : ""}`} aria-label={ui.dayNames[day]}
            onDragOverCapture={(event) => { if (drag.current && access.update && !selectionMode) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; setDragOverDay(day); } }}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragOverDay(null); }} onDropCapture={(event) => dropLesson(event, day)}>
            <h4 className="appointment-day-head internal-lesson-day-head">
              <span>{translate(PLANNER_DAY_LABELS[day - 1])}</span>
              <small><time dateTime={shiftInternalLessonDate(weekStart, day - 1)}>{new Date(`${shiftInternalLessonDate(weekStart, day - 1)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</time>
                <output className="internal-lesson-day-count" aria-label={ui.completedCount} title={ui.completedCount}>
                  {getInternalLessonDaySummary(items, day).completed}/{getInternalLessonDaySummary(items, day).total}
                </output>
              </small>
            </h4>
            <div className="internal-lesson-slots">{getInternalLessonCards(items, day).map((item, index) => renderCard(item, index, day))}</div>
          </section>)}
        </div></div>
        {!options.weekDays.length && <p>{ui.noDays}</p>}
        {hiddenLessons.length > 0 && <details className="internal-lesson-hidden"><summary>{ui.hidden} ({hiddenLessons.length})</summary>
          {hiddenLessons.map((item) => <button type="button" className="header-btn" key={item.id} onClick={() => openEditor(item.weekDays[0], item)}>
            {item.clientName} · {item.specialistName} · {item.weekDays.filter((day) => !options.weekDays.includes(day)).map((day) => ui.dayNames[day]).join(", ")}
          </button>)}
        </details>}
        </div>
        {calendarBusy && <p className="internal-lesson-loading" role="status">{ui.loading}</p>}
      </div>}
    </>}
    {exportRange && <CompactDialog title={ui.period} closeLabel={ui.close} busy={exporting} onClose={() => setExportRange(null)}>
      <form onSubmit={(event) => { event.preventDefault(); void exportAll(); }}>
        {exportError && <p role="alert" className="internal-lesson-error">{exportError}</p>}
        <div className="internal-lesson-editor-fields">
          <label className="field">{ui.from}<input type="date" required value={exportRange.dateFrom} onChange={(event) => setExportRange({ ...exportRange, dateFrom: event.target.value })} /></label>
          <label className="field">{ui.to}<input type="date" required min={exportRange.dateFrom} value={exportRange.dateTo} onChange={(event) => setExportRange({ ...exportRange, dateTo: event.target.value })} /></label>
        </div>
        <div className="internal-lesson-editor-actions"><ActionIconButton type="submit" className="btn" disabled={exporting} label={ui.save} icon="export" /></div>
      </form>
    </CompactDialog>}
    {form && <LessonEditor form={form} setForm={setForm} options={options} ui={ui} access={access} saving={saving} error={formError} weekStart={weekStart}
      onSave={save} onDelete={(event) => save(event, true)}
      onClose={() => setForm(null)} />}
    {bulk && <InternalLessonBulkEditor bulk={bulk} options={options} ui={ui} busy={saving} error={formError}
      onSave={runAction} onClose={() => { setBulk(null); setFormError(""); }} />}
  </section>;
}
