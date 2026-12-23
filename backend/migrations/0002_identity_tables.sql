-- Identity module: users, addresses, refresh tokens.
-- Foreign keys exist only inside the identity schema. Other modules reference users.id as a plain UUID.

CREATE TABLE identity.users (
  id            uuid        PRIMARY KEY DEFAULT uuidv7(),
  -- Stored lowercase and trimmed by the application. The CHECK makes the database enforce it.
  email         text        NOT NULL,
  password_hash text        NOT NULL,
  full_name     text        NOT NULL,
  role          text        NOT NULL DEFAULT 'customer',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CONSTRAINT users_email_normalized CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  CONSTRAINT users_role_valid       CHECK (role IN ('customer', 'admin')),
  CONSTRAINT users_full_name_len    CHECK (length(btrim(full_name)) BETWEEN 1 AND 100)
);
-- Unique for all rows, including soft-deleted: an email is never silently reassigned to someone else.
CREATE UNIQUE INDEX users_email_key ON identity.users (email);

CREATE TABLE identity.addresses (
  id          uuid        PRIMARY KEY DEFAULT uuidv7(),
  user_id     uuid        NOT NULL REFERENCES identity.users (id),
  full_name   text        NOT NULL,
  phone       text        NOT NULL,
  line1       text        NOT NULL,
  line2       text,
  city        text        NOT NULL,
  state       text        NOT NULL,
  postal_code text        NOT NULL,
  country     char(2)     NOT NULL DEFAULT 'IN',
  is_default  boolean     NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz
);
CREATE INDEX addresses_user_idx ON identity.addresses (user_id, created_at DESC) WHERE deleted_at IS NULL;
-- At most one default address per user, enforced by the database, not just by application code.
CREATE UNIQUE INDEX addresses_one_default_per_user
  ON identity.addresses (user_id) WHERE is_default AND deleted_at IS NULL;

CREATE TABLE identity.refresh_tokens (
  id             uuid        PRIMARY KEY DEFAULT uuidv7(),
  user_id        uuid        NOT NULL REFERENCES identity.users (id),
  -- All tokens descended from one login share a family, so a reuse can revoke the whole session chain.
  family_id      uuid        NOT NULL,
  -- sha256 of the opaque token. The raw token exists only in the user's cookie.
  token_hash     text        NOT NULL,
  expires_at     timestamptz NOT NULL,
  revoked_at     timestamptz,
  replaced_by_id uuid        REFERENCES identity.refresh_tokens (id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX refresh_tokens_hash_key ON identity.refresh_tokens (token_hash);
CREATE INDEX refresh_tokens_family_idx ON identity.refresh_tokens (family_id);
CREATE INDEX refresh_tokens_user_idx   ON identity.refresh_tokens (user_id);
-- For a later cleanup job that deletes long-expired tokens.
CREATE INDEX refresh_tokens_expires_idx ON identity.refresh_tokens (expires_at);
