require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const { createClient } = require('@libsql/client');

const app = express();
const PORT = process.env.PORT || 3000;

// Semua respons API tidak boleh disimpan cache browser/CDN agar data order
// dan stok selalu segar, termasuk di browser mobile (Brave iOS).
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  next();
});

app.use(cors());
app.use(express.json());
app.use(
  express.static(path.join(__dirname, 'public'), {
    setHeaders: (res, filePath) => {
      if (/\.(html|js|css)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      }
    },
  })
);

/*
 * Koneksi Turso Cloud SQLite (@libsql/client):
 * - TURSO_DATABASE_URL (+ TURSO_AUTH_TOKEN) -> Turso Cloud, persisten & sinkron
 *   di semua perangkat saat di-deploy di Vercel.
 * - Tanpa env tersebut -> fallback file lokal ./iqgarage.db untuk development.
 */
const TURSO_DATABASE_URL = process.env.TURSO_DATABASE_URL;
const LOCAL_DB_URL = 'file:./iqgarage.db';

const client = createClient({
  url: TURSO_DATABASE_URL || LOCAL_DB_URL,
  ...(TURSO_DATABASE_URL
    ? { authToken: process.env.TURSO_AUTH_TOKEN }
    : { timeout: 5000 }),
});

console.log(`[DB] libSQL: ${TURSO_DATABASE_URL ? 'Turso Cloud' : LOCAL_DB_URL}`);

function toArgs(params) {
  if (params === undefined || params === null) return [];
  const args = Array.isArray(params) ? params : [params];
  return args.map((value) => (value === undefined ? null : value));
}

function normalizeRow(row) {
  const result = {};
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === 'bigint') {
      result[key] = Number(value);
    } else if (value instanceof ArrayBuffer) {
      result[key] = Buffer.from(value).toString('base64');
    } else {
      result[key] = value;
    }
  }
  return result;
}

function mapResultSet(result) {
  if (result.columns.length > 0) {
    return [result.rows.map(normalizeRow)];
  }
  return [
    {
      insertId:
        result.lastInsertRowid === undefined ? 0 : Number(result.lastInsertRowid),
      affectedRows: result.rowsAffected,
      changes: result.rowsAffected,
    },
  ];
}

async function executeStatement(executor, sql, params) {
  const result = await executor.execute({ sql, args: toArgs(params) });
  return mapResultSet(result);
}

function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let beginDepth = 0;
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      const stop = end === -1 ? sql.length : end + 1;
      if (current.trim()) current += sql.slice(i, stop);
      i = stop;
      continue;
    }

    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const stop = end === -1 ? sql.length : end + 2;
      if (current.trim()) current += sql.slice(i, stop);
      i = stop;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      current += sql.slice(i, j);
      i = j;
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j += 1;
      const word = sql.slice(i, j).toUpperCase();
      if (word === 'BEGIN') beginDepth += 1;
      else if (word === 'END' && beginDepth > 0) beginDepth -= 1;
      current += sql.slice(i, j);
      i = j;
      continue;
    }

    if (ch === ';' && beginDepth === 0) {
      if (current.trim()) statements.push(current.trim());
      current = '';
      i += 1;
      continue;
    }

    current += ch;
    i += 1;
  }

  if (current.trim()) statements.push(current.trim());
  return statements;
}

/*
 * @libsql/client bersifat asynchronous. Kunci ini menjamin satu handler
 * (termasuk seluruh transaksi BEGIN..COMMIT) selesai sebelum handler lain
 * menyentuh database, agar transaksi tidak saling mengganggu.
 */
let dbLock = Promise.resolve();

