import { useCallback, useEffect, useRef, useState } from "react";
import ActionIconButton from "../../../components/ActionIconButton.jsx";
import CompactDialog from "../../../components/CompactDialog.jsx";
import CustomSelect from "../../../components/CustomSelect.jsx";
import { apiFetch, readApiResponseData } from "../../../lib/api.js";
import { useI18n } from "../../../i18n/I18nProvider.jsx";
import "../../../css/components/internal-lessons.css";

const TEXT = {
  uz: { title:"Norma dars", position:"Lavozim", limit:"Haftalik norma", actions:"Amal", add:"Norma qo‘shish", edit:"Normani o‘zgartirish",
    remove:"Normani o‘chirish", confirm:"Bu lavozim bo‘yicha norma tekshiruvi o‘chirilsinmi?", close:"Yopish", save:"Saqlash", loading:"Yuklanmoqda...",
    empty:"Hozircha norma belgilanmagan.", error:"Amalni bajarib bo‘lmadi. Qayta urinib ko‘ring.", migration:"Baza migratsiyasini bajaring.", choose:"Lavozimni tanlang" },
  ru: { title:"Норма занятий", position:"Должность", limit:"Норма в неделю", actions:"Действие", add:"Добавить норму", edit:"Изменить норму",
    remove:"Удалить норму", confirm:"Отключить проверку нормы для этой должности?", close:"Закрыть", save:"Сохранить", loading:"Загрузка...",
    empty:"Нормы пока не заданы.", error:"Не удалось выполнить действие. Повторите попытку.", migration:"Выполните миграцию базы данных.", choose:"Выберите должность" }
};
async function request(path="", options={}) {
  const response=await apiFetch(`/api/internal-lessons/norms${path}`, options);
  const data=await readApiResponseData(response);
  if(!response.ok) throw new Error(data?.message || "Request failed");
  return data;
}
export default function LessonNormsPanel({ access, onClose }) {
  const {language}=useI18n(), ui=TEXT[language] || TEXT.uz;
  const [data,setData]=useState({items:[],positions:[]});
  const [loading,setLoading]=useState(true), [message,setMessage]=useState("");
  const [form,setForm]=useState(null), [error,setError]=useState(""), [saving,setSaving]=useState(false);
  const busy=useRef(false);
  const load=useCallback(async (signal) => {
    setLoading(true); setMessage("");
    try { const result=await request("",{signal}); if(!signal?.aborted) setData(result); }
    catch(err) { if(!signal?.aborted) setMessage(err.message==="MIGRATION_REQUIRED" ? ui.migration : ui.error); }
    finally { if(!signal?.aborted) setLoading(false); }
  },[ui]);
  useEffect(()=>{const controller=new AbortController();void load(controller.signal);return()=>controller.abort();},[load]);
  function open(kind,item=null) {setError("");setForm({kind,positionId:String(item?.positionId || ""),weeklyLimit:String(item?.weeklyLimit || 1),positionName:item?.positionName || ""});}
  async function save(event) {
    event.preventDefault(); if(busy.current || !access.update || !form.positionId) return;
    busy.current=true;setSaving(true);setError("");
    try {
      await request(`/${form.positionId}`,{method:form.kind==="delete"?"DELETE":"PUT",...(form.kind!=="delete" ? {
        headers:{"Content-Type":"application/json"},body:JSON.stringify({weeklyLimit:Number(form.weeklyLimit)})
      }:{})});
      setForm(null);await load();
    } catch(err) {setError(err.message==="MIGRATION_REQUIRED" ? ui.migration : ui.error);}
    finally {busy.current=false;setSaving(false);}
  }
  const available=data.positions.filter(position=>position.isActive && !data.items.some(item=>item.positionId===position.id));
  return <section className="all-users-panel crm-compact-panel lesson-norms-panel">
    <div className="all-users-head"><h3>{ui.title}</h3><div className="all-users-head-actions">
      {access.update && <ActionIconButton className="header-btn" icon="add" label={ui.add} disabled={loading || !available.length} onClick={()=>open("create")} />}
      <ActionIconButton className="header-btn panel-close-btn" icon="close" label={ui.close} onClick={onClose} />
    </div></div>
    {message && <p role="alert" className="internal-lesson-error">{message}</p>}
    <div className="all-users-table-wrap"><table className="all-users-table lesson-norms-table"><thead><tr>
      <th>{ui.position}</th><th>{ui.limit}</th><th>{ui.actions}</th>
    </tr></thead><tbody>{loading ? <tr><td colSpan="3">{ui.loading}</td></tr> : !data.items.length ? <tr><td colSpan="3">{ui.empty}</td></tr> : data.items.map(item=><tr key={item.positionId}>
      <td>{item.positionName}</td><td>{item.weeklyLimit}</td><td><div className="lesson-norms-actions">
        {access.update && <><ActionIconButton label={ui.edit} icon="edit" onClick={()=>open("edit",item)} /><ActionIconButton label={ui.remove} icon="remove" onClick={()=>open("delete",item)} /></>}
      </div></td>
    </tr>)}</tbody></table></div>
    {form && <CompactDialog title={form.kind==="delete"?ui.remove:form.kind==="create"?ui.add:ui.edit} closeLabel={ui.close} busy={saving} onClose={()=>setForm(null)}>
      <form onSubmit={save}>
        {form.kind==="delete" ? <p>{form.positionName}: {ui.confirm}</p> : <div className="internal-lesson-editor-fields">
          <div className="field"><span>{ui.position}</span>{form.kind==="create" ? <CustomSelect value={form.positionId} disabled={saving}
            options={available.map(p=>({value:String(p.id),label:p.name}))} placeholder={ui.choose} menuPortal searchable
            onChange={positionId=>setForm({...form,positionId})} /> : <strong>{form.positionName}</strong>}</div>
          <label className="field"><span>{ui.limit}</span><input type="number" required min="1" max="1000" step="1" disabled={saving} value={form.weeklyLimit}
            onChange={event=>setForm({...form,weeklyLimit:event.target.value})} /></label>
        </div>}
        {error && <p role="alert" className="internal-lesson-error">{error}</p>}
        <div className="internal-lesson-editor-actions"><ActionIconButton type="submit" className="btn" label={form.kind==="delete"?ui.remove:ui.save}
          icon={form.kind==="delete"?"remove":"save"} disabled={saving || !form.positionId} /></div>
      </form>
    </CompactDialog>}
  </section>;
}
