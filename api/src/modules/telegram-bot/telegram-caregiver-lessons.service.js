import { randomUUID } from "node:crypto";
import pool from "../../config/db.js";
import { shiftBotDate } from "./telegram-calendar.js";
import { sendSpecialistNotification as sendTelegramNotification } from "./telegram-specialist-notifications.service.js";

const MAX_ATTEMPTS=8;
export function firstLessonDate(from,days) {
  for(let offset=0;offset<7;offset++) {
    const date=shiftBotDate(from,offset), day=new Date(`${date}T12:00:00Z`).getUTCDay() || 7;
    if(days.includes(day)) return date;
  }
  return null;
}
export async function queueCaregiverLessonChanges({organizationId,eventType,details,db,operationId=randomUUID()}) {
  if(!['created','deleted'].includes(eventType) || !details.length) return;
  const groups=new Map();
  for(const item of details) {
    const days=[...new Set(item.weekDays)].filter(day=>!item.dateTo || firstLessonDate(item.dateFrom,[day])<=item.dateTo).sort((a,b)=>a-b);
    const from=firstLessonDate(item.dateFrom,days);
    if(!from || item.dateTo && from>item.dateTo) continue;
    const key=`${item.clientId}:${item.specialistId}:${item.serviceId || 0}`;
    const existing=groups.get(key);
    if(existing) {
      existing.weekDays=[...new Set([...existing.weekDays,...days])].sort((a,b)=>a-b);
      existing.dateFrom=existing.dateFrom<from ? existing.dateFrom : from;
      existing.dateTo=!existing.dateTo || !item.dateTo ? null : existing.dateTo>item.dateTo ? existing.dateTo : item.dateTo;
    } else groups.set(key,{...item,key,weekDays:days,dateFrom:from,dateTo:item.dateTo || null});
  }
  if(!groups.size) return;
  await db.query(`WITH details AS (
    SELECT item, (item->>'clientId')::integer AS client_id,(item->>'specialistId')::integer AS specialist_id,
      (item->>'serviceId')::integer AS service_id FROM jsonb_array_elements($4::jsonb) item
  ) INSERT INTO telegram_caregiver_lesson_deliveries
    (organization_id,telegram_user_id,phone,client_id,operation_id,group_key,event_type,payload)
    SELECT DISTINCT a.organization_id,a.telegram_user_id,a.phone,d.client_id,$2::uuid,d.item->>'key',$3,
      d.item || jsonb_build_object('childName',COALESCE(d.item->>'childName',concat_ws(' ',c.first_name,c.last_name,c.middle_name)),
        'specialistName',COALESCE(d.item->>'specialistName',NULLIF(TRIM(u.full_name),''),u.username),
        'serviceName',COALESCE(d.item->>'serviceName',service.name,''))
    FROM details d JOIN telegram_caregiver_lesson_accounts a ON a.organization_id=$1 AND a.client_id=d.client_id
    JOIN clients c ON c.organization_id=$1 AND c.id=d.client_id
    JOIN users u ON u.organization_id=$1 AND u.id=d.specialist_id
    LEFT JOIN service_catalog service ON service.organization_id=$1 AND service.id=d.service_id
    ON CONFLICT(organization_id,operation_id,group_key,telegram_user_id) DO NOTHING`,
    [organizationId,operationId,eventType,JSON.stringify([...groups.values()])]);
}

export function formatCaregiverLessonNotification({language,event_type,payload}) {
  const ru=language!=='uz';
  const days=ru ? ['\u041f\u043e\u043d\u0435\u0434\u0435\u043b\u044c\u043d\u0438\u043a','\u0412\u0442\u043e\u0440\u043d\u0438\u043a','\u0421\u0440\u0435\u0434\u0430','\u0427\u0435\u0442\u0432\u0435\u0440\u0433','\u041f\u044f\u0442\u043d\u0438\u0446\u0430','\u0421\u0443\u0431\u0431\u043e\u0442\u0430','\u0412\u043e\u0441\u043a\u0440\u0435\u0441\u0435\u043d\u044c\u0435']
    : ['Dushanba','Seshanba','Chorshanba','Payshanba','Juma','Shanba','Yakshanba'];
  const date=value=>String(value || '').split('-').reverse().join('.');
  const period=payload.dateFrom===payload.dateTo ? date(payload.dateFrom) : payload.dateTo
    ? `${date(payload.dateFrom)} - ${date(payload.dateTo)}` : ru ? `\u0441 ${date(payload.dateFrom)}` : `${date(payload.dateFrom)} kundan`;
  return [event_type==='created' ? ru ? '\u0417\u0430\u043d\u044f\u0442\u0438\u0435 \u0441\u043e\u0437\u0434\u0430\u043d\u043e' : 'Dars yaratildi'
    : ru ? '\u0417\u0430\u043d\u044f\u0442\u0438\u0435 \u0443\u0434\u0430\u043b\u0435\u043d\u043e' : 'Dars o\u2018chirildi',
    period,
    payload.specialistName,
    payload.serviceName || '\u2014',
    payload.weekDays.map(day=>days[day-1]).join(', ')].join('\n');
}

