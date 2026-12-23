-- Payment simulation module (schema `payment`). order_id and user_id are plain UUIDs (no cross-schema FK).
-- No real money moves anywhere: this simulates a payment provider.

CREATE TABLE payment.payments (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  order_id        uuid        NOT NULL,
  user_id         uuid        NOT NULL,
  amount_paise    integer     NOT NULL,
  currency        char(3)     NOT NULL DEFAULT 'INR',
  status          text        NOT NULL DEFAULT 'pending',
  provider_ref    text        NOT NULL,
  failure_reason  text,
  refunded_paise  integer     NOT NULL DEFAULT 0,
  refunded_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_status_valid CHECK (status IN ('pending', 'succeeded', 'failed', 'cancelled', 'refunded')),
  CONSTRAINT payments_amount_nonneg CHECK (amount_paise >= 0),
  CONSTRAINT payments_currency_inr CHECK (currency = 'INR'),
  CONSTRAINT payments_refund_within_amount CHECK (refunded_paise >= 0 AND refunded_paise <= amount_paise)
);
-- One payment per order: creating it twice returns the same row.
CREATE UNIQUE INDEX payments_order_key ON payment.payments (order_id);
CREATE UNIQUE INDEX payments_provider_ref_key ON payment.payments (provider_ref);
CREATE INDEX payments_user_idx ON payment.payments (user_id, created_at DESC);

-- Every webhook event id is recorded once, which is what makes webhook delivery idempotent.
CREATE TABLE payment.payment_webhook_events (
  event_id     text        PRIMARY KEY,
  payment_id   uuid        NOT NULL,
  event_type   text        NOT NULL,
  payload      jsonb       NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  -- NULL until the order module has applied the result. A retried delivery of an unprocessed event runs it again.
  processed_at timestamptz
);
CREATE INDEX webhook_events_payment_idx ON payment.payment_webhook_events (payment_id);
