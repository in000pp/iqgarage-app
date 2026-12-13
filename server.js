require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

/*
 * Lokasi file database SQLite:
 * - Vercel (filesystem read-only) -> /tmp/iqgarage.db
 * - Lokal                          -> ./iqgarage.db
 * - Bisa dioverride lewat env DB_FILE
 */
const IS_VERCEL = Boolean(process.env.VERCEL || process.env.VERCEL_URL);
const DB_PATH =
  process.env.DB_FILE || (IS_VERCEL ? '/tmp/iqgarage.db' : path.join(__dirname, 'iqgarage.db'));

if (DB_PATH !== ':memory:') {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function toParams(params) {
  if (params === undefined || params === null) return [];
  return Array.isArray(params) ? params : [params];
}

// Adapter agar API mirip mysql2: mengembalikan [rows] atau [result].
async function runQuery(sql, params) {
  const args = toParams(params);
  const stmt = db.prepare(sql);

  if (stmt.reader) {
    return [stmt.all(...args)];
  }

  const info = stmt.run(...args);
  return [
    {
      insertId: info.lastInsertRowid,
      affectedRows: info.changes,
      changes: info.changes,
    },
  ];
}

function createConnection() {
  return {
    query: (sql, params) => runQuery(sql, params),
    execute: (sql, params) => runQuery(sql, params),
    beginTransaction: async () => {
      if (!db.inTransaction) db.exec('BEGIN');
    },
    commit: async () => {
      if (db.inTransaction) db.exec('COMMIT');
    },
    rollback: async () => {
      if (db.inTransaction) db.exec('ROLLBACK');
    },
    release: () => {},
  };
}

const pool = {
  query: (sql, params) => runQuery(sql, params),
  execute: (sql, params) => runQuery(sql, params),
  getConnection: async () => createConnection(),
};

const VALID_STATUS = ['Antre', 'Dikerjakan', 'Selesai', 'Booking'];
const VALID_CATEGORIES = ['Oli', 'Sparepart', 'Jasa'];

function normalizeCategory(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return VALID_CATEGORIES.find((category) => category.toLowerCase() === raw.toLowerCase()) || null;
}

/* ============================ SCHEMA ============================ */

const SCHEMA_FILE = path.join(__dirname, 'database.sql');

function ensureColumns(table, columns) {
  const existing = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((col) => col.name);

  for (const [name, definition] of Object.entries(columns)) {
    if (!existing.includes(name)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  }
}

async function initDatabase() {
  // Buat tabel service_orders, service_items, spareparts + 3 data contoh
  // dari database.sql (idempotent, aman dijalankan berulang).
  if (fs.existsSync(SCHEMA_FILE)) {
    db.exec(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  }

  // Kompatibilitas untuk file database lama yang belum punya kolom baru.
  ensureColumns('service_orders', {
    booking_date: 'TEXT',
  });
  ensureColumns('service_items', {
    sparepart_id: 'INTEGER',
    qty: 'INTEGER NOT NULL DEFAULT 1',
  });

  const [seedCheck] = await pool.query('SELECT COUNT(*) AS total FROM spareparts');
  if (Number(seedCheck[0].total) === 0) {
    await pool.query(`
      INSERT INTO spareparts (name, category, price, stock) VALUES
        ('Castrol Power1 Matic 10W-40 (0.8L)', 'Oli', 65000, 15),
        ('AHM Oil SPX 2 (0.8L)', 'Oli', 62000, 20),
        ('Yamalube Super Matic (1L)', 'Oli', 70000, 12),
        ('Roller CVT Racing Set (10gr)', 'Sparepart', 85000, 8),
        ('V-Belt Original Kit', 'Sparepart', 145000, 5),
        ('Kampas Rem Depan', 'Sparepart', 55000, 10)
    `);
  }

  const tireSeed = [
    { name: 'Ban Luar IRC NR73 80/90-14 (Depan Matic)', category: 'Sparepart', price: 185000, stock: 6 },
    { name: 'Ban Luar IRC NR73 90/90-14 (Belakang Matic)', category: 'Sparepart', price: 225000, stock: 6 },
    { name: 'Ban Luar Aspira Premio Urbano 80/90-14', category: 'Sparepart', price: 195000, stock: 5 },
    { name: 'Ban Luar Aspira Premio Urbano 90/90-14', category: 'Sparepart', price: 235000, stock: 5 },
  ];

  for (const tire of tireSeed) {
    const [existing] = await pool.query(
      'SELECT id FROM spareparts WHERE name = ? LIMIT 1',
      [tire.name]
    );
    if (existing.length === 0) {
      await pool.query(
        'INSERT INTO spareparts (name, category, price, stock) VALUES (?, ?, ?, ?)',
        [tire.name, tire.category, tire.price, tire.stock]
      );
    }
  }
}

/* ============================ HELPERS ============================ */

function normalizePlat(value) {
  return String(value || '').replace(/\s+/g, '').toUpperCase();
}

function formatPlat(value) {
  return String(value || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

async function recalculateTotal(orderId, executor = pool) {
  const [rows] = await executor.query(
    'SELECT COALESCE(SUM(harga * COALESCE(qty, 1)), 0) AS total FROM service_items WHERE order_id = ?',
    [orderId]
  );
  const total = Number(rows[0].total) || 0;
  await executor.query('UPDATE service_orders SET total_biaya = ? WHERE id = ?', [total, orderId]);
  return total;
}

async function generateTrackingCode() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const num = Math.floor(1000 + Math.random() * 9000);
    const code = `BKL-${num}`;
    const [rows] = await pool.query('SELECT id FROM service_orders WHERE kode_tracking = ?', [code]);
    if (rows.length === 0) return code;
  }
  throw new Error('Gagal membuat kode tracking unik');
}

async function getOrderWithItems(orderId) {
  const [orders] = await pool.query('SELECT * FROM service_orders WHERE id = ?', [orderId]);
  if (orders.length === 0) return null;
  const [items] = await pool.query(
    'SELECT * FROM service_items WHERE order_id = ? ORDER BY id ASC',
    [orderId]
  );
  return { ...orders[0], items };
}

/* ============================ ROUTES ============================ */

// GET semua order (filter status & search)
app.get('/api/orders', async (req, res) => {
  try {
    const { status, search } = req.query;
    const conditions = [];
    const params = [];

    if (status && VALID_STATUS.includes(status)) {
      conditions.push('status = ?');
      params.push(status);
    }

    if (search && search.trim()) {
      const term = `%${search.trim()}%`;
      conditions.push('(nama_pelanggan LIKE ? OR plat_nomor LIKE ? OR kode_tracking LIKE ?)');
      params.push(term, term, term);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const [orders] = await pool.query(
      `SELECT * FROM service_orders ${where} ORDER BY created_at DESC, id DESC`,
      params
    );

    if (orders.length > 0) {
      const ids = orders.map((o) => o.id);
      const [items] = await pool.query(
        `SELECT * FROM service_items WHERE order_id IN (${ids.map(() => '?').join(',')}) ORDER BY id ASC`,
        ids
      );
      const grouped = items.reduce((acc, item) => {
        (acc[item.order_id] = acc[item.order_id] || []).push(item);
        return acc;
      }, {});
      orders.forEach((order) => {
        order.items = grouped[order.id] || [];
      });
    }

    res.json(orders);
  } catch (err) {
    console.error('GET /api/orders', err);
    res.status(500).json({ message: 'Gagal mengambil data order', error: err.message });
  }
});

// GET tracking berdasarkan kode tracking ATAU plat nomor (data terbaru)
app.get('/api/orders/track/:keyword', async (req, res) => {
  try {
    const rawKeyword = String(req.params.keyword || '').trim();
    if (!rawKeyword) {
      return res.status(400).json({ message: 'Kata kunci wajib diisi' });
    }

    const plat = normalizePlat(rawKeyword);
    const [orders] = await pool.query(
      `SELECT * FROM service_orders
       WHERE kode_tracking = ?
          OR REPLACE(UPPER(plat_nomor), ' ', '') = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [rawKeyword, plat]
    );

    if (orders.length === 0) {
      return res.status(404).json({ message: 'Data servis tidak ditemukan' });
    }

    const order = orders[0];
    const [items] = await pool.query(
      'SELECT * FROM service_items WHERE order_id = ? ORDER BY id ASC',
      [order.id]
    );

    res.json({ ...order, items });
  } catch (err) {
    console.error('GET /api/orders/track', err);
    res.status(500).json({ message: 'Gagal mencari data tracking', error: err.message });
  }
});

// GET cek riwayat kendaraan berdasarkan plat (auto-fill)
app.get('/api/vehicles/:plat', async (req, res) => {
  try {
    const plat = normalizePlat(req.params.plat);
    if (!plat) {
      return res.status(400).json({ message: 'Plat nomor wajib diisi' });
    }

    const [rows] = await pool.query(
      `SELECT nama_pelanggan, plat_nomor, tipe_motor, km_masuk
       FROM service_orders
       WHERE REPLACE(UPPER(plat_nomor), ' ', '') = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [plat]
    );

    if (rows.length === 0) {
      return res.status(404).json({ message: 'Kendaraan belum pernah terdaftar' });
    }

    res.json(rows[0]);
  } catch (err) {
    console.error('GET /api/vehicles', err);
    res.status(500).json({ message: 'Gagal mengecek plat nomor', error: err.message });
  }
});

// GET semua sparepart / oli
app.get('/api/spareparts', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM spareparts ORDER BY category ASC, name ASC'
    );
    res.json(rows);
  } catch (err) {
    console.error('GET /api/spareparts', err);
    res.status(500).json({ message: 'Gagal mengambil data sparepart', error: err.message });
  }
});

// POST tambah sparepart / oli baru
app.post('/api/spareparts', async (req, res) => {
  try {
    const { name, category, price, stock } = req.body || {};
    const normalizedCategory = normalizeCategory(category);

    if (!name || !String(name).trim() || !normalizedCategory) {
      return res.status(400).json({ message: 'Nama dan kategori item wajib diisi dengan benar' });
    }

    const parsedPrice = parseInt(price, 10);
    const parsedStock = parseInt(stock === undefined || stock === '' ? 0 : stock, 10);

    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({ message: 'Harga harus berupa angka valid' });
    }
    if (Number.isNaN(parsedStock) || parsedStock < 0) {
      return res.status(400).json({ message: 'Stok harus berupa angka valid' });
    }

    const [result] = await pool.query(
      'INSERT INTO spareparts (name, category, price, stock) VALUES (?, ?, ?, ?)',
      [String(name).trim(), normalizedCategory, parsedPrice, parsedStock]
    );

    const [rows] = await pool.query('SELECT * FROM spareparts WHERE id = ?', [result.insertId]);
    res.status(201).json(rows[0]);
  } catch (err) {
    console.error('POST /api/spareparts', err);
    res.status(500).json({ message: 'Gagal menambah sparepart', error: err.message });
  }
});

