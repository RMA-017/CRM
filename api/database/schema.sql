CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE OR REPLACE FUNCTION is_smallint_array_within_bounds(
  arr SMALLINT[],
  min_value INTEGER,
  max_value INTEGER
)
RETURNS BOOLEAN
LANGUAGE SQL
IMMUTABLE
RETURNS NULL ON NULL INPUT
AS $$
  SELECT COALESCE(bool_and(v BETWEEN min_value AND max_value), FALSE)
  FROM unnest(arr) AS v;
$$;

CREATE TABLE organizations (
  id SERIAL PRIMARY KEY,
  code VARCHAR(64) NOT NULL UNIQUE,
  name VARCHAR(128) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE role_options (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  label VARCHAR(64) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_role_options_org_id UNIQUE (organization_id, id)
);

CREATE TABLE permissions (
  id SERIAL PRIMARY KEY,
  code VARCHAR(64) NOT NULL UNIQUE,
  label VARCHAR(96) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE role_permissions (
  role_id INTEGER NOT NULL REFERENCES role_options(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE position_options (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  label VARCHAR(96) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_position_options_org_id UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX uq_role_options_org_label_ci
  ON role_options (COALESCE(organization_id, 0), LOWER(label));

CREATE UNIQUE INDEX uq_position_options_org_label_ci
  ON position_options (COALESCE(organization_id, 0), LOWER(label));

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  username VARCHAR(64) NOT NULL UNIQUE,
  email VARCHAR(64) DEFAULT NULL,
  full_name VARCHAR(64) NOT NULL,
  birthday DATE,
  password_hash VARCHAR(255) NOT NULL,
  phone_number VARCHAR(15),
  position_id INTEGER,
  role_id INTEGER NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_platform_admin BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_users_position_org
    FOREIGN KEY (organization_id, position_id)
    REFERENCES position_options(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_users_role_org
    FOREIGN KEY (organization_id, role_id)
    REFERENCES role_options(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX users_username_unique_ci ON users (LOWER(username));
CREATE UNIQUE INDEX users_email_unique_ci ON users (LOWER(email)) WHERE email IS NOT NULL;
CREATE INDEX idx_users_organization_created_at ON users (organization_id, created_at DESC);

CREATE TABLE clients (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
  first_name VARCHAR(64) NOT NULL,
  last_name VARCHAR(64) NOT NULL,
  middle_name VARCHAR(64),
  birthday DATE NOT NULL,
  gender VARCHAR(16),
  phone_number VARCHAR(15),
  tg_mail VARCHAR(96),
  tg_chat_id BIGINT,
  is_vip BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  note VARCHAR(255),
  UNIQUE (organization_id, id),
  CONSTRAINT chk_clients_gender CHECK (gender IS NULL OR gender IN ('male', 'female'))
);

SELECT setval(
  pg_get_serial_sequence('clients', 'id'),
  GREATEST(COALESCE((SELECT MAX(id) FROM clients), 999), 999),
  true
);

CREATE INDEX idx_clients_organization_created_at ON clients (organization_id, created_at DESC);
CREATE INDEX idx_clients_organization_name ON clients (organization_id, last_name, first_name);
CREATE UNIQUE INDEX uq_clients_org_person_name_ci
  ON clients (
    organization_id,
    LOWER(TRIM(first_name)),
    LOWER(TRIM(last_name)),
    LOWER(TRIM(COALESCE(middle_name, '')))
  );
CREATE INDEX idx_clients_org_first_name_prefix
  ON clients (organization_id, LOWER(first_name) text_pattern_ops);
CREATE INDEX idx_clients_org_last_name_prefix
  ON clients (organization_id, LOWER(last_name) text_pattern_ops);
CREATE INDEX idx_clients_org_middle_name_prefix
  ON clients (organization_id, LOWER(middle_name) text_pattern_ops);
CREATE INDEX idx_clients_org_phone_prefix
  ON clients (organization_id, phone_number text_pattern_ops);

CREATE TABLE client_medical_history_entries (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,
  entry_date DATE NOT NULL,
  condition_name VARCHAR(160) NOT NULL,
  symptoms TEXT,
  diagnosis TEXT,
  treatment_plan TEXT,
  note TEXT,
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_client_medical_history_entries_client_org
    FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_client_medical_history_entries_org_client_entry
  ON client_medical_history_entries (organization_id, client_id, entry_date DESC, id DESC);

CREATE INDEX idx_client_medical_history_entries_org_author_entry
  ON client_medical_history_entries (organization_id, author_user_id, entry_date DESC, id DESC);

CREATE TABLE site_content_items (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  section_key VARCHAR(32) NOT NULL
    CHECK (section_key IN ('kids', 'blog', 'team', 'partners')),
  image_data TEXT NOT NULL,
  author VARCHAR(128),
  author_uz VARCHAR(128),
  author_ru VARCHAR(128),
  name VARCHAR(128),
  name_uz VARCHAR(128),
  name_ru VARCHAR(128),
  role VARCHAR(128),
  role_uz VARCHAR(128),
  role_ru VARCHAR(128),
  description TEXT NOT NULL,
  description_uz TEXT,
  description_ru TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (section_key = 'kids' AND author IS NOT NULL AND name IS NULL)
    OR
    (section_key IN ('blog', 'team', 'partners') AND name IS NOT NULL)
  )
);

CREATE INDEX idx_site_content_items_public
  ON site_content_items (section_key, is_active, sort_order ASC, created_at DESC, id DESC);

CREATE INDEX idx_site_content_items_org_section
  ON site_content_items (organization_id, section_key, sort_order ASC, created_at DESC, id DESC);

CREATE TABLE vip_client_attendance (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,
  attendance_date DATE NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'absent'
    CHECK (status IN ('present', 'absent')),
  arrived_at TIMESTAMP,
  left_at TIMESTAMP,
  note VARCHAR(255),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_vip_client_attendance_client_org
    FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE CASCADE,
  UNIQUE (organization_id, client_id, attendance_date),
  CHECK (
    (status = 'present' AND arrived_at IS NOT NULL)
    OR
    (status = 'absent' AND arrived_at IS NULL AND left_at IS NULL)
  ),
  CHECK (left_at IS NULL OR arrived_at IS NULL OR left_at >= arrived_at)
);

CREATE INDEX idx_vip_client_attendance_org_date_client
  ON vip_client_attendance (organization_id, attendance_date, client_id);

CREATE TABLE vip_class_teacher_assignments (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  class_name VARCHAR(64) NOT NULL,
  teacher_user_id INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_vip_class_teacher_assignments_teacher_org
    FOREIGN KEY (organization_id, teacher_user_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT uq_vip_class_teacher_assignments_class_org
    UNIQUE (organization_id, class_name),
  CONSTRAINT uq_vip_class_teacher_assignments_org_id
    UNIQUE (organization_id, id)
);

CREATE INDEX idx_vip_class_teacher_assignments_org_class
  ON vip_class_teacher_assignments (organization_id, class_name, id);

CREATE INDEX idx_vip_class_teacher_assignments_org_teacher
  ON vip_class_teacher_assignments (organization_id, teacher_user_id);

CREATE TABLE vip_class_teacher_assignment_history (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  class_assignment_id BIGINT,
  class_name VARCHAR(64) NOT NULL,
  teacher_user_id INTEGER,
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_vip_class_teacher_assignment_history_class_org
    FOREIGN KEY (organization_id, class_assignment_id)
    REFERENCES vip_class_teacher_assignments(organization_id, id) ON DELETE SET NULL,
  CONSTRAINT fk_vip_class_teacher_assignment_history_teacher_org
    FOREIGN KEY (organization_id, teacher_user_id)
    REFERENCES users(organization_id, id) ON DELETE SET NULL
);

CREATE INDEX idx_vip_class_teacher_assignment_history_org_assignment_changed
  ON vip_class_teacher_assignment_history (organization_id, class_assignment_id, changed_at DESC, id DESC);

CREATE INDEX idx_vip_class_teacher_assignment_history_org_class_changed
  ON vip_class_teacher_assignment_history (organization_id, class_name, changed_at DESC, id DESC);

CREATE TABLE vip_client_tutor_assignments (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,
  class_assignment_id BIGINT NOT NULL,
  tutor_user_id INTEGER NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_vip_client_tutor_assignments_client_org
    FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_vip_client_tutor_assignments_class_org
    FOREIGN KEY (organization_id, class_assignment_id)
    REFERENCES vip_class_teacher_assignments(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_vip_client_tutor_assignments_tutor_org
    FOREIGN KEY (organization_id, tutor_user_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT uq_vip_client_tutor_assignments_client_org
    UNIQUE (organization_id, client_id)
);

CREATE INDEX idx_vip_client_tutor_assignments_org_class
  ON vip_client_tutor_assignments (organization_id, class_assignment_id, client_id);

CREATE INDEX idx_vip_client_tutor_assignments_org_tutor
  ON vip_client_tutor_assignments (organization_id, tutor_user_id, client_id);

CREATE TABLE vip_client_tutor_assignment_history (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,
  class_assignment_id BIGINT,
  tutor_user_id INTEGER NOT NULL,
  assigned_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_vip_client_tutor_assignment_history_client_org
    FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_vip_client_tutor_assignment_history_class_org
    FOREIGN KEY (organization_id, class_assignment_id)
    REFERENCES vip_class_teacher_assignments(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_vip_client_tutor_assignment_history_tutor_org
    FOREIGN KEY (organization_id, tutor_user_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX idx_vip_client_tutor_assignment_history_org_client_changed
  ON vip_client_tutor_assignment_history (organization_id, client_id, changed_at DESC, id DESC);

CREATE INDEX idx_vip_client_tutor_assignment_history_org_class_changed
  ON vip_client_tutor_assignment_history (organization_id, class_assignment_id, changed_at DESC, id DESC);

CREATE TABLE vip_class_daily_routines (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  class_assignment_id BIGINT NOT NULL,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  activity_type VARCHAR(16) NOT NULL CHECK (activity_type IN ('lesson', 'breakfast', 'lunch', 'afternoon-snack', 'sleep', 'other')),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  specialist_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  mandatory_exercises VARCHAR(500),
  note VARCHAR(255),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_vip_class_daily_routines_class_org
    FOREIGN KEY (organization_id, class_assignment_id)
    REFERENCES vip_class_teacher_assignments(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT uq_vip_class_daily_routines_exact_slot
    UNIQUE (organization_id, class_assignment_id, day_of_week, start_time, end_time, activity_type),
  CONSTRAINT ex_vip_class_daily_routines_no_overlap
    EXCLUDE USING gist (
      organization_id WITH =,
      class_assignment_id WITH =,
      day_of_week WITH =,
      tsrange(DATE '2000-01-01' + start_time, DATE '2000-01-01' + end_time, '[)') WITH &&
    ),
  CHECK (start_time < end_time)
);

CREATE INDEX idx_vip_class_daily_routines_org_class_day_time
  ON vip_class_daily_routines (organization_id, class_assignment_id, day_of_week, start_time, id);

CREATE INDEX idx_vip_class_daily_routines_org_specialist_day_time
  ON vip_class_daily_routines (organization_id, specialist_user_id, day_of_week, start_time, id);

CREATE INDEX idx_vip_class_daily_routines_org_day_time
  ON vip_class_daily_routines (organization_id, day_of_week, start_time, id);

CREATE TABLE appointment_settings (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  slot_interval_minutes INTEGER NOT NULL CHECK (slot_interval_minutes > 0),
  slot_sub_divisions SMALLINT NOT NULL DEFAULT 1 CHECK (slot_sub_divisions >= 1 AND slot_sub_divisions <= 60),
  appointment_duration_minutes INTEGER NOT NULL DEFAULT 30 CHECK (appointment_duration_minutes > 0),
  appointment_duration_options_minutes SMALLINT[] NOT NULL DEFAULT ARRAY[30],
  no_show_threshold INTEGER NOT NULL DEFAULT 1 CHECK (no_show_threshold >= 1),
  reminder_hours INTEGER NOT NULL DEFAULT 24 CHECK (reminder_hours >= 1),
  history_lock_days INTEGER NOT NULL DEFAULT 10 CHECK (history_lock_days >= 0 AND history_lock_days <= 3650),
  slot_cell_height_px INTEGER NOT NULL DEFAULT 18 CHECK (slot_cell_height_px >= 12 AND slot_cell_height_px <= 72),
  outbox_retention_days INTEGER NOT NULL DEFAULT 30 CHECK (outbox_retention_days >= 0 AND outbox_retention_days <= 3650),
  user_notifications_retention_days INTEGER NOT NULL DEFAULT 0 CHECK (user_notifications_retention_days >= 0 AND user_notifications_retention_days <= 3650),
  reminder_channels TEXT[] NOT NULL DEFAULT ARRAY['sms','email','telegram'],
  visible_week_days SMALLINT[] NOT NULL DEFAULT ARRAY[1,2,3,4,5,6],
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    array_length(visible_week_days, 1) >= 1
    AND visible_week_days <@ ARRAY[1,2,3,4,5,6,7]::SMALLINT[]
  ),
  CHECK (
    array_length(appointment_duration_options_minutes, 1) >= 1
  ),
  CHECK (
    is_smallint_array_within_bounds(appointment_duration_options_minutes, 1, 1440)
  ),
  CHECK (
    array_length(reminder_channels, 1) >= 1
    AND reminder_channels <@ ARRAY['sms','email','telegram']::TEXT[]
  )
);

CREATE TABLE appointment_working_hours (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id INTEGER,
  rule_scope VARCHAR(16) NOT NULL DEFAULT 'weekly'
    CHECK (rule_scope IN ('weekly', 'exception')),
  day_of_week SMALLINT CHECK (day_of_week BETWEEN 1 AND 7),
  work_date DATE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  start_time TIME,
  end_time TIME,
  reason VARCHAR(120),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_working_hours_user_org
    FOREIGN KEY (organization_id, user_id)
    REFERENCES users(organization_id, id) ON DELETE CASCADE,
  CHECK (
    (rule_scope = 'weekly' AND day_of_week IS NOT NULL AND work_date IS NULL)
    OR
    (rule_scope = 'exception' AND work_date IS NOT NULL AND day_of_week IS NULL)
  ),
  CHECK (
    (start_time IS NULL AND end_time IS NULL)
    OR
    (start_time IS NOT NULL AND end_time IS NOT NULL AND start_time < end_time)
  )
);

CREATE INDEX idx_appointment_working_hours_org
  ON appointment_working_hours (organization_id);

CREATE INDEX idx_appointment_working_hours_org_scope_user_day_date
  ON appointment_working_hours (organization_id, rule_scope, user_id, day_of_week, work_date);

CREATE UNIQUE INDEX uq_appointment_working_hours_default_weekly
  ON appointment_working_hours (organization_id, day_of_week)
  WHERE rule_scope = 'weekly' AND user_id IS NULL;

CREATE UNIQUE INDEX uq_appointment_working_hours_user_weekly
  ON appointment_working_hours (organization_id, user_id, day_of_week)
  WHERE rule_scope = 'weekly' AND user_id IS NOT NULL;

CREATE UNIQUE INDEX uq_appointment_working_hours_default_exception
  ON appointment_working_hours (organization_id, work_date)
  WHERE rule_scope = 'exception' AND user_id IS NULL;

CREATE UNIQUE INDEX uq_appointment_working_hours_user_exception
  ON appointment_working_hours (organization_id, user_id, work_date)
  WHERE rule_scope = 'exception' AND user_id IS NOT NULL;

CREATE TABLE appointment_breaks (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  specialist_id INTEGER NOT NULL,
  day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 1 AND 7),
  break_type VARCHAR(24) NOT NULL DEFAULT 'lunch'
    CHECK (break_type IN ('lunch', 'meeting', 'training', 'other')),
  title VARCHAR(120),
  note VARCHAR(255),
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (start_time < end_time),
  CONSTRAINT fk_appointment_breaks_specialist_org
    FOREIGN KEY (organization_id, specialist_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT ex_appointment_breaks_no_overlap
    EXCLUDE USING gist (
      organization_id WITH =,
      specialist_id WITH =,
      day_of_week WITH =,
      tsrange(DATE '2000-01-01' + start_time, DATE '2000-01-01' + end_time, '[)') WITH &&
    )
    WHERE (is_active)
);

CREATE INDEX idx_appointment_breaks_specialist_week
  ON appointment_breaks (organization_id, specialist_id, day_of_week, is_active, start_time);

CREATE INDEX idx_appointment_breaks_org_day
  ON appointment_breaks (organization_id, day_of_week)
  WHERE is_active = TRUE;

CREATE UNIQUE INDEX uq_appointment_breaks_exact_slot
  ON appointment_breaks (organization_id, specialist_id, day_of_week, start_time, end_time, break_type);

CREATE TABLE service_catalog (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  position_id INTEGER NOT NULL,
  name VARCHAR(128) NOT NULL,
  price_uzs INTEGER NOT NULL DEFAULT 0 CHECK (price_uzs >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_service_catalog_org_id UNIQUE (organization_id, id),
  CONSTRAINT fk_service_catalog_position_org
    FOREIGN KEY (organization_id, position_id)
    REFERENCES position_options(organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX uq_service_catalog_org_name
  ON service_catalog (organization_id, LOWER(TRIM(name)));

CREATE INDEX idx_service_catalog_org_active_position
  ON service_catalog (organization_id, is_active, position_id, name);

CREATE TABLE finance_payment_methods (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name VARCHAR(96) NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_finance_payment_methods_org_id UNIQUE (organization_id, id)
);

CREATE UNIQUE INDEX uq_finance_payment_methods_org_name
  ON finance_payment_methods (organization_id, LOWER(TRIM(name)));

CREATE INDEX idx_finance_payment_methods_org_active_sort
  ON finance_payment_methods (organization_id, is_active, sort_order, name);

CREATE TABLE appointment_schedules (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  specialist_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  appointment_date DATE NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
  service_id INTEGER,
  service_name VARCHAR(128) NOT NULL,
  service_price_uzs INTEGER NOT NULL DEFAULT 0 CHECK (service_price_uzs >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'pending',
  note VARCHAR(255),
  repeat_group_key UUID,
  repeat_type VARCHAR(16) NOT NULL DEFAULT 'none',
  repeat_until_date DATE,
  repeat_days SMALLINT[],
  repeat_anchor_date DATE,
  is_repeat_root BOOLEAN NOT NULL DEFAULT FALSE,
  is_auto_rolling_repeat BOOLEAN NOT NULL DEFAULT FALSE,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_appointment_schedules_specialist_org
    FOREIGN KEY (organization_id, specialist_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_appointment_schedules_client_org
    FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_appointment_schedules_service_org
    FOREIGN KEY (organization_id, service_id)
    REFERENCES service_catalog(organization_id, id) ON DELETE RESTRICT,
  CHECK (start_time < end_time),
  CHECK (duration_minutes = ((EXTRACT(EPOCH FROM (end_time - start_time)) / 60)::integer)),
  CHECK (status IN ('pending', 'confirmed', 'cancelled', 'no-show')),
  CHECK (repeat_type IN ('none', 'weekly')),
  CHECK (
    (repeat_type = 'none'
      AND repeat_group_key IS NULL
      AND repeat_until_date IS NULL
      AND repeat_days IS NULL
      AND repeat_anchor_date IS NULL
      AND is_repeat_root = FALSE)
    OR
    (repeat_type = 'weekly'
      AND repeat_group_key IS NOT NULL
      AND repeat_until_date IS NOT NULL
      AND repeat_days IS NOT NULL
      AND repeat_anchor_date IS NOT NULL
      AND array_length(repeat_days, 1) >= 1
      AND repeat_days <@ ARRAY[1,2,3,4,5,6,7]::SMALLINT[]
      AND repeat_anchor_date <= repeat_until_date)
  ),
  CONSTRAINT ex_appointment_schedules_active_overlap
    EXCLUDE USING gist (
      organization_id WITH =,
      specialist_id WITH =,
      tsrange(appointment_date + start_time, appointment_date + end_time, '[)') WITH &&
    )
    WHERE (status IN ('pending', 'confirmed')),
  CONSTRAINT ex_appointment_schedules_active_client_overlap
    EXCLUDE USING gist (
      organization_id WITH =,
      client_id WITH =,
      tsrange(appointment_date + start_time, appointment_date + end_time, '[)') WITH &&
    )
    WHERE (status IN ('pending', 'confirmed'))
);

CREATE INDEX idx_appointment_schedules_org_specialist_date_time
  ON appointment_schedules (organization_id, specialist_id, appointment_date, start_time);

CREATE INDEX idx_appointment_schedules_org_date_specialist
  ON appointment_schedules (organization_id, appointment_date, specialist_id);

CREATE INDEX idx_appointment_schedules_org_created_at
  ON appointment_schedules (organization_id, created_at DESC);

CREATE INDEX idx_appointment_schedules_org_client_date
  ON appointment_schedules (organization_id, client_id, appointment_date DESC);

CREATE INDEX idx_appointment_schedules_org_client_no_show
  ON appointment_schedules (organization_id, client_id)
  WHERE status = 'no-show';

CREATE INDEX idx_appointment_schedules_org_repeat_group_date
  ON appointment_schedules (organization_id, repeat_group_key, appointment_date);

CREATE UNIQUE INDEX uq_appointment_schedules_repeat_group_root
  ON appointment_schedules (organization_id, repeat_group_key)
  WHERE repeat_group_key IS NOT NULL
    AND is_repeat_root = TRUE;

CREATE TABLE finance_tickets (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ticket_number INTEGER NOT NULL,
  ticket_date DATE NOT NULL DEFAULT CURRENT_DATE,
  source VARCHAR(24) NOT NULL DEFAULT 'manual',
  appointment_schedule_id INTEGER REFERENCES appointment_schedules(id) ON DELETE RESTRICT,
  client_id INTEGER NOT NULL,
  specialist_id INTEGER,
  service_id INTEGER,
  service_name VARCHAR(128) NOT NULL,
  amount_uzs INTEGER NOT NULL DEFAULT 0 CHECK (amount_uzs >= 0),
  subtotal_uzs INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_uzs >= 0),
  discount_uzs INTEGER NOT NULL DEFAULT 0 CHECK (discount_uzs >= 0),
  total_uzs INTEGER NOT NULL DEFAULT 0 CHECK (total_uzs >= 0),
  status VARCHAR(24) NOT NULL DEFAULT 'issued',
  note VARCHAR(255),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_finance_tickets_org_id UNIQUE (organization_id, id),
  CONSTRAINT uq_finance_tickets_org_number UNIQUE (organization_id, ticket_number),
  CONSTRAINT fk_finance_tickets_client_org
    FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_tickets_specialist_org
    FOREIGN KEY (organization_id, specialist_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_tickets_service_org
    FOREIGN KEY (organization_id, service_id)
    REFERENCES service_catalog(organization_id, id) ON DELETE RESTRICT,
  CHECK (source IN ('appointment', 'manual')),
  CHECK (status IN ('issued', 'paid', 'unpaid', 'voided')),
  CHECK (ticket_number >= 10000 AND ticket_number <= 99999),
  CHECK (total_uzs = GREATEST(subtotal_uzs - discount_uzs, 0)),
  CHECK (
    (source = 'appointment' AND appointment_schedule_id IS NOT NULL)
    OR
    (source = 'manual')
  )
);

CREATE TABLE finance_ticket_counters (
  organization_id INTEGER PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  next_ticket_number INTEGER NOT NULL DEFAULT 10000 CHECK (next_ticket_number >= 10000 AND next_ticket_number <= 100000)
);

CREATE UNIQUE INDEX uq_finance_tickets_org_appointment
  ON finance_tickets (organization_id, appointment_schedule_id)
  WHERE appointment_schedule_id IS NOT NULL AND status <> 'voided';

CREATE INDEX idx_finance_tickets_org_status_created
  ON finance_tickets (organization_id, status, created_at DESC);

CREATE INDEX idx_finance_tickets_org_client_created
  ON finance_tickets (organization_id, client_id, created_at DESC);

CREATE TABLE finance_ticket_items (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL,
  line_number INTEGER NOT NULL DEFAULT 1 CHECK (line_number >= 1),
  specialist_id INTEGER,
  service_id INTEGER,
  service_name VARCHAR(128) NOT NULL,
  price_uzs INTEGER NOT NULL CHECK (price_uzs >= 0),
  discount_type VARCHAR(16) NOT NULL DEFAULT 'amount',
  discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  discount_uzs INTEGER NOT NULL DEFAULT 0 CHECK (discount_uzs >= 0),
  final_amount_uzs INTEGER NOT NULL CHECK (final_amount_uzs >= 0),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_finance_ticket_items_ticket_org
    FOREIGN KEY (organization_id, ticket_id)
    REFERENCES finance_tickets(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_finance_ticket_items_specialist_org
    FOREIGN KEY (organization_id, specialist_id)
    REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_ticket_items_service_org
    FOREIGN KEY (organization_id, service_id)
    REFERENCES service_catalog(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, ticket_id, line_number),
  CHECK (discount_type IN ('amount', 'percent')),
  CHECK (discount_type <> 'percent' OR discount_value <= 100),
  CHECK (discount_uzs <= price_uzs),
  CHECK (final_amount_uzs = GREATEST(price_uzs - discount_uzs, 0))
);

CREATE INDEX idx_finance_ticket_items_org_ticket
  ON finance_ticket_items (organization_id, ticket_id, line_number);

CREATE TABLE finance_ticket_payments (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL,
  payment_method_id INTEGER,
  amount_uzs INTEGER NOT NULL CHECK (amount_uzs > 0),
  paid_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note VARCHAR(255),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_finance_ticket_payments_ticket_org
    FOREIGN KEY (organization_id, ticket_id)
    REFERENCES finance_tickets(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_ticket_payments_method_org
    FOREIGN KEY (organization_id, payment_method_id)
    REFERENCES finance_payment_methods(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT uq_finance_ticket_payments_org_id UNIQUE (organization_id, id)
);

CREATE INDEX idx_finance_ticket_payments_org_paid
  ON finance_ticket_payments (organization_id, paid_at DESC);

CREATE TABLE finance_ticket_history (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  ticket_id BIGINT NOT NULL,
  action VARCHAR(32) NOT NULL,
  from_status VARCHAR(24),
  to_status VARCHAR(24),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_finance_ticket_history_ticket_org
    FOREIGN KEY (organization_id, ticket_id)
    REFERENCES finance_tickets(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_finance_ticket_history_org_ticket
  ON finance_ticket_history (organization_id, ticket_id, changed_at DESC);

CREATE TABLE finance_cash_sessions (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  cashier_user_id INTEGER NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'open',
  opening_balance_uzs INTEGER NOT NULL DEFAULT 0 CHECK (opening_balance_uzs >= 0),
  closing_balance_uzs INTEGER,
  expected_balance_uzs INTEGER,
  opened_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at TIMESTAMP,
  note VARCHAR(255),
  close_note VARCHAR(255),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  closed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT uq_finance_cash_sessions_org_id UNIQUE (organization_id, id),
  CONSTRAINT fk_finance_cash_sessions_cashier_user
    FOREIGN KEY (cashier_user_id)
    REFERENCES users(id) ON DELETE RESTRICT,
  CHECK (status IN ('open', 'closed')),
  CHECK (
    (status = 'open' AND closed_at IS NULL)
    OR
    (status = 'closed' AND closed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX uq_finance_cash_sessions_org_cashier_open
  ON finance_cash_sessions (organization_id, cashier_user_id)
  WHERE status = 'open';

CREATE INDEX idx_finance_cash_sessions_org_opened
  ON finance_cash_sessions (organization_id, opened_at DESC);

CREATE TABLE finance_transactions (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  cash_session_id BIGINT NOT NULL,
  transaction_type VARCHAR(32) NOT NULL,
  direction VARCHAR(8) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'posted',
  client_id INTEGER,
  ticket_id BIGINT,
  ticket_payment_id BIGINT,
  payment_method_id INTEGER,
  amount_uzs INTEGER NOT NULL CHECK (amount_uzs > 0),
  transaction_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  note VARCHAR(255),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  voided_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  voided_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_finance_transactions_session_org
    FOREIGN KEY (organization_id, cash_session_id)
    REFERENCES finance_cash_sessions(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_transactions_client_org
    FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_transactions_ticket_org
    FOREIGN KEY (organization_id, ticket_id)
    REFERENCES finance_tickets(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_transactions_ticket_payment_org
    FOREIGN KEY (organization_id, ticket_payment_id)
    REFERENCES finance_ticket_payments(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT fk_finance_transactions_method_org
    FOREIGN KEY (organization_id, payment_method_id)
    REFERENCES finance_payment_methods(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT chk_finance_transactions_type
    CHECK (transaction_type IN ('ticket_payment', 'deposit_in', 'deposit_out', 'deposit_ticket_payment', 'deposit_ticket_refund', 'refund', 'correction')),
  CONSTRAINT chk_finance_transactions_direction
    CHECK (direction IN ('in', 'out', 'transfer')),
  CHECK (status IN ('posted', 'voided')),
  CHECK (
    (status = 'posted' AND voided_at IS NULL)
    OR
    (status = 'voided' AND voided_at IS NOT NULL)
  )
);

CREATE INDEX idx_finance_transactions_org_date
  ON finance_transactions (organization_id, transaction_at DESC);

CREATE INDEX idx_finance_transactions_org_session
  ON finance_transactions (organization_id, cash_session_id, transaction_at DESC);

CREATE TABLE finance_google_sheets_exports (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  export_year SMALLINT NOT NULL CHECK (export_year BETWEEN 2000 AND 2100),
  spreadsheet_id VARCHAR(128) NOT NULL,
  spreadsheet_url TEXT NOT NULL,
  last_exported_at TIMESTAMP,
  last_exported_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  last_export_status VARCHAR(16) NOT NULL DEFAULT 'success',
  last_export_error TEXT,
  last_export_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, export_year),
  CHECK (last_export_status IN ('success', 'failed'))
);

CREATE INDEX idx_finance_google_sheets_exports_updated
  ON finance_google_sheets_exports (organization_id, updated_at DESC);

CREATE INDEX idx_finance_transactions_org_client
  ON finance_transactions (organization_id, client_id, transaction_at DESC);

CREATE INDEX idx_finance_transactions_org_method
  ON finance_transactions (organization_id, payment_method_id, transaction_at DESC);

CREATE TABLE telegram_bot_settings (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL UNIQUE REFERENCES organizations(id) ON DELETE CASCADE,
  bot_token TEXT,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  webhook_secret VARCHAR(64) NOT NULL DEFAULT md5(random()::text || clock_timestamp()::text),
  webhook_url TEXT,
  default_language VARCHAR(2) NOT NULL DEFAULT 'ru' CHECK (default_language IN ('uz', 'ru')),
  cancel_lock_minutes INTEGER NOT NULL DEFAULT 60 CHECK (cancel_lock_minutes >= 0 AND cancel_lock_minutes <= 10080),
  reminder_24h_hours INTEGER NOT NULL DEFAULT 24 CHECK (reminder_24h_hours >= 0 AND reminder_24h_hours <= 168),
  reminder_2h_hours INTEGER NOT NULL DEFAULT 2 CHECK (reminder_2h_hours >= 0 AND reminder_2h_hours <= 168),
  reminder_24h_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  reminder_2h_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  manager_notification_permission_codes TEXT[] NOT NULL DEFAULT ARRAY['appointments.notifications.receive'],
  templates JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (bot_token IS NULL OR LENGTH(TRIM(bot_token)) >= 20),
  CHECK (array_length(manager_notification_permission_codes, 1) >= 1)
);

CREATE INDEX idx_telegram_bot_settings_active
  ON telegram_bot_settings (is_active, organization_id);

CREATE TABLE telegram_parent_accounts (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  telegram_user_id BIGINT NOT NULL,
  chat_id BIGINT NOT NULL,
  phone_number VARCHAR(15) NOT NULL,
  phone_digits VARCHAR(15) NOT NULL,
  language VARCHAR(2) NOT NULL DEFAULT 'ru' CHECK (language IN ('uz', 'ru')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, telegram_user_id),
  UNIQUE (organization_id, chat_id),
  CHECK (LENGTH(TRIM(phone_digits)) BETWEEN 7 AND 15)
);

CREATE INDEX idx_telegram_parent_accounts_org_phone
  ON telegram_parent_accounts (organization_id, phone_digits)
  WHERE is_active = TRUE;

CREATE TABLE appointment_parent_responses (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  appointment_schedule_id INTEGER NOT NULL REFERENCES appointment_schedules(id) ON DELETE CASCADE,
  parent_account_id BIGINT NOT NULL REFERENCES telegram_parent_accounts(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  response_status VARCHAR(16) NOT NULL CHECK (response_status IN ('coming', 'not_coming')),
  reason VARCHAR(255),
  responded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, appointment_schedule_id, parent_account_id)
);

CREATE INDEX idx_appointment_parent_responses_org_schedule
  ON appointment_parent_responses (organization_id, appointment_schedule_id, responded_at DESC);

CREATE TABLE telegram_parent_messages (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  parent_account_id BIGINT NOT NULL REFERENCES telegram_parent_accounts(id) ON DELETE CASCADE,
  appointment_schedule_id INTEGER REFERENCES appointment_schedules(id) ON DELETE SET NULL,
  event_type VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  dedupe_key VARCHAR(160),
  sent_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (LENGTH(TRIM(event_type)) > 0),
  CHECK (LENGTH(TRIM(message)) > 0),
  UNIQUE (organization_id, parent_account_id, dedupe_key)
);

CREATE INDEX idx_telegram_parent_messages_parent_sent
  ON telegram_parent_messages (organization_id, parent_account_id, sent_at DESC, id DESC);

CREATE TABLE telegram_parent_pending_actions (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  parent_account_id BIGINT NOT NULL REFERENCES telegram_parent_accounts(id) ON DELETE CASCADE,
  action_type VARCHAR(32) NOT NULL CHECK (action_type IN ('cancel_reason')),
  appointment_schedule_id INTEGER NOT NULL REFERENCES appointment_schedules(id) ON DELETE CASCADE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, parent_account_id, action_type)
);

CREATE INDEX idx_telegram_parent_pending_actions_expiry
  ON telegram_parent_pending_actions (expires_at);

CREATE TABLE crm_leads (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  full_name VARCHAR(180) NOT NULL,
  phone_number VARCHAR(20) NOT NULL,
  phone_digits VARCHAR(15) NOT NULL,
  source VARCHAR(32) NOT NULL CHECK (source IN ('website', 'telegram')),
  status VARCHAR(24) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'converted', 'lost')),
  note TEXT,
  telegram_user_id BIGINT,
  telegram_chat_id BIGINT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (LENGTH(TRIM(full_name)) > 0),
  CHECK (LENGTH(TRIM(phone_digits)) BETWEEN 7 AND 15),
  UNIQUE (organization_id, phone_digits)
);

CREATE INDEX idx_crm_leads_org_status_updated
  ON crm_leads (organization_id, status, updated_at DESC, id DESC);

CREATE INDEX idx_crm_leads_org_source_updated
  ON crm_leads (organization_id, source, updated_at DESC, id DESC);

CREATE TABLE user_notifications (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  source_user_id INTEGER,
  event_type VARCHAR(64) NOT NULL,
  message VARCHAR(255) NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  read_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_user_notifications_user_org
    FOREIGN KEY (organization_id, user_id)
    REFERENCES users(organization_id, id) ON DELETE CASCADE,
  CONSTRAINT fk_user_notifications_source_user_org
    FOREIGN KEY (organization_id, source_user_id)
    REFERENCES users(organization_id, id) ON DELETE SET NULL,
  CHECK (LENGTH(TRIM(event_type)) > 0),
  CHECK (LENGTH(TRIM(message)) > 0)
);

CREATE INDEX idx_user_notifications_org_user_created
  ON user_notifications (organization_id, user_id, created_at DESC);

CREATE INDEX idx_user_notifications_org_user_unread
  ON user_notifications (organization_id, user_id, created_at DESC)
  WHERE is_read = FALSE;

CREATE TABLE outbox_events (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  event_type VARCHAR(64) NOT NULL,
  aggregate_type VARCHAR(64) NOT NULL,
  aggregate_id VARCHAR(64),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0 AND retry_count <= 1000),
  max_retries INTEGER NOT NULL DEFAULT 5 CHECK (max_retries >= 0 AND max_retries <= 100),
  next_retry_at TIMESTAMP,
  error_message TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at TIMESTAMP,
  CHECK (LENGTH(TRIM(event_type)) > 0),
  CHECK (LENGTH(TRIM(aggregate_type)) > 0)
);

CREATE INDEX idx_outbox_events_pending_created
  ON outbox_events (status, created_at ASC);

CREATE INDEX idx_outbox_events_pending_retry
  ON outbox_events (status, next_retry_at ASC, created_at ASC)
  WHERE status = 'pending';

CREATE INDEX idx_outbox_events_org_created
  ON outbox_events (organization_id, created_at DESC);

CREATE TABLE appointment_status_history (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  appointment_schedule_id INTEGER NOT NULL,
  event_type VARCHAR(24) NOT NULL DEFAULT 'updated'
    CHECK (event_type IN ('created', 'updated', 'status-changed', 'deleted')),
  previous_status VARCHAR(24),
  next_status VARCHAR(24),
  changed_fields TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  changed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (appointment_schedule_id > 0),
  CHECK (previous_status IS NULL OR previous_status IN ('pending', 'confirmed', 'cancelled', 'no-show')),
  CHECK (next_status IS NULL OR next_status IN ('pending', 'confirmed', 'cancelled', 'no-show'))
);

CREATE INDEX idx_appointment_status_history_org_schedule_changed
  ON appointment_status_history (organization_id, appointment_schedule_id, changed_at DESC, id DESC);

CREATE INDEX idx_appointment_status_history_org_changed
  ON appointment_status_history (organization_id, changed_at DESC, id DESC);

CREATE TABLE appointment_breaks_work_history (
  id           BIGSERIAL    PRIMARY KEY,
  organization_id INTEGER    NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  entity_type  VARCHAR(16)  NOT NULL CHECK (entity_type IN ('breaks', 'work_schedule')),
  entity_id    INTEGER      NOT NULL,
  changed_by   INTEGER      REFERENCES users(id) ON DELETE SET NULL,
  changed_at   TIMESTAMPTZ  NOT NULL DEFAULT CURRENT_TIMESTAMP,
  snapshot     JSONB        NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX idx_abwh_lookup
  ON appointment_breaks_work_history (organization_id, entity_type, entity_id, changed_at DESC, id DESC);

CREATE TABLE caregivers (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  full_name VARCHAR(255) NOT NULL CHECK (length(trim(full_name)) > 0),
  phone_number VARCHAR(16) NOT NULL,
  phone_digits VARCHAR(15) NOT NULL CHECK (phone_digits ~ '^[0-9]{7,15}$'),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (organization_id, phone_digits),
  UNIQUE (organization_id, id)
);

CREATE TABLE caregiver_clients (
  organization_id INTEGER NOT NULL,
  caregiver_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  PRIMARY KEY (organization_id, caregiver_id, client_id),
  FOREIGN KEY (organization_id, caregiver_id)
    REFERENCES caregivers(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, client_id)
    REFERENCES clients(organization_id, id) ON DELETE CASCADE
);

CREATE INDEX idx_caregiver_clients_client ON caregiver_clients (organization_id, client_id);

-- Enrollment is independent of current caregiver links, so unassigned children remain visible.
CREATE TABLE internal_lesson_clients (
  organization_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  PRIMARY KEY (organization_id, client_id),
  FOREIGN KEY (organization_id, client_id) REFERENCES clients(organization_id, id) ON DELETE CASCADE
);

INSERT INTO internal_lesson_clients (organization_id, client_id)
SELECT DISTINCT organization_id, client_id FROM caregiver_clients;

CREATE TABLE internal_lessons (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL,
  specialist_id INTEGER NOT NULL,
  week_days SMALLINT[] NOT NULL,
  FOREIGN KEY (organization_id, client_id) REFERENCES internal_lesson_clients(organization_id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, specialist_id) REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  CHECK (cardinality(week_days) BETWEEN 1 AND 7 AND week_days <@ ARRAY[1,2,3,4,5,6,7]::SMALLINT[])
);

CREATE INDEX idx_internal_lessons_client ON internal_lessons (organization_id, client_id, id);
CREATE INDEX idx_internal_lessons_specialist ON internal_lessons (organization_id, specialist_id, id);

INSERT INTO permissions (code, label, sort_order, is_active) VALUES
  ('appointments.internal-lessons.read', 'Read Internal Lessons', 61, TRUE),
  ('appointments.internal-lessons.create', 'Create Internal Lessons', 62, TRUE),
  ('appointments.internal-lessons.update', 'Update Internal Lessons', 63, TRUE),
  ('appointments.internal-lessons.delete', 'Delete Internal Lessons', 64, TRUE)
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, sort_order = EXCLUDED.sort_order, is_active = TRUE;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM role_options r CROSS JOIN permissions p
WHERE r.is_admin = TRUE AND r.is_active = TRUE AND p.code LIKE 'appointments.internal-lessons.%'
ON CONFLICT (role_id, permission_id) DO NOTHING;

CREATE TABLE telegram_bot_sessions (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  telegram_user_id BIGINT NOT NULL,
  chat_id BIGINT NOT NULL,
  language VARCHAR(2) NOT NULL DEFAULT 'ru' CHECK (language IN ('uz', 'ru')),
  active_role VARCHAR(16) CHECK (active_role IN ('parent', 'caregiver', 'specialist')),
  awaiting_role VARCHAR(16) CHECK (awaiting_role IN ('parent', 'caregiver', 'specialist')),
  contacts JSONB NOT NULL DEFAULT '{}'::jsonb,
  view JSONB NOT NULL DEFAULT '{}'::jsonb,
  ui_message_id BIGINT,
  contact_prompt_id BIGINT,
  keyboard_cleared BOOLEAN NOT NULL DEFAULT FALSE,
  last_update_id BIGINT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (organization_id, telegram_user_id),
  UNIQUE (organization_id, chat_id)
);

CREATE TABLE internal_lesson_completions (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  lesson_id INTEGER REFERENCES internal_lessons(id) ON DELETE SET NULL,
  client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  specialist_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source_lesson_id INTEGER NOT NULL,
  source_client_id INTEGER NOT NULL,
  source_specialist_id INTEGER NOT NULL,
  schedule_date DATE NOT NULL,
  client_name VARCHAR(255) NOT NULL,
  specialist_name VARCHAR(255) NOT NULL,
  position_name VARCHAR(255) NOT NULL DEFAULT '',
  completed BOOLEAN NOT NULL DEFAULT FALSE,
  version INTEGER NOT NULL DEFAULT 0,
  UNIQUE (organization_id, source_lesson_id, source_client_id, source_specialist_id, schedule_date),
  UNIQUE (organization_id, id)
);

CREATE TABLE internal_lesson_journal_events (
  id BIGSERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  completion_id BIGINT NOT NULL,
  completed BOOLEAN NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  actor_telegram_id BIGINT,
  actor_name VARCHAR(255) NOT NULL DEFAULT '',
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id, completion_id) REFERENCES internal_lesson_completions(organization_id, id) ON DELETE CASCADE,
  UNIQUE (completion_id, version)
);

CREATE INDEX idx_internal_lesson_journal_org_recorded ON internal_lesson_journal_events (organization_id, recorded_at DESC, id DESC);

INSERT INTO permissions (code, label, sort_order, is_active) VALUES
  ('appointments.internal-journal.read', 'Read Internal Lesson Journal', 65, TRUE),
  ('appointments.internal-journal.update', 'Correct Internal Lesson Journal', 66, TRUE)
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, sort_order = EXCLUDED.sort_order, is_active = TRUE;

INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM role_options r CROSS JOIN permissions p
WHERE r.is_admin = TRUE AND r.is_active = TRUE AND p.code IN ('appointments.internal-journal.read', 'appointments.internal-journal.update')
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- Journal corrections do not change the immutable lesson occurrence used by the bot.
ALTER TABLE internal_lesson_completions
  ADD COLUMN journal_date DATE,
  ADD COLUMN journal_client_id INTEGER REFERENCES clients(id) ON DELETE SET NULL,
  ADD COLUMN journal_specialist_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN journal_client_name VARCHAR(255),
  ADD COLUMN journal_specialist_name VARCHAR(255),
  ADD COLUMN journal_position_name VARCHAR(255);

ALTER TABLE internal_lesson_clients ADD COLUMN caregiver_name VARCHAR(255) NOT NULL DEFAULT '';

-- Use the same phone normalization and specialist access rules as the bot.
CREATE FUNCTION telegram_notification_phone(value TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN digits LIKE '00%' THEN SUBSTRING(digits FROM 3)
    WHEN LENGTH(digits) = 9 THEN '998' || digits
    WHEN LENGTH(digits) = 10 THEN '7' || digits
    WHEN LENGTH(digits) = 11 AND digits LIKE '8%' THEN '7' || SUBSTRING(digits FROM 2)
    ELSE digits END
  FROM (SELECT regexp_replace(COALESCE(value, ''), '\D', '', 'g') AS digits) p
$$;

CREATE INDEX idx_users_telegram_notification_phone
  ON users (organization_id, telegram_notification_phone(phone_number));
CREATE INDEX idx_sessions_specialist_notification_phone
  ON telegram_bot_sessions (organization_id, telegram_notification_phone(contacts->>'specialist'))
  WHERE contacts ? 'specialist';

CREATE VIEW telegram_specialist_notification_accounts AS
WITH specialists AS NOT MATERIALIZED (
  SELECT u.organization_id, u.id, telegram_notification_phone(u.phone_number) AS phone
  FROM users u JOIN role_options r ON r.id = u.role_id AND r.organization_id = u.organization_id
  LEFT JOIN position_options p ON p.id = u.position_id AND p.organization_id = u.organization_id
  WHERE COALESCE(u.is_active, TRUE) AND r.is_active
    AND LOWER(CONCAT_WS(' ', r.label, p.label)) LIKE ANY
      (ARRAY['%specialist%', '%spetsialist%', '%mutaxassis%', '%специалист%'])
)
SELECT s.organization_id, s.telegram_user_id, s.chat_id, u.id AS user_id, u.phone, b.bot_token, s.language
FROM telegram_bot_sessions s
JOIN specialists u ON u.organization_id = s.organization_id
  AND u.phone = telegram_notification_phone(s.contacts->>'specialist') AND u.phone <> ''
JOIN organizations o ON o.id = s.organization_id AND o.is_active
JOIN telegram_bot_settings b ON b.organization_id = s.organization_id AND b.is_active
  AND NULLIF(TRIM(b.bot_token), '') IS NOT NULL
WHERE s.contacts ? 'specialist' AND s.chat_id = s.telegram_user_id
  AND COALESCE(s.view->>'stopped', 'false') <> 'true'
  AND NOT EXISTS (SELECT 1 FROM specialists other WHERE other.organization_id = u.organization_id
    AND other.phone = u.phone AND other.id <> u.id);

CREATE TABLE telegram_specialist_notification_deliveries (
  id BIGSERIAL PRIMARY KEY,
  notification_id BIGINT NOT NULL REFERENCES user_notifications(id) ON DELETE CASCADE,
  organization_id INTEGER NOT NULL,
  telegram_user_id BIGINT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'sent', 'skipped', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  lease_until TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (notification_id, telegram_user_id),
  FOREIGN KEY (organization_id, telegram_user_id)
    REFERENCES telegram_bot_sessions(organization_id, telegram_user_id) ON DELETE CASCADE
);
CREATE INDEX idx_specialist_notification_delivery_pending
  ON telegram_specialist_notification_deliveries (available_at, id) WHERE status IN ('pending', 'sending');

CREATE FUNCTION enqueue_telegram_specialist_notification() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO telegram_specialist_notification_deliveries
    (notification_id, organization_id, telegram_user_id, phone)
  SELECT NEW.id, NEW.organization_id, a.telegram_user_id, a.phone
  FROM telegram_specialist_notification_accounts a
  WHERE a.organization_id = NEW.organization_id AND a.user_id = NEW.user_id
  ON CONFLICT (notification_id, telegram_user_id) DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER enqueue_telegram_specialist_notification
  AFTER INSERT ON user_notifications FOR EACH ROW
  EXECUTE FUNCTION enqueue_telegram_specialist_notification();

ALTER TABLE internal_lessons ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
CREATE FUNCTION advance_internal_lesson_revision() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  NEW.revision = OLD.revision + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER advance_internal_lesson_revision BEFORE UPDATE ON internal_lessons
  FOR EACH ROW EXECUTE FUNCTION advance_internal_lesson_revision();


-- Dated internal school lessons and protected completion history.
ALTER TABLE internal_lessons
  ADD COLUMN starts_on DATE NOT NULL DEFAULT date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date,
  ADD COLUMN ends_on DATE,
  ADD COLUMN generated_until DATE;

CREATE TABLE internal_lesson_occurrences (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  series_id INTEGER REFERENCES internal_lessons(id) ON DELETE SET NULL,
  source_lesson_id INTEGER NOT NULL,
  client_id INTEGER NOT NULL,
  specialist_id INTEGER NOT NULL,
  schedule_date DATE NOT NULL,
  client_name TEXT NOT NULL,
  specialist_name TEXT NOT NULL,
  position_name TEXT NOT NULL DEFAULT '',
  removed BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 1,
  FOREIGN KEY (organization_id, client_id) REFERENCES clients(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, specialist_id) REFERENCES users(organization_id, id) ON DELETE RESTRICT,
  UNIQUE (organization_id, source_lesson_id, schedule_date)
);
CREATE INDEX idx_internal_occurrences_client_date ON internal_lesson_occurrences(organization_id, client_id, schedule_date);
CREATE INDEX idx_internal_occurrences_specialist_date ON internal_lesson_occurrences(organization_id, specialist_id, schedule_date);
ALTER TABLE internal_lesson_completions ADD COLUMN occurrence_id INTEGER REFERENCES internal_lesson_occurrences(id) ON DELETE SET NULL;
CREATE INDEX idx_internal_completion_occurrence ON internal_lesson_completions(organization_id, occurrence_id);

CREATE FUNCTION materialize_internal_lesson_calendar(org INTEGER, through_date DATE) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  -- Already materialized weeks need no organization-wide write lock.
  IF NOT EXISTS (SELECT 1 FROM internal_lessons l WHERE l.organization_id = org
    AND l.starts_on <= through_date
    AND GREATEST(l.starts_on, COALESCE(l.generated_until + 1, l.starts_on)) <= LEAST(through_date, COALESCE(l.ends_on, through_date)))
    THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('caregiver-roster:' || org::text, 0));
  INSERT INTO internal_lesson_occurrences
    (organization_id, series_id, source_lesson_id, client_id, specialist_id, schedule_date, client_name, specialist_name, position_name)
  SELECT l.organization_id, l.id, l.id, l.client_id, l.specialist_id, day::date,
    concat_ws(' ', c.first_name, c.last_name, c.middle_name), COALESCE(NULLIF(TRIM(u.full_name), ''), u.username), COALESCE(p.label, '')
  FROM internal_lessons l
  JOIN clients c ON c.organization_id = l.organization_id AND c.id = l.client_id
  JOIN users u ON u.organization_id = l.organization_id AND u.id = l.specialist_id
  LEFT JOIN position_options p ON p.id = u.position_id AND p.organization_id = u.organization_id
  CROSS JOIN LATERAL generate_series(GREATEST(l.starts_on, COALESCE(l.generated_until + 1, l.starts_on)),
    LEAST(through_date, COALESCE(l.ends_on, through_date)), interval '1 day') day
  WHERE l.organization_id = org AND EXTRACT(ISODOW FROM day)::smallint = ANY(l.week_days)
  ON CONFLICT (organization_id, source_lesson_id, schedule_date) DO NOTHING;
  UPDATE internal_lessons SET generated_until = GREATEST(COALESCE(generated_until, starts_on - 1), through_date)
  WHERE organization_id = org AND (generated_until IS NULL OR generated_until < through_date);
END;
$$;

-- Establish the current week, without inventing earlier pending schedules.
SELECT materialize_internal_lesson_calendar(id,
  date_trunc('week', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date + 6) FROM organizations;
UPDATE internal_lesson_completions j SET occurrence_id = o.id
FROM internal_lesson_occurrences o WHERE o.organization_id = j.organization_id
  AND o.source_lesson_id = j.source_lesson_id AND o.client_id = j.source_client_id
  AND o.specialist_id = j.source_specialist_id AND o.schedule_date = j.schedule_date;

CREATE FUNCTION protect_completed_internal_occurrence() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Preserve the existing client deletion cascade; the journal keeps its snapshots.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM clients c
    WHERE c.organization_id = OLD.organization_id AND c.id = OLD.client_id) THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.client_id, NEW.specialist_id, NEW.schedule_date, NEW.removed,
      NEW.client_name, NEW.specialist_name, NEW.position_name, NEW.source_lesson_id)
    IS NOT DISTINCT FROM (OLD.client_id, OLD.specialist_id, OLD.schedule_date, OLD.removed,
      OLD.client_name, OLD.specialist_name, OLD.position_name, OLD.source_lesson_id) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id = OLD.organization_id
    AND j.source_lesson_id = OLD.source_lesson_id AND j.source_client_id = OLD.client_id
    AND j.source_specialist_id = OLD.specialist_id AND j.schedule_date = OLD.schedule_date AND j.completed) THEN
    RAISE EXCEPTION 'LESSON_COMPLETED' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_completed_internal_occurrence BEFORE UPDATE OR DELETE ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION protect_completed_internal_occurrence();

ALTER TABLE internal_lessons ALTER COLUMN starts_on SET DEFAULT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date;
-- Older clients cannot rewrite or remove the recurring rule behind dated history.
CREATE FUNCTION protect_internal_calendar_rule() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.client_id,NEW.specialist_id,NEW.week_days) IS DISTINCT FROM (OLD.client_id,OLD.specialist_id,OLD.week_days)
      THEN RAISE EXCEPTION 'CALENDAR_REQUIRED' USING ERRCODE = 'P0001'; END IF;
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM internal_lesson_clients e WHERE e.organization_id = OLD.organization_id AND e.client_id = OLD.client_id)
    AND EXISTS (SELECT 1 FROM internal_lesson_occurrences o WHERE o.organization_id = OLD.organization_id AND o.series_id = OLD.id)
    THEN RAISE EXCEPTION 'CALENDAR_REQUIRED' USING ERRCODE = 'P0001'; END IF;
  RETURN OLD;
END;
$$;
CREATE TRIGGER protect_internal_calendar_rule BEFORE UPDATE OR DELETE ON internal_lessons
  FOR EACH ROW EXECUTE FUNCTION protect_internal_calendar_rule();


-- Organization-wide weekly school lesson norms.
CREATE TABLE internal_lesson_norms (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  position_id INTEGER NOT NULL REFERENCES position_options(id) ON DELETE CASCADE,
  weekly_limit INTEGER NOT NULL CHECK (weekly_limit BETWEEN 1 AND 1000),
  PRIMARY KEY (organization_id, position_id)
);

ALTER TABLE internal_lesson_occurrences ADD COLUMN position_id INTEGER REFERENCES position_options(id) ON DELETE SET NULL;
CREATE SEQUENCE internal_lesson_norm_order;
ALTER TABLE internal_lessons ADD COLUMN norm_created_order BIGINT;
UPDATE internal_lessons SET norm_created_order=id;
SELECT setval('internal_lesson_norm_order',GREATEST(COALESCE((SELECT MAX(id) FROM internal_lessons),0),
  COALESCE((SELECT MAX(source_lesson_id) FROM internal_lesson_occurrences),0),1));
ALTER TABLE internal_lessons ALTER COLUMN norm_created_order SET DEFAULT nextval('internal_lesson_norm_order');
ALTER TABLE internal_lessons ALTER COLUMN norm_created_order SET NOT NULL;
ALTER TABLE internal_lesson_occurrences ADD COLUMN norm_added_order BIGINT;
UPDATE internal_lesson_occurrences SET norm_added_order=source_lesson_id;
ALTER TABLE internal_lesson_occurrences ALTER COLUMN norm_added_order SET NOT NULL;
UPDATE internal_lesson_occurrences o SET position_id = u.position_id
  FROM users u WHERE u.organization_id = o.organization_id AND u.id = o.specialist_id;
CREATE INDEX idx_internal_occurrence_norms ON internal_lesson_occurrences(organization_id, schedule_date, client_id, position_id) WHERE NOT removed;

CREATE FUNCTION set_internal_occurrence_position() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id = NEW.organization_id AND u.id = NEW.specialist_id;
    SELECT l.norm_created_order INTO NEW.norm_added_order FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
    NEW.norm_added_order := COALESCE(NEW.norm_added_order,nextval('internal_lesson_norm_order'));
  ELSIF NEW.specialist_id IS DISTINCT FROM OLD.specialist_id OR NEW.position_name IS DISTINCT FROM OLD.position_name THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id = NEW.organization_id AND u.id = NEW.specialist_id;
    IF NEW.position_id IS DISTINCT FROM OLD.position_id THEN NEW.norm_added_order := nextval('internal_lesson_norm_order'); END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER set_internal_occurrence_position BEFORE INSERT OR UPDATE ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION set_internal_occurrence_position();

INSERT INTO permissions(code,label,sort_order,is_active) VALUES
  ('appointments.lesson-norms.read','Read Lesson Norms',67,TRUE),
  ('appointments.lesson-norms.update','Manage Lesson Norms',68,TRUE)
ON CONFLICT(code) DO UPDATE SET label=EXCLUDED.label,sort_order=EXCLUDED.sort_order,is_active=TRUE;
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM role_options r CROSS JOIN permissions p
WHERE r.is_admin AND r.is_active AND p.code IN ('appointments.lesson-norms.read','appointments.lesson-norms.update')
ON CONFLICT(role_id,permission_id) DO NOTHING;

CREATE FUNCTION sync_internal_lesson_specialist_position() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  UPDATE internal_lesson_occurrences o
  SET position_id = NEW.position_id,
      position_name = COALESCE((SELECT p.label FROM position_options p
        WHERE p.organization_id = NEW.organization_id AND p.id = NEW.position_id), '')
  WHERE o.organization_id = NEW.organization_id AND o.specialist_id = NEW.id
    AND o.schedule_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
    AND NOT o.removed AND o.position_id IS DISTINCT FROM NEW.position_id
    AND NOT EXISTS (SELECT 1 FROM internal_lesson_completions j
      WHERE j.organization_id=o.organization_id AND j.source_lesson_id=o.source_lesson_id
        AND j.source_client_id=o.client_id AND j.source_specialist_id=o.specialist_id
        AND j.schedule_date=o.schedule_date AND j.completed);
  RETURN NEW;
END;
$$;
CREATE TRIGGER sync_internal_lesson_specialist_position AFTER UPDATE OF position_id ON users
  FOR EACH ROW WHEN (OLD.position_id IS DISTINCT FROM NEW.position_id)
  EXECUTE FUNCTION sync_internal_lesson_specialist_position();

-- Repair already materialized pending lessons after earlier staff edits.
UPDATE internal_lesson_occurrences o
SET position_id=u.position_id, position_name=COALESCE(p.label,'')
FROM users u LEFT JOIN position_options p ON p.organization_id=u.organization_id AND p.id=u.position_id
WHERE o.organization_id=u.organization_id AND o.specialist_id=u.id
  AND o.schedule_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Tashkent')::date
  AND NOT o.removed AND o.position_id IS DISTINCT FROM u.position_id
  AND NOT EXISTS (SELECT 1 FROM internal_lesson_completions j
    WHERE j.organization_id=o.organization_id AND j.source_lesson_id=o.source_lesson_id
      AND j.source_client_id=o.client_id AND j.source_specialist_id=o.specialist_id
      AND j.schedule_date=o.schedule_date AND j.completed);

-- Existing lessons intentionally keep a null service until staff assigns one.
ALTER TABLE internal_lessons ADD COLUMN service_id INTEGER;
ALTER TABLE internal_lessons ADD CONSTRAINT fk_internal_lesson_service
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT;
ALTER TABLE internal_lesson_occurrences ADD COLUMN service_id INTEGER;
ALTER TABLE internal_lesson_occurrences ADD COLUMN service_name TEXT NOT NULL DEFAULT '';
ALTER TABLE internal_lesson_occurrences ADD CONSTRAINT fk_internal_occurrence_service
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT;
CREATE TABLE internal_lesson_service_norms (
  organization_id INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  service_id INTEGER NOT NULL,
  weekly_limit INTEGER NOT NULL CHECK (weekly_limit BETWEEN 1 AND 1000),
  PRIMARY KEY (organization_id,service_id),
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_internal_occurrence_service_norms
  ON internal_lesson_occurrences(organization_id,schedule_date,client_id,service_id)
  WHERE NOT removed AND service_id IS NOT NULL;

-- Position is display metadata; changing it no longer changes norm ordering.
CREATE OR REPLACE FUNCTION set_internal_occurrence_position() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id=NEW.organization_id AND u.id=NEW.specialist_id;
    SELECT l.norm_created_order INTO NEW.norm_added_order FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
    NEW.norm_added_order:=COALESCE(NEW.norm_added_order,nextval('internal_lesson_norm_order'));
  ELSIF NEW.specialist_id IS DISTINCT FROM OLD.specialist_id OR NEW.position_name IS DISTINCT FROM OLD.position_name THEN
    SELECT u.position_id INTO NEW.position_id FROM users u WHERE u.organization_id=NEW.organization_id AND u.id=NEW.specialist_id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE FUNCTION set_internal_occurrence_service() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.service_id IS NULL THEN
      SELECT l.service_id INTO NEW.service_id FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
    END IF;
    SELECT COALESCE(s.name,'') INTO NEW.service_name FROM service_catalog s WHERE s.organization_id=NEW.organization_id AND s.id=NEW.service_id;
    NEW.service_name:=COALESCE(NEW.service_name,'');
  ELSIF NEW.service_id IS DISTINCT FROM OLD.service_id THEN
    SELECT COALESCE(s.name,'') INTO NEW.service_name FROM service_catalog s WHERE s.organization_id=NEW.organization_id AND s.id=NEW.service_id;
    NEW.service_name:=COALESCE(NEW.service_name,'');
    NEW.norm_added_order:=nextval('internal_lesson_norm_order');
  END IF;
  RETURN NEW;
END;
$$;
-- Run before the completed-lesson guard so service changes are protected too.
CREATE TRIGGER a_set_internal_occurrence_service BEFORE INSERT OR UPDATE ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION set_internal_occurrence_service();

CREATE OR REPLACE FUNCTION protect_completed_internal_occurrence() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  -- Preserve the existing client deletion cascade; the journal keeps its snapshots.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM clients c
    WHERE c.organization_id = OLD.organization_id AND c.id = OLD.client_id) THEN RETURN OLD; END IF;
  IF TG_OP = 'UPDATE' AND (NEW.client_id, NEW.specialist_id, NEW.schedule_date, NEW.removed,
      NEW.client_name, NEW.specialist_name, NEW.position_name, NEW.source_lesson_id, NEW.service_id, NEW.service_name)
    IS NOT DISTINCT FROM (OLD.client_id, OLD.specialist_id, OLD.schedule_date, OLD.removed,
      OLD.client_name, OLD.specialist_name, OLD.position_name, OLD.source_lesson_id, OLD.service_id, OLD.service_name) THEN
    RETURN NEW;
  END IF;
  IF EXISTS (SELECT 1 FROM internal_lesson_completions j WHERE j.organization_id = OLD.organization_id
    AND j.source_lesson_id = OLD.source_lesson_id AND j.source_client_id = OLD.client_id
    AND j.source_specialist_id = OLD.specialist_id AND j.schedule_date = OLD.schedule_date AND j.completed) THEN
    RAISE EXCEPTION 'LESSON_COMPLETED' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  NEW.revision := OLD.revision + 1;
  RETURN NEW;
END;
$$;

-- Journal service snapshots survive rule edits, deactivation and roster removal.
ALTER TABLE internal_lesson_completions ADD COLUMN service_id INTEGER;
ALTER TABLE internal_lesson_completions ADD COLUMN service_name TEXT NOT NULL DEFAULT '';
ALTER TABLE internal_lesson_completions ADD CONSTRAINT fk_internal_completion_service
  FOREIGN KEY (organization_id,service_id) REFERENCES service_catalog(organization_id,id) ON DELETE RESTRICT;
UPDATE internal_lesson_completions j SET service_id=o.service_id,service_name=o.service_name
FROM internal_lesson_occurrences o
WHERE o.organization_id=j.organization_id AND o.id=j.occurrence_id
  AND o.source_lesson_id=j.source_lesson_id AND o.client_id=j.source_client_id
  AND o.specialist_id=j.source_specialist_id AND o.schedule_date=j.schedule_date
  AND o.service_id IS NOT NULL;
CREATE INDEX idx_internal_journal_service_date
  ON internal_lesson_completions(organization_id,service_id,(COALESCE(journal_date,schedule_date))) WHERE completed;

-- Keep one logical lesson group across week-only overrides and subsequent schedule versions.
ALTER TABLE internal_lessons ADD COLUMN group_id INTEGER;
UPDATE internal_lessons SET group_id=id;
ALTER TABLE internal_lessons ALTER COLUMN group_id SET NOT NULL;
CREATE FUNCTION set_internal_lesson_group() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN NEW.group_id:=COALESCE(NEW.group_id,NEW.id); RETURN NEW; END;
$$;
CREATE TRIGGER set_internal_lesson_group BEFORE INSERT ON internal_lessons FOR EACH ROW EXECUTE FUNCTION set_internal_lesson_group();
ALTER TABLE internal_lesson_occurrences ADD COLUMN group_id INTEGER;
UPDATE internal_lesson_occurrences o SET group_id=COALESCE(l.group_id,o.source_lesson_id)
FROM (SELECT id,group_id FROM internal_lessons) l WHERE l.id=o.series_id;
UPDATE internal_lesson_occurrences SET group_id=source_lesson_id WHERE group_id IS NULL;
ALTER TABLE internal_lesson_occurrences ALTER COLUMN group_id SET NOT NULL;
CREATE FUNCTION set_internal_occurrence_group() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  SELECT l.group_id INTO NEW.group_id FROM internal_lessons l WHERE l.organization_id=NEW.organization_id AND l.id=NEW.series_id;
  NEW.group_id:=COALESCE(NEW.group_id,NEW.source_lesson_id); RETURN NEW;
END;
$$;
CREATE TRIGGER a_set_internal_occurrence_group BEFORE INSERT ON internal_lesson_occurrences
  FOR EACH ROW EXECUTE FUNCTION set_internal_occurrence_group();
CREATE INDEX idx_internal_rule_group ON internal_lessons(organization_id,group_id,starts_on);
CREATE INDEX idx_internal_occurrence_group_date ON internal_lesson_occurrences(organization_id,group_id,schedule_date) WHERE NOT removed;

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

-- Exclude finished historical versions from recurring calendar generation scans.
CREATE INDEX idx_internal_rules_to_generate ON internal_lessons(organization_id,starts_on)
  WHERE ends_on IS NULL OR generated_until IS NULL OR generated_until < ends_on;

CREATE OR REPLACE FUNCTION materialize_internal_lesson_calendar(org INTEGER, through_date DATE) RETURNS VOID LANGUAGE plpgsql AS $$
BEGIN
  -- Already materialized weeks need no organization-wide write lock.
  IF NOT EXISTS (SELECT 1 FROM internal_lessons l WHERE l.organization_id = org
    AND (l.ends_on IS NULL OR l.generated_until IS NULL OR l.generated_until < l.ends_on)
    AND l.starts_on <= through_date
    AND GREATEST(l.starts_on, COALESCE(l.generated_until + 1, l.starts_on)) <= LEAST(through_date, COALESCE(l.ends_on, through_date)))
    THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('caregiver-roster:' || org::text, 0));
  INSERT INTO internal_lesson_occurrences
    (organization_id, series_id, source_lesson_id, client_id, specialist_id, schedule_date, client_name, specialist_name, position_name)
  SELECT l.organization_id, l.id, l.id, l.client_id, l.specialist_id, day::date,
    concat_ws(' ', c.first_name, c.last_name, c.middle_name), COALESCE(NULLIF(TRIM(u.full_name), ''), u.username), COALESCE(p.label, '')
  FROM internal_lessons l
  JOIN clients c ON c.organization_id = l.organization_id AND c.id = l.client_id
  JOIN users u ON u.organization_id = l.organization_id AND u.id = l.specialist_id
  LEFT JOIN position_options p ON p.id = u.position_id AND p.organization_id = u.organization_id
  CROSS JOIN LATERAL generate_series(GREATEST(l.starts_on, COALESCE(l.generated_until + 1, l.starts_on)),
    LEAST(through_date, COALESCE(l.ends_on, through_date)), interval '1 day') day
  WHERE l.organization_id = org AND (l.ends_on IS NULL OR l.generated_until IS NULL OR l.generated_until < l.ends_on) AND l.starts_on <= through_date AND EXTRACT(ISODOW FROM day)::smallint = ANY(l.week_days)
  ON CONFLICT (organization_id, source_lesson_id, schedule_date) DO NOTHING;
  UPDATE internal_lessons SET generated_until = GREATEST(COALESCE(generated_until, starts_on - 1), LEAST(through_date,COALESCE(ends_on,through_date)))
  WHERE organization_id = org AND starts_on <= through_date
    AND (ends_on IS NULL OR generated_until IS NULL OR generated_until < ends_on)
    AND LEAST(through_date,COALESCE(ends_on,through_date)) >= starts_on
    AND (generated_until IS NULL OR generated_until < LEAST(through_date,COALESCE(ends_on,through_date)));
END;
$$;

-- Default journal view and period exports filter by the effective lesson date.
CREATE INDEX idx_internal_journal_active_date
  ON internal_lesson_completions(organization_id,(COALESCE(journal_date,schedule_date)) DESC,id DESC) WHERE completed;
