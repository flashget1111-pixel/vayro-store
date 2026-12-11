-- Store - initial schema. Money is stored as INTEGER piasters (1 EGP = 100).

CREATE TABLE admins (
  id            INTEGER PRIMARY KEY,
  email         TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'staff')),
  last_login_at TEXT,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE customers (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  phone      TEXT    NOT NULL UNIQUE,
  email      TEXT,
  is_blocked INTEGER NOT NULL DEFAULT 0 CHECK (is_blocked IN (0, 1)),
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE addresses (
  id           INTEGER PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label        TEXT,
  governorate  TEXT    NOT NULL,
  city         TEXT    NOT NULL,
  street       TEXT    NOT NULL,
  building     TEXT,
  notes        TEXT,
  is_default   INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_addresses_customer ON addresses(customer_id);

CREATE TABLE categories (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL,
  slug        TEXT    NOT NULL UNIQUE,
  description TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

CREATE TABLE colors (
  id   INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  hex  TEXT NOT NULL
);

CREATE TABLE sizes (
  id         INTEGER PRIMARY KEY,
  code       TEXT    NOT NULL UNIQUE,
  label      TEXT    NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id          INTEGER PRIMARY KEY,
  sku         TEXT    NOT NULL UNIQUE,
  slug        TEXT    NOT NULL UNIQUE,
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  category_id INTEGER NOT NULL REFERENCES categories(id),
  base_price  INTEGER NOT NULL CHECK (base_price >= 0),
  sale_price  INTEGER CHECK (sale_price IS NULL OR (sale_price >= 0 AND sale_price <= base_price)),
  status      TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('active', 'draft', 'archived')),
  is_featured INTEGER NOT NULL DEFAULT 0 CHECK (is_featured IN (0, 1)),
  material    TEXT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_products_category ON products(category_id);
CREATE INDEX idx_products_status ON products(status, created_at);

CREATE TABLE product_images (
  id         INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  path       TEXT    NOT NULL,
  alt        TEXT    NOT NULL DEFAULT '',
  position   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_product_images_product ON product_images(product_id, position);

CREATE TABLE product_variants (
  id                  INTEGER PRIMARY KEY,
  product_id          INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  color_id            INTEGER NOT NULL REFERENCES colors(id),
  size_id             INTEGER NOT NULL REFERENCES sizes(id),
  sku                 TEXT    NOT NULL UNIQUE,
  stock               INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  price_override      INTEGER CHECK (price_override IS NULL OR price_override >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 3,
  is_active           INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  UNIQUE (product_id, color_id, size_id)
);
CREATE INDEX idx_variants_product ON product_variants(product_id);
CREATE INDEX idx_variants_color ON product_variants(color_id);
CREATE INDEX idx_variants_size ON product_variants(size_id);

CREATE TABLE carts (
  id          TEXT PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  coupon_code TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE cart_items (
  id         INTEGER PRIMARY KEY,
  cart_id    TEXT    NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  variant_id INTEGER NOT NULL REFERENCES product_variants(id),
  quantity   INTEGER NOT NULL CHECK (quantity > 0 AND quantity <= 99),
  unit_price INTEGER NOT NULL CHECK (unit_price >= 0),
  added_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (cart_id, variant_id)
);
CREATE INDEX idx_cart_items_cart ON cart_items(cart_id);

CREATE TABLE coupons (
  id           INTEGER PRIMARY KEY,
  code         TEXT    NOT NULL UNIQUE,
  type         TEXT    NOT NULL CHECK (type IN ('percent', 'fixed')),
  value        INTEGER NOT NULL CHECK (value > 0),
  min_subtotal INTEGER NOT NULL DEFAULT 0,
  starts_at    TEXT,
  ends_at      TEXT,
  max_uses     INTEGER,
  used_count   INTEGER NOT NULL DEFAULT 0,
  applies_to   TEXT    NOT NULL DEFAULT 'all' CHECK (applies_to IN ('all', 'category', 'product')),
  target_id    INTEGER,
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE shipping_zones (
  id           INTEGER PRIMARY KEY,
  governorate  TEXT    NOT NULL UNIQUE,
  cost         INTEGER NOT NULL CHECK (cost >= 0),
  free_over    INTEGER,
  eta_min_days INTEGER NOT NULL DEFAULT 2,
  eta_max_days INTEGER NOT NULL DEFAULT 5
);

CREATE TABLE orders (
  id              INTEGER PRIMARY KEY,
  order_number    TEXT    NOT NULL UNIQUE,
  customer_id     INTEGER NOT NULL REFERENCES customers(id),
  status          TEXT    NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','confirmed','processing','shipped','delivered','cancelled','rejected')),
  payment_method  TEXT    NOT NULL DEFAULT 'cod' CHECK (payment_method IN ('cod')),
  payment_status  TEXT    NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid','paid','refunded')),
  subtotal        INTEGER NOT NULL CHECK (subtotal >= 0),
  discount_total  INTEGER NOT NULL DEFAULT 0 CHECK (discount_total >= 0),
  shipping_total  INTEGER NOT NULL DEFAULT 0 CHECK (shipping_total >= 0),
  grand_total     INTEGER NOT NULL CHECK (grand_total >= 0),
  coupon_id       INTEGER REFERENCES coupons(id),
  coupon_code     TEXT,
  customer_name   TEXT    NOT NULL,
  phone           TEXT    NOT NULL,
  governorate     TEXT    NOT NULL,
  city            TEXT    NOT NULL,
  street          TEXT    NOT NULL,
  building        TEXT,
  notes           TEXT,
  internal_note   TEXT,
  tracking_number TEXT,
  placed_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  status_changed_at TEXT
);
CREATE INDEX idx_orders_status ON orders(status, placed_at);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_phone ON orders(phone);

CREATE TABLE order_items (
  id            INTEGER PRIMARY KEY,
  order_id      INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id    INTEGER REFERENCES products(id),
  variant_id    INTEGER REFERENCES product_variants(id),
  product_name  TEXT    NOT NULL,
  variant_label TEXT    NOT NULL,
  sku           TEXT    NOT NULL,
  unit_price    INTEGER NOT NULL CHECK (unit_price >= 0),
  quantity      INTEGER NOT NULL CHECK (quantity > 0),
  line_total    INTEGER NOT NULL CHECK (line_total >= 0)
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);

CREATE TABLE inventory_movements (
  id          INTEGER PRIMARY KEY,
  variant_id  INTEGER NOT NULL REFERENCES product_variants(id),
  order_id    INTEGER REFERENCES orders(id),
  delta       INTEGER NOT NULL,
  reason      TEXT    NOT NULL CHECK (reason IN ('order','cancel','restock','manual','seed','return')),
  note        TEXT,
  stock_after INTEGER NOT NULL,
  admin_id    INTEGER REFERENCES admins(id),
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_movements_variant ON inventory_movements(variant_id, created_at);

CREATE TABLE order_notes (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  admin_id   INTEGER REFERENCES admins(id),
  body       TEXT    NOT NULL,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_order_notes_order ON order_notes(order_id);

CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY,
  actor_type TEXT    NOT NULL CHECK (actor_type IN ('admin','customer','system')),
  actor_id   INTEGER,
  action     TEXT    NOT NULL,
  entity     TEXT,
  entity_id  TEXT,
  meta       TEXT,
  ip         TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_audit_created ON audit_log(created_at);

CREATE TABLE sessions (
  sid     TEXT PRIMARY KEY,
  data    TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX idx_sessions_expires ON sessions(expires);
