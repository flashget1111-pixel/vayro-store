-- migrate:no-transaction
-- Manual transfer payments: InstaPay and mobile wallets, plus the awaiting_transfer status.
-- orders is rebuilt because SQLite cannot alter CHECK constraints in place.

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE orders_new (
  id              INTEGER PRIMARY KEY,
  order_number    TEXT    NOT NULL UNIQUE,
  customer_id     INTEGER NOT NULL REFERENCES customers(id),
  status          TEXT    NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending','awaiting_transfer','confirmed','processing','shipped','delivered','cancelled','rejected')),
  payment_method  TEXT    NOT NULL DEFAULT 'cod' CHECK (payment_method IN ('cod','instapay','wallet')),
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
  sender_name     TEXT,
  sender_phone    TEXT,
  payment_reference TEXT,
  transfer_proof  TEXT,
  payment_confirmed_at TEXT,
  payment_confirmed_by INTEGER REFERENCES admins(id),
  placed_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  status_changed_at TEXT
);

INSERT INTO orders_new (
  id, order_number, customer_id, status, payment_method, payment_status, subtotal,
  discount_total, shipping_total, grand_total, coupon_id, coupon_code, customer_name,
  phone, governorate, city, street, building, notes, internal_note, tracking_number,
  placed_at, updated_at, status_changed_at)
SELECT
  id, order_number, customer_id, status, payment_method, payment_status, subtotal,
  discount_total, shipping_total, grand_total, coupon_id, coupon_code, customer_name,
  phone, governorate, city, street, building, notes, internal_note, tracking_number,
  placed_at, updated_at, status_changed_at
FROM orders;

DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;

CREATE INDEX idx_orders_status ON orders(status, placed_at);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_phone ON orders(phone);

INSERT INTO settings (key, value) VALUES
  ('instapay_address', ''),
  ('instapay_name', ''),
  ('wallet_provider', ''),
  ('wallet_number', ''),
  ('wallet_name', ''),
  ('transfer_note', 'اكتب رقم الطلب في خانة المرجع (Reference) عشان نلاقي التحويل بسرعة.');