async function withDbLock(fn) {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const previous = dbLock;
  dbLock = previous.then(() => gate);
  await previous;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function acquireDbLock() {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const previous = dbLock;
  dbLock = previous.then(() => gate);
  await previous;
  return release;
}

async function runQuery(sql, params) {
  return withDbLock(() => executeStatement(client, sql, params));
}

async function runScript(sql) {
  const statements = splitSqlStatements(sql);
  return withDbLock(async () => {
    for (const statement of statements) {
      await client.execute({ sql: statement });
    }
  });
}

async function fetchAll(sql, params) {
  const [rows] = await runQuery(sql, params);
  return rows;
}

async function fetchOne(sql, params) {
  const rows = await fetchAll(sql, params);
  return rows[0] || null;
}

async function safePragma(sql) {
  try {
    await client.execute({ sql: `PRAGMA ${sql}` });
  } catch (err) {
    console.warn(`[DB] PRAGMA ${sql} diabaikan:`, err.message);
  }
}

function createConnection() {
  let releaseLock = null;
  let tx = null;
  let released = false;

  const unlock = () => {
    if (released) return;
    released = true;
    if (tx) {
      const pendingTx = tx;
      tx = null;
      pendingTx.rollback().catch(() => {});
    }
    if (releaseLock) {
      const release = releaseLock;
      releaseLock = null;
      release();
    }
  };

  const query = (sql, params) => executeStatement(tx || client, sql, params);

  return {
    query,
    execute: query,
    beginTransaction: async () => {
      if (!releaseLock) releaseLock = await acquireDbLock();
      if (!tx) tx = await client.transaction('write');
    },
    commit: async () => {
      try {
        if (tx) {
          const currentTx = tx;
          tx = null;
          await currentTx.commit();
        }
      } finally {
        unlock();
      }
    },
    rollback: async () => {
      try {
        if (tx) {
          const currentTx = tx;
          tx = null;
          await currentTx.rollback();
        }
      } finally {
        unlock();
      }
    },
    release: unlock,
  };
}

const pool = {
  query: (sql, params) => runQuery(sql, params),
  execute: (sql, params) => runQuery(sql, params),
  getConnection: async () => createConnection(),
};

const VALID_STATUS = ['Antre', 'Dikerjakan', 'Selesai', 'Booking', 'Dibatalkan'];
const VALID_CATEGORIES = ['Oli', 'Sparepart', 'Jasa'];

/* ============================ BOOKING SLOTS ============================ */

const OPERATING_HOURS = { start: 8, end: 17 };
const LATE_TOLERANCE_MINUTES = 10;
const BOOKING_SLOTS = Array.from(
  { length: OPERATING_HOURS.end - OPERATING_HOURS.start + 1 },
  (_, index) => `${String(OPERATING_HOURS.start + index).padStart(2, '0')}:00`
);

function padNumber(value) {
  return String(value).padStart(2, '0');
}

function localDateString(date = new Date()) {
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())}`;
}

function isValidDateString(value) {
  const raw = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const parsed = new Date(`${raw}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return false;
  return localDateString(parsed) === raw;
}

function extractBookingDate(value) {
  const raw = String(value ?? '').trim().replace('T', ' ');
  if (!raw) return '';
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : '';
}

function extractBookingTime(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const withDate = raw.match(/(?:T|\s)(\d{1,2}):(\d{2})/);
  if (withDate) return `${padNumber(withDate[1])}:${withDate[2]}`;
  const timeOnly = raw.match(/^(\d{1,2}):(\d{2})/);
  if (timeOnly) return `${padNumber(timeOnly[1])}:${timeOnly[2]}`;
  return '';
}

function normalizeSlotTime(value) {
  return String(value ?? '').trim().slice(0, 5);
}

function computeArrivalDeadline(tanggal, jam) {
  if (!tanggal || !jam) return null;
  const deadline = new Date(`${tanggal}T${jam}:00`);
  if (Number.isNaN(deadline.getTime())) return null;
  deadline.setMinutes(deadline.getMinutes() + LATE_TOLERANCE_MINUTES);
  return `${localDateString(deadline)} ${padNumber(deadline.getHours())}:${padNumber(
    deadline.getMinutes()
  )}:00`;
}