// PUT ubah data sparepart / oli (nama, kategori, stok, harga)
app.put('/api/spareparts/:id', async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) {
      return res.status(400).json({ message: 'ID item tidak valid' });
    }

    const [existingRows] = await pool.query('SELECT * FROM spareparts WHERE id = ?', [id]);
    if (existingRows.length === 0) {
      return res.status(404).json({ message: 'Item tidak ditemukan' });
    }

    const current = existingRows[0];
    const body = req.body || {};

    const name = body.name === undefined ? current.name : String(body.name).trim();
    if (!name) {
      return res.status(400).json({ message: 'Nama item wajib diisi' });
    }

    const category =
      body.category === undefined ? current.category : normalizeCategory(body.category);
    if (!category) {
      return res.status(400).json({ message: 'Kategori item tidak valid' });
    }

    const parsedPrice = parseInt(body.price === undefined ? current.price : body.price, 10);
    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({ message: 'Harga harus berupa angka valid' });
    }

    const parsedStock = parseInt(body.stock === undefined ? current.stock : body.stock, 10);
    if (Number.isNaN(parsedStock) || parsedStock < 0) {
      return res.status(400).json({ message: 'Stok harus berupa angka valid' });
    }

    await pool.query(
      'UPDATE spareparts SET name = ?, category = ?, price = ?, stock = ? WHERE id = ?',
      [name, category, parsedPrice, parsedStock, id]
    );

    const [rows] = await pool.query('SELECT * FROM spareparts WHERE id = ?', [id]);
    res.json(rows[0]);
  } catch (err) {
    console.error('PUT /api/spareparts/:id', err);
    res.status(500).json({ message: 'Gagal mengubah item stok', error: err.message });
  }
});

