-- ClaimDesk schema. All domain timestamps are IST strings with no timezone
-- suffix, stored verbatim so reset restores the seed byte-for-byte.

CREATE TABLE policies (
  policy_no              text PRIMARY KEY,
  holder_first_name      text NOT NULL,
  city                   text NOT NULL,
  vehicle_make_model     text NOT NULL,
  vehicle_reg_no         text NOT NULL,
  first_registration_date date NOT NULL,
  idv_inr                integer NOT NULL,
  start_date             date NOT NULL,
  end_date               date NOT NULL,
  zero_dep_addon         boolean NOT NULL,
  ncb_percent            integer NOT NULL,
  base_od_premium_inr    integer NOT NULL
);

CREATE TABLE garages (
  garage_id  text PRIMARY KEY,
  name       text NOT NULL,
  city       text NOT NULL,
  network    boolean NOT NULL
);

CREATE TABLE claims (
  claim_id             text PRIMARY KEY,
  policy_no            text NOT NULL REFERENCES policies (policy_no),
  claim_type           text NOT NULL CHECK (claim_type IN ('accident', 'theft', 'flood', 'glass')),
  incident_date        date NOT NULL,
  reported_at          text NOT NULL,
  garage_id            text NOT NULL REFERENCES garages (garage_id),
  description          text NOT NULL DEFAULT '',
  declarations         jsonb NOT NULL,
  status               text NOT NULL,
  status_updated_at    text NOT NULL,
  reminders_sent       integer NOT NULL DEFAULT 0,
  last_reminder_at     text,
  approved_amount_inr  integer,
  -- Level 2 engine output, cached on the row for queue filtering and detail views
  estimated_payable_inr integer,
  flags                jsonb NOT NULL DEFAULT '[]',
  missing_documents    jsonb NOT NULL DEFAULT '[]',
  triage_rule         text,
  triage_reason       text,
  created_at          text NOT NULL
);

CREATE TABLE claim_documents (
  claim_id  text NOT NULL REFERENCES claims (claim_id) ON DELETE CASCADE,
  doc_type  text NOT NULL,
  PRIMARY KEY (claim_id, doc_type)
);

CREATE TABLE claim_estimate_lines (
  claim_id   text NOT NULL REFERENCES claims (claim_id) ON DELETE CASCADE,
  line_no    integer NOT NULL,
  item       text NOT NULL,
  part_type  text NOT NULL,
  amount_inr integer NOT NULL,
  PRIMARY KEY (claim_id, line_no)
);

-- Audit trail: every state change or note on a claim, customer and ops side.
CREATE TABLE claim_history (
  id          bigserial PRIMARY KEY,
  claim_id    text NOT NULL REFERENCES claims (claim_id) ON DELETE CASCADE,
  occurred_at text NOT NULL,
  actor       text NOT NULL CHECK (actor IN ('CUSTOMER', 'OPS', 'SYSTEM', 'ENGINE')),
  action      text NOT NULL,
  from_status text,
  to_status   text,
  note        text,
  details     jsonb
);

-- Notification outbox (B4). Cleared on reset.
CREATE TABLE notifications (
  id         bigserial PRIMARY KEY,
  claim_id   text NOT NULL REFERENCES claims (claim_id) ON DELETE CASCADE,
  recipient  text NOT NULL CHECK (recipient IN ('CUSTOMER', 'OPS_LEAD')),
  template   text NOT NULL CHECK (template IN
             ('ACK', 'DOCS_MISSING', 'APPROVED', 'NCB_ADVISORY', 'REMINDER', 'AUTO_CLOSED', 'SLA_BREACH')),
  message    text NOT NULL,
  created_at text NOT NULL,
  meta       jsonb
);

CREATE INDEX claims_status_idx ON claims (status);
CREATE INDEX claims_policy_idx ON claims (policy_no);
CREATE INDEX claims_status_updated_idx ON claims (status_updated_at);
CREATE INDEX history_claim_idx ON claim_history (claim_id);
CREATE INDEX notifications_claim_idx ON notifications (claim_id);