function validateBookingSlot(tanggal, jam) {
  if (!tanggal && !jam) return null;
  if (!tanggal || !jam) {
    return 'Tanggal dan slot jam booking wajib dipilih bersama.';
  }
  if (!isValidDateString(tanggal)) {
    return 'Tanggal booking tidak valid.';
  }
  if (!BOOKING_SLOTS.includes(jam)) {
    return 'Slot jam booking tidak valid.';
  }
  return null;
}

async function findSlotConflict(tanggal, jam, executor = pool, excludeId = null) {
  const params = [tanggal, jam];
  let sql = `SELECT id FROM service_orders
             WHERE tanggal_booking = ?
               AND substr(jam_booking, 1, 5) = ?
               AND status NOT IN ('Dibatalkan', 'Selesai')`;
  if (excludeId !== null && excludeId !== undefined) {
    sql += ' AND id <> ?';
    params.push(excludeId);
  }
  sql += ' LIMIT 1';
  const [rows] = await executor.query(sql, params);
  return rows.length > 0;
}

function normalizeCategory(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  return VALID_CATEGORIES.find((category) => category.toLowerCase() === raw.toLowerCase()) || null;
}

/* ============================ SCHEMA ============================ */

const SCHEMA_FILE = path.join(__dirname, 'database.sql');