// DELETE hapus sparepart / oli
app.delete('/api/spareparts/:id', async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id)) {
    return res.status(400).json({ message: 'ID item tidak valid' });
  }

  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const [existingRows] = await conn.query('SELECT id FROM spareparts WHERE id = ?', [id]);
    if (existingRows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ message: 'Item tidak ditemukan' });
    }

    // Lepaskan relasi item servis lama agar riwayat tetap utuh.
    await conn.query('UPDATE service_items SET sparepart_id = NULL WHERE sparepart_id = ?', [id]);
    await conn.query('DELETE FROM spareparts WHERE id = ?', [id]);

    await conn.commit();
    res.json({ message: 'Item stok berhasil dihapus', id });
  } catch (err) {
    await conn.rollback();
    console.error('DELETE /api/spareparts/:id', err);
    res.status(500).json({ message: 'Gagal menghapus item stok', error: err.message });
  } finally {
    conn.release();
  }
});

// PUT restock sparepart / oli
app.put('/api/spareparts/:id/restock', async (req, res) => {
  try {
    const { id } = req.params;
    const qty = parseInt((req.body || {}).qty, 10);

    if (Number.isNaN(qty) || qty <= 0) {
      return res.status(400).json({ message: 'Jumlah restock harus lebih dari 0' });
    }

    const [result] = await pool.query(
      'UPDATE spareparts SET stock = stock + ? WHERE id = ?',
      [qty, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Item tidak ditemukan' });
    }

    const [rows] = await pool.query('SELECT * FROM spareparts WHERE id = ?', [id]);
    res.json(rows[0]);
  } catch (err) {
    console.error('PUT restock', err);
    res.status(500).json({ message: 'Gagal menambah stok', error: err.message });
  }
});

// POST buat order baru
app.post('/api/orders', async (req, res) => {
  try {
    const { nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan } = req.body;

    if (!nama_pelanggan || !plat_nomor || !tipe_motor || km_masuk === undefined || km_masuk === null) {
      return res.status(400).json({
        message: 'Nama pelanggan, plat nomor, tipe motor, dan KM masuk wajib diisi',
      });
    }

    const km = parseInt(km_masuk, 10);
    if (Number.isNaN(km) || km < 0) {
      return res.status(400).json({ message: 'KM masuk harus berupa angka valid' });
    }

    const kode = await generateTrackingCode();

    const [result] = await pool.query(
      `INSERT INTO service_orders
        (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, total_biaya, status)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'Antre')`,
      [
        kode,
        String(nama_pelanggan).trim(),
        formatPlat(plat_nomor),
        String(tipe_motor).trim(),
        km,
        keluhan ? String(keluhan).trim() : null,
      ]
    );

    const order = await getOrderWithItems(result.insertId);
    res.status(201).json(order);
  } catch (err) {
    console.error('POST /api/orders', err);
    res.status(500).json({ message: 'Gagal membuat order servis', error: err.message });
  }
});

// POST booking online pelanggan
app.post('/api/bookings', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const body = req.body || {};
    const customerName = String(body.customer_name ?? body.nama_pelanggan ?? '').trim();
    const plateNumber = String(body.plate_number ?? body.plat_nomor ?? '').trim();
    const vehicleType = String(body.vehicle_type ?? body.tipe_motor ?? '').trim();
    const bookingDate = body.booking_date ? String(body.booking_date).trim() : '';
    const complaint = body.complaint ?? body.keluhan ?? null;
    const oilIdRaw = body.oil_id ?? body.oilId;
    const tireIdRaw = body.tire_id ?? body.tireId;

    if (!customerName || !plateNumber || !vehicleType || !bookingDate) {
      return res.status(400).json({
        message: 'Nama pelanggan, plat nomor, tipe motor, dan jadwal kedatangan wajib diisi',
      });
    }

    const kode = await generateTrackingCode();

    await conn.beginTransaction();

    const [result] = await conn.query(
      `INSERT INTO service_orders
        (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan, booking_date, total_biaya, status)
       VALUES (?, ?, ?, ?, 0, ?, ?, 0, 'Booking')`,
      [
        kode,
        customerName,
        formatPlat(plateNumber),
        vehicleType,
        complaint ? String(complaint).trim() : null,
        bookingDate,
      ]
    );

    const orderId = result.insertId;

    if (oilIdRaw !== undefined && oilIdRaw !== null && oilIdRaw !== '') {
      const oilId = parseInt(oilIdRaw, 10);
      if (Number.isNaN(oilId)) {
        await conn.rollback();
        return res.status(400).json({ message: 'Paket oli tidak valid' });
      }

      const [oilRows] = await conn.query(
        'SELECT id, name, price, stock FROM spareparts WHERE id = ?',
        [oilId]
      );

      if (oilRows.length === 0) {
        await conn.rollback();
        return res.status(400).json({ message: 'Paket oli tidak ditemukan' });
      }

      const oil = oilRows[0];
      if (Number(oil.stock) <= 0) {
        await conn.rollback();
        return res.status(400).json({
          error: 'Stok sparepart tidak mencukupi',
          message: 'Stok oli tidak tersedia',
        });
      }

      await conn.query('UPDATE spareparts SET stock = stock - 1 WHERE id = ?', [oilId]);
      await conn.query(
        'INSERT INTO service_items (order_id, nama_item, harga, qty, sparepart_id) VALUES (?, ?, ?, 1, ?)',
        [orderId, oil.name, oil.price, oilId]
      );
      await recalculateTotal(orderId, conn);
    }

    if (tireIdRaw !== undefined && tireIdRaw !== null && tireIdRaw !== '') {
      const tireId = parseInt(tireIdRaw, 10);
      if (Number.isNaN(tireId)) {
        await conn.rollback();
        return res.status(400).json({ message: 'Pilihan ban tidak valid' });
      }

      const [tireRows] = await conn.query(
        'SELECT id, name, price, stock FROM spareparts WHERE id = ?',
        [tireId]
      );

      if (tireRows.length === 0) {
        await conn.rollback();
        return res.status(400).json({ message: 'Ban tidak ditemukan' });
      }

      const tire = tireRows[0];
      if (Number(tire.stock) <= 0) {
        await conn.rollback();
        return res.status(400).json({
          error: 'Stok sparepart tidak mencukupi',
          message: 'Stok ban tidak tersedia',
        });
      }

      await conn.query('UPDATE spareparts SET stock = stock - 1 WHERE id = ?', [tireId]);
      await conn.query(
        'INSERT INTO service_items (order_id, nama_item, harga, qty, sparepart_id) VALUES (?, ?, ?, 1, ?)',
        [orderId, tire.name, tire.price, tireId]
      );
      await recalculateTotal(orderId, conn);
    }

    await conn.commit();

    const order = await getOrderWithItems(orderId);
    res.status(201).json({ success: true, tracking_code: kode, order });
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      /* abaikan rollback yang gagal */
    }
    console.error('POST /api/bookings', err);
    res.status(500).json({ message: 'Gagal membuat booking servis', error: err.message });
  } finally {
    conn.release();
  }
});

