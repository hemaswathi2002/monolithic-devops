-- Order module (schema `orders`). user_id, product_id, order references are plain UUIDs.
-- Orders, status history and returns are never deleted.

-- Idempotency lives here, *before* an order exists: the same key can never create two orders,
-- and the same key with different cart contents is detected by request_hash.
CREATE TABLE orders.checkout_attempts (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  user_id         uuid        NOT NULL,
  idempotency_key text        NOT NULL,
  request_hash    text        NOT NULL,
  status          text        NOT NULL DEFAULT 'processing',
  -- Generated before the stock is reserved; the orders row appears later.
  order_id        uuid,
  failure_code    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- A 'processing' attempt older than this crashed half-way and is cleaned up by the sweeper.
  expires_at      timestamptz NOT NULL,
  CONSTRAINT attempts_status_valid CHECK (status IN ('processing', 'completed', 'failed'))
);
CREATE UNIQUE INDEX attempts_user_key_key ON orders.checkout_attempts (user_id, idempotency_key);
CREATE INDEX attempts_stale_idx ON orders.checkout_attempts (expires_at) WHERE status = 'processing';

CREATE TABLE orders.orders (
  id                     uuid        PRIMARY KEY,
  user_id                uuid        NOT NULL,
  status                 text        NOT NULL,
  subtotal_paise         integer     NOT NULL,
  discount_paise         integer     NOT NULL DEFAULT 0,
  total_paise            integer     NOT NULL,
  currency               char(3)     NOT NULL DEFAULT 'INR',
  coupon_code            text,
  -- Snapshot at purchase time: later edits to the saved address never change a past order.
  shipping_address       jsonb       NOT NULL,
  reservation_expires_at timestamptz,
  paid_at                timestamptz,
  delivered_at           timestamptz,
  cancelled_at           timestamptz,
  cart_cleared_at        timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_status_valid CHECK (status IN (
    'placed', 'payment_failed', 'paid', 'packed', 'shipped', 'delivered', 'cancelled',
    'return_requested', 'return_approved', 'return_rejected', 'returned', 'refunded')),
  CONSTRAINT orders_money_consistent CHECK (
    subtotal_paise >= 0 AND discount_paise >= 0 AND discount_paise <= subtotal_paise AND total_paise = subtotal_paise - discount_paise),
  CONSTRAINT orders_currency_inr CHECK (currency = 'INR')
);
CREATE INDEX orders_user_idx    ON orders.orders (user_id, created_at DESC, id DESC);
CREATE INDEX orders_status_idx  ON orders.orders (status, created_at DESC);
CREATE INDEX orders_expiry_idx  ON orders.orders (reservation_expires_at) WHERE status = 'placed';

-- Price snapshot: purchase-time name and price, independent of later catalog edits.
CREATE TABLE orders.order_items (
  id               uuid    PRIMARY KEY DEFAULT uuidv7(),
  order_id         uuid    NOT NULL REFERENCES orders.orders (id),
  product_id       uuid    NOT NULL,
  sku              text    NOT NULL,
  product_name     text    NOT NULL,
  unit_price_paise integer NOT NULL,
  quantity         integer NOT NULL,
  line_total_paise integer NOT NULL,
  CONSTRAINT items_quantity_range CHECK (quantity BETWEEN 1 AND 10),
  CONSTRAINT items_price_nonneg CHECK (unit_price_paise >= 0),
  CONSTRAINT items_line_total CHECK (line_total_paise = unit_price_paise * quantity)
);
CREATE UNIQUE INDEX order_items_order_product_key ON orders.order_items (order_id, product_id);

CREATE TABLE orders.status_history (
  id          uuid        PRIMARY KEY DEFAULT uuidv7(),
  order_id    uuid        NOT NULL REFERENCES orders.orders (id),
  from_status text,
  to_status   text        NOT NULL,
  actor_type  text        NOT NULL,
  actor_id    uuid,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT history_actor_valid CHECK (actor_type IN ('customer', 'admin', 'system'))
);
CREATE INDEX status_history_order_idx ON orders.status_history (order_id, created_at, id);

-- Full-order returns only in Phase 1. One return per order.
CREATE TABLE orders.returns (
  id           uuid        PRIMARY KEY DEFAULT uuidv7(),
  order_id     uuid        NOT NULL REFERENCES orders.orders (id),
  status       text        NOT NULL DEFAULT 'requested',
  reason       text        NOT NULL,
  admin_note   text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  CONSTRAINT returns_status_valid CHECK (status IN ('requested', 'approved', 'rejected', 'received', 'refunded'))
);
CREATE UNIQUE INDEX returns_order_key ON orders.returns (order_id);
