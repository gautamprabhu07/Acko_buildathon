-- V2 orchestration: garage assessment, evidence uploads, document requests, demo sessions.
ALTER TABLE claims ALTER COLUMN garage_id DROP NOT NULL;
ALTER TABLE claims ADD COLUMN intake_version integer NOT NULL DEFAULT 1;
ALTER TABLE claims ADD COLUMN assessment_state text;
ALTER TABLE claims ADD COLUMN engine_status text;
ALTER TABLE claims ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE claims ADD COLUMN idempotency_key text;
CREATE UNIQUE INDEX claims_idempotency_idx ON claims (policy_no, idempotency_key);

CREATE FUNCTION bump_claim_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.version := OLD.version + 1; RETURN NEW; END $$;
CREATE TRIGGER claims_version BEFORE UPDATE ON claims FOR EACH ROW EXECUTE FUNCTION bump_claim_version();

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  role       text NOT NULL CHECK (role IN ('customer', 'officer', 'garage')),
  subject_id text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE TABLE garage_assignments (
  assignment_id   text PRIMARY KEY,
  claim_id        text NOT NULL REFERENCES claims (claim_id) ON DELETE CASCADE,
  garage_id       text NOT NULL REFERENCES garages (garage_id),
  status          text NOT NULL,
  instructions    text NOT NULL DEFAULT '',
  due_date        date,
  decline_reason  text,
  revision_reason text,
  created_at      text NOT NULL
);
CREATE UNIQUE INDEX one_live_assignment ON garage_assignments (claim_id)
  WHERE status NOT IN ('DECLINED', 'SUPERSEDED');

CREATE TABLE assessments (
  assessment_id   text PRIMARY KEY,
  assignment_id   text NOT NULL REFERENCES garage_assignments (assignment_id) ON DELETE CASCADE,
  claim_id        text NOT NULL REFERENCES claims (claim_id) ON DELETE CASCADE,
  version         integer NOT NULL,
  status          text NOT NULL,
  findings        text NOT NULL,
  submitted_at    text NOT NULL,
  revision_reason text,
  idempotency_key text NOT NULL,
  UNIQUE (claim_id, version),
  UNIQUE (assignment_id, idempotency_key)
);

CREATE TABLE assessment_lines (
  assessment_id text NOT NULL REFERENCES assessments (assessment_id) ON DELETE CASCADE,
  line_no       integer NOT NULL,
  item          text NOT NULL,
  part_type     text NOT NULL,
  action        text NOT NULL CHECK (action IN ('REPAIR', 'REPLACE')),
  amount_inr    integer NOT NULL CHECK (amount_inr >= 0),
  PRIMARY KEY (assessment_id, line_no)
);

CREATE TABLE document_requests (
  request_id    text PRIMARY KEY,
  claim_id      text NOT NULL REFERENCES claims (claim_id) ON DELETE CASCADE,
  status        text NOT NULL CHECK (status IN ('OPEN', 'SUBMITTED', 'ACCEPTED')),
  items         jsonb NOT NULL,
  reason        text NOT NULL,
  requested_by  text NOT NULL,
  requested_at  text NOT NULL,
  responded_at  text,
  response_note text,
  prior_status  text NOT NULL
);
CREATE UNIQUE INDEX one_pending_request ON document_requests (claim_id) WHERE status <> 'ACCEPTED';

CREATE TABLE attachments (
  file_id             text PRIMARY KEY,
  claim_id            text REFERENCES claims (claim_id) ON DELETE CASCADE,
  policy_no           text,
  assignment_id       text,
  assessment_id       text,
  request_id          text,
  doc_type            text NOT NULL,
  uploader_role       text NOT NULL,
  uploader_id         text NOT NULL,
  filename            text NOT NULL,
  mime_type           text NOT NULL,
  size_bytes          integer NOT NULL,
  sha256              text NOT NULL,
  submitted           boolean NOT NULL DEFAULT false,
  verification_status text NOT NULL DEFAULT 'UNVERIFIED',
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attachments_claim_idx ON attachments (claim_id);

ALTER TABLE claim_history DROP CONSTRAINT claim_history_actor_check;
ALTER TABLE claim_history ADD CONSTRAINT claim_history_actor_check
  CHECK (actor IN ('CUSTOMER', 'OPS', 'SYSTEM', 'ENGINE', 'GARAGE'));
ALTER TABLE notifications ADD COLUMN garage_id text;
ALTER TABLE notifications DROP CONSTRAINT notifications_recipient_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_recipient_check
  CHECK (recipient IN ('CUSTOMER', 'OPS_LEAD', 'GARAGE'));
ALTER TABLE notifications DROP CONSTRAINT notifications_template_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_template_check CHECK (template IN
  ('ACK', 'DOCS_MISSING', 'APPROVED', 'NCB_ADVISORY', 'REMINDER', 'AUTO_CLOSED', 'SLA_BREACH',
   'DOC_REQUEST', 'ASSESSMENT_REQUESTED', 'ASSESSMENT_SUBMITTED', 'DECISION'));
