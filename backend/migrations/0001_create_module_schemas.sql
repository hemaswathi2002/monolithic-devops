-- ShopSphere: one PostgreSQL schema per backend module.
-- Rules (README "Architecture Rules"):
--   * A module reads and writes only its own schema.
--   * No cross-schema foreign keys. References across modules are plain UUIDs.
--   * IDs are UUIDv7 (native uuidv7() in PostgreSQL 18). Time columns are timestamptz (UTC).
-- Tables are added per vertical slice in later migrations.

DO $$
BEGIN
  IF current_setting('server_version_num')::int < 180000 THEN
    RAISE EXCEPTION 'ShopSphere requires PostgreSQL 18+ for native uuidv7(); found %',
      current_setting('server_version');
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS identity;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS inventory;
CREATE SCHEMA IF NOT EXISTS cart;
CREATE SCHEMA IF NOT EXISTS orders;
CREATE SCHEMA IF NOT EXISTS payment;
CREATE SCHEMA IF NOT EXISTS admin;
CREATE SCHEMA IF NOT EXISTS notification;

COMMENT ON SCHEMA identity     IS 'Owned by module: identity (users, addresses, refresh tokens)';
COMMENT ON SCHEMA catalog      IS 'Owned by module: catalog (products, categories)';
COMMENT ON SCHEMA inventory    IS 'Owned by module: inventory (stock, reservations)';
COMMENT ON SCHEMA cart         IS 'Owned by module: cart (carts, wishlist, coupons, redemptions)';
COMMENT ON SCHEMA orders       IS 'Owned by module: order (checkout attempts, orders, history, returns)';
COMMENT ON SCHEMA payment      IS 'Owned by module: payment-sim (payments, webhook events)';
COMMENT ON SCHEMA admin        IS 'Owned by module: admin (audit logs)';
COMMENT ON SCHEMA notification IS 'Owned by module: notification (transactional outbox)';
