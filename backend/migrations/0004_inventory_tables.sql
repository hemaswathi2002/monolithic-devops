-- Inventory module: stock levels and reservations. product_id is a plain UUID (no cross-schema FK).

CREATE TABLE inventory.stock (
  product_id          uuid        PRIMARY KEY,
  on_hand             integer     NOT NULL DEFAULT 0,
  reserved            integer     NOT NULL DEFAULT 0,
  low_stock_threshold integer     NOT NULL DEFAULT 5,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_on_hand_nonneg CHECK (on_hand >= 0),
  CONSTRAINT stock_reserved_nonneg CHECK (reserved >= 0),
  -- The database itself refuses to oversell, whatever the application does.
  CONSTRAINT stock_reserved_within_on_hand CHECK (reserved <= on_hand)
);

CREATE TABLE inventory.reservations (
  id           uuid        PRIMARY KEY DEFAULT uuidv7(),
  -- The order id that this stock is held for.
  reference_id uuid        NOT NULL,
  product_id   uuid        NOT NULL,
  quantity     integer     NOT NULL,
  -- active -> committed (paid) -> restocked (cancelled/refunded after paying)
  -- active -> released (payment failed/cancelled) | expired (nobody paid in time)
  status       text        NOT NULL DEFAULT 'active',
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reservations_qty_positive CHECK (quantity > 0),
  CONSTRAINT reservations_status_valid CHECK (status IN ('active', 'committed', 'released', 'expired', 'restocked'))
);
CREATE UNIQUE INDEX reservations_ref_product_key ON inventory.reservations (reference_id, product_id);
CREATE INDEX reservations_active_expiry_idx ON inventory.reservations (expires_at) WHERE status = 'active';