// PATCH ubah status
app.patch('/api/orders/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    if (!VALID_STATUS.includes(status)) {
      return res.status(400).json({ message: 'Status tidak valid' });
    }

    const [result] = await pool.query('UPDATE service_orders SET status = ? WHERE id = ?', [status, id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Order tidak ditemukan' });
    }

    const order = await getOrderWithItems(id);
    res.json(order);
  } catch (err) {
    console.error('PATCH status', err);
    res.status(500).json({ message: 'Gagal mengubah status', error: err.message });
  }
});

// DELETE hapus order
app.delete('/api/orders/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const [result] = await pool.query('DELETE FROM service_orders WHERE id = ?', [id]);
    if (result.affectedRows === 0) {
      return res.status(404).json({ message: 'Order tidak ditemukan' });
    }
    res.json({ message: 'Order berhasil dihapus' });
  } catch (err) {
    console.error('DELETE order', err);
    res.status(500).json({ message: 'Gagal menghapus order', error: err.message });
  }
});

// POST hapus banyak order sekaligus (bulk delete)
app.post('/api/orders/bulk-delete', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const rawIds = (req.body || {}).ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ message: 'Daftar ID order wajib diisi' });
    }

    const ids = [...new Set(
      rawIds
        .map((id) => parseInt(id, 10))
        .filter((id) => Number.isInteger(id) && id > 0)
    )];

    if (ids.length === 0) {
      return res.status(400).json({ message: 'Daftar ID order tidak valid' });
    }

    const placeholders = ids.map(() => '?').join(',');

    await conn.beginTransaction();
    await conn.query(`DELETE FROM service_items WHERE order_id IN (${placeholders})`, ids);
    const [result] = await conn.query(
      `DELETE FROM service_orders WHERE id IN (${placeholders})`,
      ids
    );
    await conn.commit();

    res.json({ success: true, deletedCount: result.affectedRows });
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      /* abaikan rollback yang gagal */
    }
    console.error('POST /api/orders/bulk-delete', err);
    res.status(500).json({ message: 'Gagal menghapus order terpilih', error: err.message });
  } finally {
    conn.release();
  }
});

