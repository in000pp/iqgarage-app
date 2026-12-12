-- ============================================================
--  MotoTrack - Sistem Tracking & Manajemen Servis Bengkel Motor
--  Import file ini melalui phpMyAdmin (XAMPP)
-- ============================================================

CREATE DATABASE IF NOT EXISTS db_bengkel
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE db_bengkel;

-- Bersihkan tabel lama (urutkan child dulu karena foreign key)
DROP TABLE IF EXISTS service_items;
DROP TABLE IF EXISTS service_orders;

-- ------------------------------------------------------------
-- Tabel: service_orders
-- ------------------------------------------------------------
CREATE TABLE service_orders (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  kode_tracking  VARCHAR(15) UNIQUE NOT NULL,
  nama_pelanggan VARCHAR(100) NOT NULL,
  plat_nomor     VARCHAR(20) NOT NULL,
  tipe_motor     VARCHAR(100) NOT NULL,
  km_masuk       INT NOT NULL,
  keluhan        TEXT,
  total_biaya    INT DEFAULT 0,
  status         ENUM('Antre', 'Dikerjakan', 'Selesai') DEFAULT 'Antre',
  created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------
-- Tabel: service_items
-- ------------------------------------------------------------
CREATE TABLE service_items (
  id        INT AUTO_INCREMENT PRIMARY KEY,
  order_id  INT NOT NULL,
  nama_item VARCHAR(150) NOT NULL,
  harga     INT NOT NULL,
  CONSTRAINT fk_items_order
    FOREIGN KEY (order_id) REFERENCES service_orders(id)
    ON DELETE CASCADE
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ============================================================
-- Data dummy realistis (motor matic & sport Indonesia)
-- ============================================================

-- 1) Honda Vario 125 - Selesai
INSERT INTO service_orders
  (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, total_biaya, status)
VALUES
  ('BKL-1042', 'Budi Santoso', 'B 1234 XYZ', 'Honda Vario 125', 24500,
   'Servis rutin, ganti oli mesin dan cek rem depan.', 95000, 'Selesai');

-- 2) Yamaha NMAX - Dikerjakan
INSERT INTO service_orders
  (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, total_biaya, status)
VALUES
  ('BKL-2871', 'Siti Rahmawati', 'D 5678 ABC', 'Yamaha NMAX 155', 18200,
   'Suara kasar di area CVT, minta dibersihkan dan cek roller.', 215000, 'Dikerjakan');

-- 3) Honda CBR 150R - Antre
INSERT INTO service_orders
  (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, total_biaya, status)
VALUES
  ('BKL-3390', 'Andi Pratama', 'B 9876 QWE', 'Honda CBR 150R', 31200,
   'Ganti kampas rem belakang dan setel rantai.', 160000, 'Antre');

-- ============================================================
-- Rincian jasa/sparepart untuk tiap order
-- ============================================================

-- Order 1 (BKL-1042)
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Oli Mesin Yamalube Matic', 55000 FROM service_orders WHERE kode_tracking = 'BKL-1042';
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Jasa Servis Rutin', 30000 FROM service_orders WHERE kode_tracking = 'BKL-1042';
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Kampas Rem Depan', 10000 FROM service_orders WHERE kode_tracking = 'BKL-1042';

-- Order 2 (BKL-2871)
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Jasa Bersih CVT', 75000 FROM service_orders WHERE kode_tracking = 'BKL-2871';
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Roller CVT Set', 95000 FROM service_orders WHERE kode_tracking = 'BKL-2871';
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Oli Gardan', 45000 FROM service_orders WHERE kode_tracking = 'BKL-2871';

-- Order 3 (BKL-3390)
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Kampas Rem Belakang', 65000 FROM service_orders WHERE kode_tracking = 'BKL-3390';
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Jasa Setel Rantai', 25000 FROM service_orders WHERE kode_tracking = 'BKL-3390';
INSERT INTO service_items (order_id, nama_item, harga)
SELECT id, 'Rantai + Gir Set', 70000 FROM service_orders WHERE kode_tracking = 'BKL-3390';

-- Sinkronkan total_biaya dengan jumlah item
UPDATE service_orders o
SET o.total_biaya = (
  SELECT COALESCE(SUM(i.harga), 0)
  FROM service_items i
  WHERE i.order_id = o.id
);
