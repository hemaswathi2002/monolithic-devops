-- Notification module: transactional outbox. Admin module: audit log.

CREATE TABLE notification.outbox (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  aggregate_type  text        NOT NULL,
  aggregate_id    uuid        NOT NULL,
  event_type      text        NOT NULL,
  payload         jsonb       NOT NULL,
  status          text        NOT NULL DEFAULT 'pending',
  attempts        integer     NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  CONSTRAINT outbox_status_valid CHECK (status IN ('pending', 'sent', 'failed'))
);
-- The dispatcher only looks at due pending rows.
CREATE INDEX outbox_due_idx ON notification.outbox (next_attempt_at) WHERE status = 'pending';
CREATE INDEX outbox_aggregate_idx ON notification.outbox (aggregate_type, aggregate_id, created_at);
CREATE INDEX outbox_status_idx ON notification.outbox (status, created_at DESC);

-- Audit log: append-only. Rows are never updated or deleted (README: audit logs are never deleted).
CREATE TABLE admin.audit_logs (
  id          uuid        PRIMARY KEY DEFAULT uuidv7(),
  actor_id    uuid,
  actor_role  text        NOT NULL,
  action      text        NOT NULL,
  entity_type text        NOT NULL,
  entity_id   text        NOT NULL,
  before      jsonb,
  after       jsonb,
  request_id  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_actor_role_valid CHECK (actor_role IN ('customer', 'admin', 'system'))
);
CREATE INDEX audit_entity_idx ON admin.audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX audit_created_idx ON admin.audit_logs (created_at DESC, id DESC);
CREATE INDEX audit_actor_idx ON admin.audit_logs (actor_id, created_at DESC);

-- Enforce append-only in the database, not just by convention.
CREATE FUNCTION admin.audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'admin.audit_logs is append-only (% not allowed)', TG_OP;
END;
$$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON admin.audit_logs
  FOR EACH ROW EXECUTE FUNCTION admin.audit_logs_immutable();
