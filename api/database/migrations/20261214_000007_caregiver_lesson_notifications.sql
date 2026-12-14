CREATE INDEX idx_sessions_caregiver_notification_phone
  ON telegram_bot_sessions(organization_id,telegram_notification_phone(contacts->>'caregiver')) WHERE contacts ? 'caregiver';
CREATE VIEW telegram_caregiver_lesson_accounts AS
SELECT s.organization_id,s.telegram_user_id,s.chat_id,s.language,c.phone_digits AS phone,cc.client_id,b.bot_token
FROM telegram_bot_sessions s
JOIN caregivers c ON c.organization_id=s.organization_id AND c.is_active
  AND c.phone_digits=telegram_notification_phone(s.contacts->>'caregiver')
JOIN caregiver_clients cc ON cc.organization_id=c.organization_id AND cc.caregiver_id=c.id
JOIN organizations o ON o.id=s.organization_id AND o.is_active
JOIN telegram_bot_settings b ON b.organization_id=s.organization_id AND b.is_active AND NULLIF(TRIM(b.bot_token),'') IS NOT NULL
WHERE s.contacts ? 'caregiver' AND s.chat_id=s.telegram_user_id AND COALESCE(s.view->>'stopped','false')<>'true';
CREATE TABLE telegram_caregiver_lesson_deliveries (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL,
  telegram_user_id BIGINT NOT NULL,
  phone TEXT NOT NULL,
  client_id INTEGER NOT NULL,
  operation_id UUID NOT NULL,
  group_key TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('created','deleted')),
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','skipped','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(organization_id,operation_id,group_key,telegram_user_id),
  FOREIGN KEY(organization_id,telegram_user_id) REFERENCES telegram_bot_sessions(organization_id,telegram_user_id) ON DELETE CASCADE
);
CREATE INDEX idx_caregiver_lesson_delivery_pending ON telegram_caregiver_lesson_deliveries(available_at,id) WHERE status IN ('pending','sending');
CREATE INDEX idx_caregiver_lesson_delivery_account ON telegram_caregiver_lesson_deliveries(organization_id,telegram_user_id,id) WHERE status IN ('pending','sending');