// POST tambah item (dengan pengurangan stok otomatis)
app.post('/api/orders/:id/items', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { id } = req.params;
    const body = req.body || {};
    const rawName = body.item_name ?? body.nama_item;
    const rawPrice = body.price ?? body.harga;
    const rawQty = body.qty ?? 1;
    const sparepartIdRaw = body.sparepart_id ?? body.sparepartId;

    const [orderRows] = await conn.query('SELECT id FROM service_orders WHERE id = ?', [id]);
    if (orderRows.length === 0) {
      return res.status(404).json({ message: 'Order tidak ditemukan' });
    }

    const qty = parseInt(rawQty, 10);
    if (Number.isNaN(qty) || qty <= 0) {
      return res.status(400).json({ message: 'Qty harus berupa angka lebih dari 0' });
    }

    let itemName = rawName;
    let price = rawPrice;
    let sparepartId = null;

    if (sparepartIdRaw !== undefined && sparepartIdRaw !== null && sparepartIdRaw !== '') {
      sparepartId = parseInt(sparepartIdRaw, 10);
      if (Number.isNaN(sparepartId)) {
        return res.status(400).json({ message: 'Sparepart tidak valid' });
      }

      const [spRows] = await conn.query(
        'SELECT id, name, price, stock FROM spareparts WHERE id = ?',
        [sparepartId]
      );

      if (spRows.length === 0) {
        return res.status(400).json({ message: 'Sparepart tidak ditemukan' });
      }

      const sparepart = spRows[0];
      if (Number(sparepart.stock) < qty) {
        return res.status(400).json({
          error: 'Stok sparepart tidak mencukupi',
          message: 'Stok sparepart tidak mencukupi',
        });
      }

      if (!itemName || !String(itemName).trim()) {
        itemName = sparepart.name;
      }
      if (price === undefined || price === null || price === '') {
        price = sparepart.price;
      }
    }

    if (!itemName || !String(itemName).trim() || price === undefined || price === null || price === '') {
      return res.status(400).json({ message: 'Nama item dan harga wajib diisi' });
    }

    const parsedPrice = parseInt(price, 10);
    if (Number.isNaN(parsedPrice) || parsedPrice < 0) {
      return res.status(400).json({ message: 'Harga harus berupa angka valid' });
    }

    await conn.beginTransaction();

    if (sparepartId !== null) {
      await conn.query('UPDATE spareparts SET stock = stock - ? WHERE id = ?', [qty, sparepartId]);
    }

    await conn.query(
      'INSERT INTO service_items (order_id, nama_item, harga, qty, sparepart_id) VALUES (?, ?, ?, ?, ?)',
      [id, String(itemName).trim(), parsedPrice, qty, sparepartId]
    );

    await recalculateTotal(id, conn);
    await conn.commit();

    const order = await getOrderWithItems(id);
    res.status(201).json(order);
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      /* abaikan rollback yang gagal */
    }
    console.error('POST items', err);
    res.status(500).json({ message: 'Gagal menambah item', error: err.message });
  } finally {
    conn.release();
  }
});