async function ensureColumns(table, columns) {
  const existing = (await fetchAll(`PRAGMA table_info(${table})`)).map((col) => col.name);

  for (const [name, definition] of Object.entries(columns)) {
    if (!existing.includes(name)) {
      await runQuery(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
    }
  }
}

const SERVICE_ORDERS_TABLE_SQL = `
  CREATE TABLE service_orders (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    kode_tracking    TEXT UNIQUE NOT NULL,
    nama_pelanggan   TEXT NOT NULL,
    plat_nomor       TEXT NOT NULL,
    tipe_motor       TEXT NOT NULL,
    km_masuk         INTEGER NOT NULL,
    keluhan          TEXT,
    booking_date     TEXT,
    tanggal_booking  TEXT,
    jam_booking      TEXT,
    batas_kedatangan TEXT,
    catatan_status   TEXT,
    total_biaya      INTEGER DEFAULT 0,
    status           TEXT NOT NULL DEFAULT 'Antre'
                     CHECK (status IN ('Antre', 'Dikerjakan', 'Selesai', 'Booking', 'Dibatalkan')),
    created_at       TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
    updated_at       TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
  );
`;

async function migrateServiceOrdersStatusCheck() {
  const tableRow = await fetchOne(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'service_orders'"
  );

  if (!tableRow || !tableRow.sql || /Dibatalkan/i.test(tableRow.sql)) {
    return;
  }

  const existingColumns = new Set(
    (await fetchAll('PRAGMA table_info(service_orders)')).map((col) => col.name)
  );
  const copyColumns = [
    'id',
    'kode_tracking',
    'nama_pelanggan',
    'plat_nomor',
    'tipe_motor',
    'km_masuk',
    'keluhan',
    'booking_date',
    'tanggal_booking',
    'jam_booking',
    'batas_kedatangan',
    'catatan_status',
    'total_biaya',
    'status',
    'created_at',
    'updated_at',
  ].filter((column) => existingColumns.has(column));
  const columnList = copyColumns.join(', ');
  const legacyTable = 'service_orders_legacy_migration';

  await withDbLock(async () => {
    await safePragma('foreign_keys = OFF');
    await safePragma('legacy_alter_table = ON');
    const tx = await client.transaction('write');
    try {
      await tx.execute({ sql: `ALTER TABLE service_orders RENAME TO ${legacyTable}` });
      await tx.execute({ sql: SERVICE_ORDERS_TABLE_SQL });
      await tx.execute({
        sql: `INSERT INTO service_orders (${columnList})
              SELECT ${columnList} FROM ${legacyTable}`,
      });
      await tx.execute({ sql: `DROP TABLE ${legacyTable}` });
      await tx.commit();
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    } finally {
      await safePragma('legacy_alter_table = OFF');
      await safePragma('foreign_keys = ON');
    }
  });
}

/*
 * Perbaikan untuk database yang sempat rusak akibat migrasi lama: foreign key
 * service_items bisa menunjuk ke tabel sementara yang sudah dihapus. Fungsi ini
 * membangun ulang service_items dengan relasi yang benar tanpa kehilangan data.
 */
async function repairServiceItemsForeignKey() {
  const fks = await fetchAll('PRAGMA foreign_key_list(service_items)');
  if (fks.length === 0) return;

  const checks = await Promise.all(
    fks.map((fk) =>
      fetchOne("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", [fk.table])
    )
  );
  if (!checks.some((target) => !target)) return;

  const existingColumns = (await fetchAll('PRAGMA table_info(service_items)')).map(
    (col) => col.name
  );
  const copyColumns = ['id', 'order_id', 'nama_item', 'harga', 'qty', 'sparepart_id'].filter(
    (column) => existingColumns.includes(column)
  );
  const columnList = copyColumns.join(', ');
  const legacyTable = 'service_items_fk_repair';

  await withDbLock(async () => {
    await safePragma('foreign_keys = OFF');
    const tx = await client.transaction('write');
    try {
      await tx.execute({ sql: `ALTER TABLE service_items RENAME TO ${legacyTable}` });
      await tx.execute({
        sql: `
          CREATE TABLE service_items (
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
        `,
      });
      await tx.execute({
        sql: `INSERT INTO service_items (${columnList})
              SELECT ${columnList} FROM ${legacyTable}`,
      });
      await tx.execute({ sql: `DROP TABLE ${legacyTable}` });
      await tx.commit();
      console.log('Relasi foreign key service_items diperbaiki.');
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    } finally {
      await safePragma('foreign_keys = ON');
    }
  });
}

async function initDatabase() {
  // Pisahkan DDL (selalu idempotent) dari data contoh agar seed/UPDATE total
  // tidak pernah dijalankan ulang di atas database yang sudah terisi.
  const schemaSql = fs.existsSync(SCHEMA_FILE) ? fs.readFileSync(SCHEMA_FILE, 'utf8') : '';
  const seedMarker = '-- Data contoh realistis';
  const markerIndex = schemaSql.indexOf(seedMarker);
  const ddlSql = markerIndex === -1 ? schemaSql : schemaSql.slice(0, markerIndex);
  const sampleDataSql = markerIndex === -1 ? '' : schemaSql.slice(markerIndex);

  const existingOrdersTable = await fetchOne(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'service_orders'"
  );
  const wasFreshDatabase = !existingOrdersTable;

  if (ddlSql) {
    // Database lama bisa saja belum punya kolom booking sehingga index pada
    // database.sql gagal dibuat. Abaikan dulu, kolom akan ditambahkan di bawah
    // lalu skema dijalankan ulang.
    try {
      await runScript(ddlSql);
    } catch (err) {
      console.warn('Skema awal belum lengkap, melanjutkan migrasi:', err.message);
    }
  }

  // Kompatibilitas untuk file database lama yang belum punya kolom baru.
  await ensureColumns('service_orders', {
    booking_date: 'TEXT',
    tanggal_booking: 'TEXT',
    jam_booking: 'TEXT',
    batas_kedatangan: 'TEXT',
    catatan_status: 'TEXT',
  });
  await ensureColumns('service_items', {
    sparepart_id: 'INTEGER',
    qty: 'INTEGER NOT NULL DEFAULT 1',
  });

  // Pulihkan relasi foreign key service_items bila database lama sempat rusak.
  await repairServiceItemsForeignKey();

  // Izinkan status "Dibatalkan" pada database lama.
  await migrateServiceOrdersStatusCheck();

  // Pastikan index & trigger tetap ada setelah tabel dibangun ulang.
  if (ddlSql) {
    await runScript(ddlSql);
  }

  // Seed data contoh HANYA pada database yang benar-benar baru, agar data yang
  // sudah ada (atau sengaja dihapus) di Turso tidak pernah muncul lagi.
  const [orderCount] = await pool.query('SELECT COUNT(*) AS total FROM service_orders');
  if (wasFreshDatabase && Number(orderCount[0].total) === 0 && sampleDataSql) {
    await runScript(sampleDataSql);
    console.log('[DB] Seed data contoh awal dijalankan (database baru).');
  }

  // Lengkapi data booking lama yang hanya punya booking_date.
  await runQuery(`
    UPDATE service_orders
    SET tanggal_booking = substr(replace(booking_date, 'T', ' '), 1, 10),
        jam_booking = substr(replace(booking_date, 'T', ' '), 12, 5)
    WHERE (tanggal_booking IS NULL OR tanggal_booking = '')
      AND booking_date IS NOT NULL
      AND length(replace(booking_date, 'T', ' ')) >= 16
  `);

  await runQuery(`
    UPDATE service_orders
    SET batas_kedatangan = datetime(tanggal_booking || ' ' || jam_booking, '+10 minutes')
    WHERE (batas_kedatangan IS NULL OR batas_kedatangan = '')
      AND tanggal_booking IS NOT NULL
      AND tanggal_booking <> ''
      AND jam_booking IS NOT NULL
      AND jam_booking <> ''
  `);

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

let databaseReady = null;

function ensureDatabaseReady() {
  if (!databaseReady) {
    databaseReady = initDatabase().catch((err) => {
      databaseReady = null;
      throw err;
    });
  }
  return databaseReady;
}

// Tunggu inisialisasi skema + seed selesai sebelum melayani request API.
// Skema idempotent ini aman dijalankan pada setiap cold start Vercel.
app.use('/api', async (req, res, next) => {
  try {
    await ensureDatabaseReady();
    next();
  } catch (err) {
    console.error('Inisialisasi database gagal:', err);
    res.status(500).json({ message: 'Database belum siap', error: err.message });
  }
});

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

// GET daftar slot jam booking untuk tanggal tertentu
app.get('/api/slots', async (req, res) => {
  try {
    const tanggal = String(req.query.tanggal || '').trim() || localDateString();
    if (!isValidDateString(tanggal)) {
      return res.status(400).json({ message: 'Format tanggal harus YYYY-MM-DD' });
    }

    const [rows] = await pool.query(
      `SELECT id, kode_tracking, jam_booking
       FROM service_orders
       WHERE tanggal_booking = ?
         AND jam_booking IS NOT NULL
         AND jam_booking <> ''
         AND status NOT IN ('Dibatalkan', 'Selesai')
       ORDER BY jam_booking ASC`,
      [tanggal]
    );

    const booked = new Map();
    for (const row of rows) {
      const jam = normalizeSlotTime(row.jam_booking);
      if (!booked.has(jam)) booked.set(jam, row);
    }

    const slots = BOOKING_SLOTS.map((jam) => {
      const order = booked.get(jam);
      return {
        jam,
        status: order ? 'Penuh / Sudah Dibooking' : 'Tersedia',
        tersedia: !order,
        kode_tracking: order ? order.kode_tracking : null,
      };
    });

    res.json({
      tanggal,
      jam_operasional: {
        buka: BOOKING_SLOTS[0],
        tutup: BOOKING_SLOTS[BOOKING_SLOTS.length - 1],
      },
      toleransi_menit: LATE_TOLERANCE_MINUTES,
      slots,
    });
  } catch (err) {
    console.error('GET /api/slots', err);
    res.status(500).json({ message: 'Gagal mengambil slot booking', error: err.message });
  }
});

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

// POST buat order baru (beserta item gudang & pengurangan stok otomatis)
app.post('/api/orders', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const body = req.body || {};
    const { nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan } = body;

    const tanggalBooking = extractBookingDate(
      body.tanggal_booking ?? body.tanggalBooking ?? body.booking_date
    );
    const jamBooking = extractBookingTime(
      body.jam_booking ?? body.jamBooking ?? body.booking_date
    );

    if (!nama_pelanggan || !plat_nomor || !tipe_motor || km_masuk === undefined || km_masuk === null) {
      return res.status(400).json({
        message: 'Nama pelanggan, plat nomor, tipe motor, dan KM masuk wajib diisi',
      });
    }

    const km = parseInt(km_masuk, 10);
    if (Number.isNaN(km) || km < 0) {
      return res.status(400).json({ message: 'KM masuk harus berupa angka valid' });
    }

    const bookingSlotError = validateBookingSlot(tanggalBooking, jamBooking);
    if (bookingSlotError) {
      return res.status(400).json({ message: bookingSlotError });
    }

    const rawItems = Array.isArray(body.items)
      ? body.items
      : Array.isArray(body.spareparts)
        ? body.spareparts
        : [];

    const itemMap = new Map();
    for (const raw of rawItems) {
      const entry = raw || {};
      const sparepartId = parseInt(entry.sparepart_id ?? entry.sparepartId ?? entry.id, 10);
      const qty = parseInt(entry.qty ?? entry.quantity, 10);

      if (!Number.isInteger(sparepartId) || sparepartId <= 0) {
        return res.status(400).json({ message: 'Barang gudang yang dipilih tidak valid' });
      }
      if (!Number.isInteger(qty) || qty <= 0) {
        return res.status(400).json({ message: 'Jumlah (qty) barang harus lebih dari 0' });
      }

      let hargaSatuan = null;
      const rawPrice = entry.harga_satuan ?? entry.harga ?? entry.price;
      if (rawPrice !== undefined && rawPrice !== null && rawPrice !== '') {
        hargaSatuan = parseInt(rawPrice, 10);
        if (!Number.isInteger(hargaSatuan) || hargaSatuan < 0) {
          return res.status(400).json({ message: 'Harga satuan barang tidak valid' });
        }
      }

      const existing = itemMap.get(sparepartId);
      if (existing) {
        existing.qty += qty;
        if (existing.hargaSatuan === null) existing.hargaSatuan = hargaSatuan;
      } else {
        itemMap.set(sparepartId, { sparepartId, qty, hargaSatuan });
      }
    }

    let biayaJasa = 0;
    const rawJasa = body.biaya_jasa ?? body.jasa_fee ?? body.jasa;
    if (rawJasa !== undefined && rawJasa !== null && rawJasa !== '') {
      biayaJasa = parseInt(rawJasa, 10);
      if (!Number.isInteger(biayaJasa) || biayaJasa < 0) {
        return res.status(400).json({ message: 'Biaya jasa harus berupa angka valid' });
      }
    }

    const jasaName = body.jasa_nama ? String(body.jasa_nama).trim() : 'Jasa Servis';
    const kode = await generateTrackingCode();
    const hasBookingSlot = Boolean(tanggalBooking && jamBooking);
    const orderStatus = hasBookingSlot ? 'Booking' : 'Antre';
    const bookingDateCombined = hasBookingSlot ? `${tanggalBooking} ${jamBooking}` : null;
    const batasKedatangan = hasBookingSlot
      ? computeArrivalDeadline(tanggalBooking, jamBooking)
      : null;
    const catatanStatus = hasBookingSlot ? 'Menunggu kedatangan pelanggan' : null;

    await conn.beginTransaction();

    if (hasBookingSlot && (await findSlotConflict(tanggalBooking, jamBooking, conn))) {
      await conn.rollback();
      return res.status(409).json({
        message: 'Maaf, slot jam tersebut baru saja dibooking pelanggan lain.',
      });
    }

    const [result] = await conn.query(
      `INSERT INTO service_orders
        (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan,
         booking_date, tanggal_booking, jam_booking, batas_kedatangan, catatan_status,
         total_biaya, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        kode,
        String(nama_pelanggan).trim(),
        formatPlat(plat_nomor),
        String(tipe_motor).trim(),
        km,
        keluhan ? String(keluhan).trim() : null,
        bookingDateCombined,
        tanggalBooking || null,
        jamBooking || null,
        batasKedatangan,
        catatanStatus,
        orderStatus,
      ]
    );

    const orderId = result.insertId;

    for (const item of itemMap.values()) {
      const [spRows] = await conn.query(
        'SELECT id, name, price, stock FROM spareparts WHERE id = ?',
        [item.sparepartId]
      );

      if (spRows.length === 0) {
        await conn.rollback();
        return res.status(400).json({
          message: `Barang dengan ID ${item.sparepartId} tidak ditemukan di gudang`,
        });
      }

      const sparepart = spRows[0];
      const stock = Number(sparepart.stock) || 0;

      if (stock < item.qty) {
        await conn.rollback();
        return res.status(400).json({
          error: 'Stok sparepart tidak mencukupi',
          message: `Stok "${sparepart.name}" tidak mencukupi. Tersedia ${stock}, diminta ${item.qty}.`,
        });
      }

      const price =
        item.hargaSatuan === null ? Number(sparepart.price) || 0 : item.hargaSatuan;

      await conn.query('UPDATE spareparts SET stock = stock - ? WHERE id = ?', [
        item.qty,
        item.sparepartId,
      ]);
      await conn.query(
        'INSERT INTO service_items (order_id, nama_item, harga, qty, sparepart_id) VALUES (?, ?, ?, ?, ?)',
        [orderId, sparepart.name, price, item.qty, item.sparepartId]
      );
    }

    if (biayaJasa > 0) {
      await conn.query(
        'INSERT INTO service_items (order_id, nama_item, harga, qty, sparepart_id) VALUES (?, ?, ?, 1, NULL)',
        [orderId, jasaName || 'Jasa Servis', biayaJasa]
      );
    }

    await recalculateTotal(orderId, conn);
    await conn.commit();

    const order = await getOrderWithItems(orderId);
    res.status(201).json(order);
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      /* abaikan rollback yang gagal */
    }
    console.error('POST /api/orders', err);
    res.status(500).json({ message: 'Gagal membuat order servis', error: err.message });
  } finally {
    conn.release();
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
    const tanggalBooking = extractBookingDate(
      body.tanggal_booking ?? body.tanggalBooking ?? body.booking_date
    );
    const jamBooking = extractBookingTime(
      body.jam_booking ?? body.jamBooking ?? body.booking_date
    );
    const complaint = body.complaint ?? body.keluhan ?? null;
    const oilIdRaw = body.oil_id ?? body.oilId;
    const tireIdRaw = body.tire_id ?? body.tireId;

    if (!customerName || !plateNumber || !vehicleType) {
      return res.status(400).json({
        message: 'Nama pelanggan, plat nomor, dan tipe motor wajib diisi',
      });
    }

    const bookingSlotError = validateBookingSlot(tanggalBooking, jamBooking);
    if (bookingSlotError) {
      return res.status(400).json({ message: bookingSlotError });
    }
    if (!tanggalBooking || !jamBooking) {
      return res.status(400).json({
        message: 'Tanggal dan slot jam booking wajib diisi',
      });
    }

    const kode = await generateTrackingCode();
    const bookingDateCombined = `${tanggalBooking} ${jamBooking}`;
    const batasKedatangan = computeArrivalDeadline(tanggalBooking, jamBooking);

    await conn.beginTransaction();

    if (await findSlotConflict(tanggalBooking, jamBooking, conn)) {
      await conn.rollback();
      return res.status(409).json({
        message: 'Maaf, slot jam tersebut baru saja dibooking pelanggan lain.',
      });
    }

    const [result] = await conn.query(
      `INSERT INTO service_orders
        (kode_tracking, nama_pelanggan, plat_nomor, tipe_motor, km_masuk, keluhan,
         booking_date, tanggal_booking, jam_booking, batas_kedatangan, catatan_status,
         total_biaya, status)
       VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, 0, 'Booking')`,
      [
        kode,
        customerName,
        formatPlat(plateNumber),
        vehicleType,
        complaint ? String(complaint).trim() : null,
        bookingDateCombined,
        tanggalBooking,
        jamBooking,
        batasKedatangan,
        'Menunggu kedatangan pelanggan',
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
    const { status, catatan_status } = req.body || {};

    if (!VALID_STATUS.includes(status)) {
      return res.status(400).json({ message: 'Status tidak valid' });
    }

    const [result] =
      catatan_status === undefined
        ? await pool.query('UPDATE service_orders SET status = ? WHERE id = ?', [status, id])
        : await pool.query(
            'UPDATE service_orders SET status = ?, catatan_status = ? WHERE id = ?',
            [status, String(catatan_status || '').trim() || null, id]
          );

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

// DELETE hapus order (mengembalikan stok barang yang terpakai)
app.delete('/api/orders/:id', async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: 'ID order tidak valid' });
    }

    const [orderRows] = await conn.query('SELECT id FROM service_orders WHERE id = ?', [id]);
    if (orderRows.length === 0) {
      return res.status(404).json({ message: 'Order tidak ditemukan' });
    }

    await conn.beginTransaction();

    const [items] = await conn.query(
      'SELECT sparepart_id, qty FROM service_items WHERE order_id = ? AND sparepart_id IS NOT NULL',
      [id]
    );

    for (const item of items) {
      await conn.query('UPDATE spareparts SET stock = stock + ? WHERE id = ?', [
        Number(item.qty) || 1,
        item.sparepart_id,
      ]);
    }

    await conn.query('DELETE FROM service_items WHERE order_id = ?', [id]);
    await conn.query('DELETE FROM service_orders WHERE id = ?', [id]);
    await conn.commit();

    res.json({ message: 'Order berhasil dihapus' });
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      /* abaikan rollback yang gagal */
    }
    console.error('DELETE order', err);
    res.status(500).json({ message: 'Gagal menghapus order', error: err.message });
  } finally {
    conn.release();
  }
});

// POST hapus banyak order sekaligus (bulk delete + kembalikan stok)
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

    const [items] = await conn.query(
      `SELECT sparepart_id, qty FROM service_items
       WHERE order_id IN (${placeholders}) AND sparepart_id IS NOT NULL`,
      ids
    );

    const restoreMap = new Map();
    for (const item of items) {
      const sparepartId = Number(item.sparepart_id);
      if (!Number.isInteger(sparepartId) || sparepartId <= 0) continue;
      const qty = Number(item.qty) || 1;
      restoreMap.set(sparepartId, (restoreMap.get(sparepartId) || 0) + qty);
    }

    for (const [sparepartId, qty] of restoreMap) {
      await conn.query('UPDATE spareparts SET stock = stock + ? WHERE id = ?', [
        qty,
        sparepartId,
      ]);
    }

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

// POST login admin / pengguna demo
app.post('/api/login', async (req, res) => {
  try {
    const username = String((req.body || {}).username ?? '').trim();
    const password = String((req.body || {}).password ?? '');

    if (!username || !password) {
      return res.status(400).json({
        success: false,
        message: 'Username dan password wajib diisi',
      });
    }

    const [rows] = await pool.query(
      'SELECT username, name, role FROM users WHERE username = ? AND password = ? LIMIT 1',
      [username, password]
    );

    if (rows.length > 0) {
      const user = rows[0];
      return res.json({
        success: true,
        user: user.name,
        username: user.username,
        role: user.role,
      });
    }

    return res.status(401).json({ success: false, message: 'Username atau password salah' });
  } catch (err) {
    console.error('POST /api/login', err);
    res.status(500).json({ success: false, message: 'Gagal memproses login', error: err.message });
  }
});

// Fallback: arahkan rute non-API ke index
app.get(/^\/(?!api).*/, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  ensureDatabaseReady()
    .then(() => {
      console.log('Skema database IQgarage siap.');
      app.listen(PORT, () => {
        console.log(`IQgarage server berjalan di http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Gagal inisialisasi database:', err.message);
      process.exit(1);
    });
} else {
  ensureDatabaseReady()
    .then(() => console.log('Skema database IQgarage siap.'))
    .catch((err) => console.error('Gagal inisialisasi database:', err.message));
}

module.exports = app;