export async function runCaregiverLessonNotificationSweep({ db = pool, send = sendTelegramNotification } = {}) {
  const { rows } = await db.query(`WITH candidates AS (
    SELECT d.id FROM telegram_caregiver_lesson_deliveries d
    WHERE (d.status = 'pending' AND d.available_at <= CURRENT_TIMESTAMP
      OR d.status = 'sending' AND d.lease_until < CURRENT_TIMESTAMP)
      AND NOT EXISTS (SELECT 1 FROM telegram_caregiver_lesson_deliveries earlier
        WHERE earlier.organization_id = d.organization_id AND earlier.telegram_user_id = d.telegram_user_id
          AND earlier.id < d.id AND earlier.status IN ('pending', 'sending'))
    ORDER BY d.id LIMIT 20 FOR UPDATE OF d SKIP LOCKED
  ) UPDATE telegram_caregiver_lesson_deliveries d
    SET status = 'sending', attempts = attempts + 1, lease_until = CURRENT_TIMESTAMP + INTERVAL '3 minutes'
    FROM candidates c WHERE d.id = c.id RETURNING d.*`);
  let cursor = 0;
  async function deliver() {
    while (cursor < rows.length) {
      const item = rows[cursor++];
      // Recheck current access immediately before sending, including /stop and phone changes.
      const {rows:[account]}=await db.query(`SELECT DISTINCT a.bot_token,a.chat_id,a.language
        FROM telegram_caregiver_lesson_accounts a WHERE a.organization_id=$1 AND a.telegram_user_id=$2
          AND a.client_id=$3 AND a.phone=$4 LIMIT 1`,[item.organization_id,item.telegram_user_id,item.client_id,item.phone]);
      if (!account || item.attempts > MAX_ATTEMPTS) {
        await db.query(`UPDATE telegram_caregiver_lesson_deliveries
          SET status = $2, lease_until = NULL WHERE id = $1 AND attempts = $3`,
        [item.id, account ? "failed" : "skipped", item.attempts]);
        continue;
      }
      try {
        await send({ ...account, message: formatCaregiverLessonNotification({...item,language:account.language}) });
      } catch (error) {
        const permanent = [400, 401, 403].includes(Number(error.telegramCode));
        const delay = Math.max(Math.min(3600, 5 * 2 ** item.attempts), Math.min(86400, error.retryAfter || 0));
        await db.query(`UPDATE telegram_caregiver_lesson_deliveries
          SET status = $2, lease_until = NULL, available_at = CURRENT_TIMESTAMP + $3 * INTERVAL '1 second'
          WHERE id = $1 AND attempts = $4`,
        [item.id, permanent || item.attempts >= MAX_ATTEMPTS ? "failed" : "pending", delay, item.attempts]);
        continue;
      }
      await db.query(`UPDATE telegram_caregiver_lesson_deliveries
        SET status = 'sent', sent_at = CURRENT_TIMESTAMP, lease_until = NULL
        WHERE id = $1 AND attempts = $2`, [item.id, item.attempts]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, rows.length) }, () => deliver()));
  return rows.length;
}

export function startCaregiverLessonNotificationWorker({ logger = null } = {}) {
  let running = null;
  let stopped = false;
  function tick() {
    if (running || stopped) return;
    running = runCaregiverLessonNotificationSweep().catch((error) => {
      // Older installations can start before this optional migration is applied.
      if (error.code !== "42P01") logger?.error?.({ code: error.code || "delivery_error" }, "Caregiver lesson Telegram notification sweep failed");
    }).finally(() => { running = null; });
  }
  const timer = setInterval(tick, 3000);
  timer.unref?.();
  tick();
  return async () => { stopped = true; clearInterval(timer); await running; };
}
