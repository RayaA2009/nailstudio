const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const path = require('path');

const db = new DatabaseSync(path.join(__dirname, 'zarasevi.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      phone     TEXT UNIQUE NOT NULL,
      name      TEXT,
      email     TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id              TEXT PRIMARY KEY,
      manicurist_id   INTEGER NOT NULL,
      manicurist_name TEXT NOT NULL,
      service_id      TEXT NOT NULL,
      service_name    TEXT NOT NULL,
      price           INTEGER NOT NULL,
      duration        TEXT NOT NULL,
      date            TEXT NOT NULL,
      time            TEXT NOT NULL,
      client_name     TEXT NOT NULL,
      client_phone    TEXT NOT NULL,
      client_email    TEXT,
      note            TEXT,
      design_id       INTEGER,
      design_title    TEXT,
      design_bg       TEXT,
      status          TEXT DEFAULT 'confirmed',
      reminder_sent   INTEGER DEFAULT 0,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS blocked_slots (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      manicurist_id INTEGER NOT NULL,
      date          TEXT NOT NULL,
      time          TEXT NOT NULL,
      reason        TEXT DEFAULT 'Блокиран',
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(manicurist_id, date, time)
    );

    CREATE TABLE IF NOT EXISTS working_hours (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      manicurist_id INTEGER NOT NULL,
      day_of_week   INTEGER NOT NULL,
      is_active     INTEGER DEFAULT 1,
      start_time    TEXT DEFAULT '10:00',
      end_time      TEXT DEFAULT '19:00',
      UNIQUE(manicurist_id, day_of_week)
    );

    CREATE TABLE IF NOT EXISTS gallery_likes (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      gallery_item_id INTEGER NOT NULL,
      client_phone    TEXT NOT NULL,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(gallery_item_id, client_phone)
    );

    CREATE TABLE IF NOT EXISTS gallery_favorites (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      gallery_item_id INTEGER NOT NULL,
      client_phone    TEXT NOT NULL,
      created_at      DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(gallery_item_id, client_phone)
    );

    CREATE TABLE IF NOT EXISTS waitlist (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      manicurist_id INTEGER NOT NULL,
      date          TEXT,
      preferred_time TEXT,
      client_name   TEXT,
      client_phone  TEXT NOT NULL,
      client_email  TEXT,
      notified      INTEGER DEFAULT 0,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS course_enrollments (
      id          TEXT PRIMARY KEY,
      course_id   TEXT NOT NULL,
      course_name TEXT NOT NULL,
      client_name TEXT NOT NULL,
      client_phone TEXT NOT NULL,
      client_email TEXT,
      note        TEXT,
      status      TEXT DEFAULT 'pending',
      created_at  DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS admins (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      username      TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      manicurist_id INTEGER,
      role          TEXT DEFAULT 'manicurist',
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS messages (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      phone      TEXT NOT NULL,
      email      TEXT,
      msg        TEXT NOT NULL,
      read       INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS gallery_items (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      manicurist_id INTEGER NOT NULL,
      title         TEXT,
      description   TEXT,
      file_name     TEXT NOT NULL,
      file_type     TEXT NOT NULL,
      created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_bookings_date         ON bookings(date);
    CREATE INDEX IF NOT EXISTS idx_bookings_man_id       ON bookings(manicurist_id);
    CREATE INDEX IF NOT EXISTS idx_bookings_man_date     ON bookings(manicurist_id, date);
    CREATE INDEX IF NOT EXISTS idx_bookings_client_phone ON bookings(client_phone);
  `);

  // Seed working hours (Mon–Sat active, Sun off)
  const whInsert = db.prepare(
    'INSERT OR IGNORE INTO working_hours (manicurist_id, day_of_week, is_active) VALUES (?,?,?)'
  );
  for (const mid of [1, 2]) {
    for (let day = 0; day <= 6; day++) {
      whInsert.run(mid, day, day < 6 ? 1 : 0);
    }
  }

  // Migrations
  try { db.exec('ALTER TABLE admins ADD COLUMN display_name TEXT'); } catch {}
  try { db.exec("ALTER TABLE gallery_items ADD COLUMN category TEXT DEFAULT 'work'"); } catch {}

  // Remove old accounts
  db.prepare('DELETE FROM admins WHERE username = ?').run('admin');
  db.prepare('DELETE FROM admins WHERE username = ?').run('zara');
  db.prepare('DELETE FROM admins WHERE username = ?').run('sevi');

  // Always upsert Luna & Mila with current passwords
  const accounts = [
    { username: 'luna', password: 'Luna#Nails26', manId: 1, role: 'manicurist', displayName: 'Луна Христова' },
    { username: 'mila', password: 'Mila#Nails26', manId: 2, role: 'manicurist', displayName: 'Мила' },
  ];
  const upsert = db.prepare(`
    INSERT INTO admins (username, password_hash, manicurist_id, role, display_name)
    VALUES (?,?,?,?,?)
    ON CONFLICT(username) DO UPDATE SET
      password_hash = excluded.password_hash,
      display_name  = excluded.display_name
  `);
  for (const acc of accounts) {
    upsert.run(acc.username, bcrypt.hashSync(acc.password, 10), acc.manId, acc.role, acc.displayName);
  }
  console.log('✅ Admin accounts ready → luna / mila');

  console.log('✅ Database ready → zarasevi.db');
}

module.exports = { db, initDatabase };
