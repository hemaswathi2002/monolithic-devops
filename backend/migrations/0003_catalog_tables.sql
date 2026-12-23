-- Catalog module: categories and products. Money is integer paise (INR).

CREATE TABLE catalog.categories (
  id         uuid        PRIMARY KEY DEFAULT uuidv7(),
  name       text        NOT NULL,
  slug       text        NOT NULL,
  parent_id  uuid        REFERENCES catalog.categories (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT categories_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT categories_name_len CHECK (length(btrim(name)) BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX categories_slug_key ON catalog.categories (slug);
CREATE INDEX categories_parent_idx ON catalog.categories (parent_id);

CREATE TABLE catalog.products (
  id            uuid        PRIMARY KEY DEFAULT uuidv7(),
  sku           text        NOT NULL,
  slug          text        NOT NULL,
  name          text        NOT NULL,
  description   text        NOT NULL DEFAULT '',
  category_id   uuid        NOT NULL REFERENCES catalog.categories (id),
  price_paise   integer     NOT NULL,
  currency      char(3)     NOT NULL DEFAULT 'INR',
  image_url     text,
  is_active     boolean     NOT NULL DEFAULT true,
  search_vector tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(description, '')), 'B')
  ) STORED,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  CONSTRAINT products_price_range CHECK (price_paise BETWEEN 0 AND 100000000),
  CONSTRAINT products_currency_inr CHECK (currency = 'INR'),
  CONSTRAINT products_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT products_name_len CHECK (length(btrim(name)) BETWEEN 1 AND 200)
);
CREATE UNIQUE INDEX products_sku_key  ON catalog.products (sku);
CREATE UNIQUE INDEX products_slug_key ON catalog.products (slug);
CREATE INDEX products_search_idx   ON catalog.products USING gin (search_vector);
CREATE INDEX products_category_price_idx ON catalog.products (category_id, price_paise) WHERE deleted_at IS NULL AND is_active;
CREATE INDEX products_newest_idx   ON catalog.products (created_at DESC, id DESC) WHERE deleted_at IS NULL AND is_active;
