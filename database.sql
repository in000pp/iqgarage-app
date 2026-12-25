-- ============================================================
-- Skema database SQLite untuk IQgarage / MotoTrack
-- File ini dijalankan otomatis oleh server.js saat inisialisasi.
-- Bersifat idempotent: aman dijalankan berulang kali tanpa
-- menghapus data yang sudah ada.
-- ============================================================

-- ------------------------------------------------------------
-- Tabel: service_orders
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS service_orders (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  kode_tracking  TEXT UNIQUE NOT NULL,
  nama_pelanggan TEXT NOT NULL,
  plat_nomor     TEXT NOT NULL,
  tipe_motor     TEXT NOT NULL,
  km_masuk       INTEGER NOT NULL,
  keluhan         TEXT,
  booking_date    TEXT,
  tanggal_booking TEXT,
  jam_booking     TEXT,
  batas_kedatangan TEXT,
  catatan_status  TEXT,
  total_biaya     INTEGER DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'Antre'
                  CHECK (status IN ('Antre', 'Dikerjakan', 'Selesai', 'Booking', 'Dibatalkan')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- ------------------------------------------------------------
-- Tabel: service_items
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS service_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id     INTEGER NOT NULL,
  nama_item    TEXT NOT NULL,
  harga        INTEGER NOT NULL,
  qty          INTEGER NOT NULL DEFAULT 1,
  sparepart_id INTEGER,
  CONSTRAINT fk_items_order
    FOREIGN KEY (order_id) REFERENCES service_orders(id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
);

-- ------------------------------------------------------------
-- Tabel: users (akun admin & akun demo penguji)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  username   TEXT UNIQUE NOT NULL,
  password   TEXT NOT NULL,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'admin'
             CHECK (role IN ('admin', 'customer')),
  created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

-- Seed akun demo (idempotent, aman dijalankan berulang).
INSERT OR IGNORE INTO users (username, password, name, role) VALUES
  ('admin', 'admin123', 'Admin Utama', 'admin'),
  ('customer', 'customer123', 'Pelanggan Demo', 'customer');

-- ------------------------------------------------------------
-- Tabel: spareparts
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS spareparts (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  name     TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('Oli', 'Sparepart', 'Jasa')),
  price    INTEGER NOT NULL,
  stock    INTEGER NOT NULL DEFAULT 0
);

-- ------------------------------------------------------------
-- Index bantu pencarian
-- ------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_orders_status ON service_orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_created ON service_orders(created_at);
CREATE INDEX IF NOT EXISTS idx_orders_booking_slot ON service_orders(tanggal_booking, jam_booking);
CREATE INDEX IF NOT EXISTS idx_items_order ON service_items(order_id);

-- ------------------------------------------------------------
-- Trigger: perbarui updated_at otomatis setiap UPDATE
-- ------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS trg_service_orders_updated_at
AFTER UPDATE ON service_orders
FOR EACH ROW
BEGIN
  UPDATE service_orders
  SET updated_at = datetime('now', 'localtime')
  WHERE id = OLD.id;
END;

-- ============================================================
-- Data contoh realistis (motor matic & sport Indonesia)
-- ============================================================

-- 1) Honda Vario 125 - Selesai
INSERT OR IGNORE INTO service_orders
  (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, total_biaya, status)
VALUES
  ('BKL-1042', 'Budi Santoso', 'B 1234 XYZ', 'Honda Vario 125', 24500,
   'Servis rutin, ganti oli mesin dan cek rem depan.', 95000, 'Selesai');

-- 2) Yamaha NMAX - Dikerjakan
INSERT OR IGNORE INTO service_orders
  (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, total_biaya, status)
VALUES
  ('BKL-2871', 'Siti Rahmawati', 'D 5678 ABC', 'Yamaha NMAX 155', 18200,
   'Suara kasar di area CVT, minta dibersihkan dan cek roller.', 215000, 'Dikerjakan');

-- 3) Honda CBR 150R - Antre
INSERT OR IGNORE INTO service_orders
  (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, total_biaya, status)
VALUES
  ('BKL-3390', 'Andi Pratama', 'B 9876 QWE', 'Honda CBR 150R', 31200,
   'Ganti kampas rem belakang dan setel rantai.', 160000, 'Antre');

-- ============================================================
-- Rincian jasa/sparepart untuk tiap order
-- ============================================================

-- Order 1 (BKL-1042)
INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Oli Mesin Yamalube Matic', 55000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-1042'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Oli Mesin Yamalube Matic'
  );

INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Jasa Servis Rutin', 30000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-1042'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Jasa Servis Rutin'
  );

INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Kampas Rem Depan', 10000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-1042'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Kampas Rem Depan'
  );

-- Order 2 (BKL-2871)
INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Jasa Bersih CVT', 75000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-2871'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Jasa Bersih CVT'
  );

INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Roller CVT Set', 95000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-2871'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Roller CVT Set'
  );

INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Oli Gardan', 45000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-2871'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Oli Gardan'
  );

-- Order 3 (BKL-3390)
INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Kampas Rem Belakang', 65000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-3390'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Kampas Rem Belakang'
  );

INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Jasa Setel Rantai', 25000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-3390'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Jasa Setel Rantai'
  );

INSERT INTO service_items (order_id, nama_item, harga, qty)
SELECT o.id, 'Rantai + Gir Set', 70000, 1
FROM service_orders o
WHERE o.kode_tracking = 'BKL-3390'
  AND NOT EXISTS (
    SELECT 1 FROM service_items i
    WHERE i.order_id = o.id AND i.nama_item = 'Rantai + Gir Set'
  );

-- Sinkronkan total_biaya dengan jumlah item
UPDATE service_orders
SET total_biaya = (
  SELECT COALESCE(SUM(i.harga * COALESCE(i.qty, 1)), 0)
  FROM service_items i
  WHERE i.order_id = service_orders.id
);