// DELETE hapus item (mengembalikan stok jika terkait sparepart)
app.delete('/api/items/:itemId', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const { itemId } = req.params;
    const [itemRows] = await conn.query(
      'SELECT order_id, sparepart_id, qty FROM service_items WHERE id = ?',
      [itemId]
    );

    if (itemRows.length === 0) {
      return res.status(404).json({ message: 'Item tidak ditemukan' });
    }

    const orderId = itemRows[0].order_id;
    const sparepartId = itemRows[0].sparepart_id;
    const qty = Number(itemRows[0].qty) || 1;

    await conn.beginTransaction();

    if (sparepartId !== null && sparepartId !== undefined) {
      await conn.query('UPDATE spareparts SET stock = stock + ? WHERE id = ?', [qty, sparepartId]);
    }

    await conn.query('DELETE FROM service_items WHERE id = ?', [itemId]);
    await recalculateTotal(orderId, conn);
    await conn.commit();

    const order = await getOrderWithItems(orderId);
    res.json(order);
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      /* abaikan rollback yang gagal */
    }
    console.error('DELETE item', err);
    res.status(500).json({ message: 'Gagal menghapus item', error: err.message });
  } finally {
    conn.release();
  }
});

// POST login admin
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};

  if (username === 'admin' && password === 'admin123') {
    return res.json({ success: true, user: 'Admin Utama' });
  }

  return res.status(401).json({ success: false, message: 'Username atau password salah' });
});

// Fallback: arahkan rute non-API ke index
app.get(/^\/(?!api).*/, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

initDatabase()
  .then(() => console.log('Skema database IQgarage siap.'))
  .catch((err) => console.error('Gagal inisialisasi database:', err.message));

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`IQgarage server berjalan di http://localhost:${PORT}`);
  });
}

module.exports = app;
