-- Cart module: carts (guest or user), items, wishlist, coupons, coupon redemptions.
-- product_id / user_id / order_id are plain UUIDs (no cross-schema foreign keys).
-- No prices are stored on cart rows: they are always read live from the catalog.

CREATE TABLE cart.carts (
  id                uuid        PRIMARY KEY DEFAULT uuidv7(),
  user_id           uuid,
  guest_token_hash  text,
  coupon_code       text,
  expires_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT carts_has_owner CHECK (user_id IS NOT NULL OR guest_token_hash IS NOT NULL)
);
CREATE UNIQUE INDEX carts_user_key  ON cart.carts (user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX carts_guest_key ON cart.carts (guest_token_hash) WHERE guest_token_hash IS NOT NULL;
CREATE INDEX carts_guest_expiry_idx ON cart.carts (expires_at) WHERE expires_at IS NOT NULL;

CREATE TABLE cart.cart_items (
  cart_id    uuid        NOT NULL REFERENCES cart.carts (id) ON DELETE CASCADE,
  product_id uuid        NOT NULL,
  quantity   integer     NOT NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cart_id, product_id),
  CONSTRAINT cart_items_quantity_range CHECK (quantity BETWEEN 1 AND 10)
);

CREATE TABLE cart.wishlist_items (
  user_id    uuid        NOT NULL,
  product_id uuid        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);
CREATE INDEX wishlist_user_idx ON cart.wishlist_items (user_id, created_at DESC);

CREATE TABLE cart.coupons (
  id                 uuid        PRIMARY KEY DEFAULT uuidv7(),
  code               text        NOT NULL,
  description        text        NOT NULL DEFAULT '',
  discount_type      text        NOT NULL,
  discount_value     integer     NOT NULL,
  max_discount_paise integer,
  min_order_paise    integer     NOT NULL DEFAULT 0,
  usage_limit        integer,
  used_count         integer     NOT NULL DEFAULT 0,
  per_user_limit     integer,
  starts_at          timestamptz,
  expires_at         timestamptz,
  is_active          boolean     NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT coupons_code_format CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  CONSTRAINT coupons_type_valid CHECK (discount_type IN ('percent', 'fixed')),
  CONSTRAINT coupons_value_positive CHECK (discount_value > 0),
  CONSTRAINT coupons_percent_range CHECK (discount_type <> 'percent' OR discount_value <= 100),
  CONSTRAINT coupons_min_order_nonneg CHECK (min_order_paise >= 0),
  CONSTRAINT coupons_limits_positive CHECK ((usage_limit IS NULL OR usage_limit > 0) AND (per_user_limit IS NULL OR per_user_limit > 0)),
  -- Enforced by the database too: usage can never exceed the limit, whatever the application does.
  CONSTRAINT coupons_used_within_limit CHECK (used_count >= 0 AND (usage_limit IS NULL OR used_count <= usage_limit)),
  CONSTRAINT coupons_window_valid CHECK (starts_at IS NULL OR expires_at IS NULL OR starts_at < expires_at)
);
CREATE UNIQUE INDEX coupons_code_key ON cart.coupons (code);

-- reserved at checkout (counts toward limits), confirmed when payment succeeds, released otherwise.
CREATE TABLE cart.coupon_redemptions (
  id             uuid        PRIMARY KEY DEFAULT uuidv7(),
  coupon_id      uuid        NOT NULL REFERENCES cart.coupons (id),
  user_id        uuid        NOT NULL,
  order_id       uuid        NOT NULL,
  discount_paise integer     NOT NULL,
  status         text        NOT NULL DEFAULT 'reserved',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT redemptions_status_valid CHECK (status IN ('reserved', 'confirmed', 'released'))
);
-- One redemption per order, so a retried payment cannot redeem twice.
CREATE UNIQUE INDEX redemptions_order_key ON cart.coupon_redemptions (order_id);
CREATE INDEX redemptions_coupon_user_idx ON cart.coupon_redemptions (coupon_id, user_id) WHERE status <> 'released';
