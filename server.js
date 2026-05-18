require('dotenv').config();
const express  = require('express');
const cors     = require('cors');
const bcrypt   = require('bcryptjs');
const jwt      = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const cron     = require('node-cron');
const path     = require('path');
const fs       = require('fs');
const multer   = require('multer');
const { db, initDatabase } = require('./database');

// ── Gallery uploads setup ──────────────────────────────────
const uploadsDir = path.join(__dirname, 'uploads', 'gallery');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadsDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, Date.now() + '-' + Math.random().toString(36).substr(2, 6) + ext);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/')) cb(null, true);
    else cb(new Error('Само снимки и видеа са разрешени'));
  }
});

initDatabase();

const app        = express();
const PORT       = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'zara-sevi-secret-2024';
const ALL_SLOTS  = ['10:00','11:00','12:00','13:00','14:00','15:00','16:00','17:00','18:00'];

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname))); // serve nail.html
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// ──────────────────────────────────────────────
// EMAIL
// ──────────────────────────────────────────────
const mailer = nodemailer.createTransport({
  host:   process.env.EMAIL_HOST || 'smtp.gmail.com',
  port:   parseInt(process.env.EMAIL_PORT) || 587,
  secure: false,
  auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
});

async function sendMail(to, subject, html) {
  if (!process.env.EMAIL_USER) {
    console.log(`[EMAIL MOCK] → ${to}\n  Subject: ${subject}`);
    return;
  }
  try {
    await mailer.sendMail({ from: `"ZARA&SEVI NAILS" <${process.env.EMAIL_USER}>`, to, subject, html });
  } catch (e) { console.error('[EMAIL ERROR]', e.message); }
}

// ──────────────────────────────────────────────
// AUTH MIDDLEWARE
// ──────────────────────────────────────────────
function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    req.admin = jwt.verify(token, JWT_SECRET);
    next();
  } catch { res.status(401).json({ error: 'Invalid token' }); }
}

// ──────────────────────────────────────────────
// HEALTH
// ──────────────────────────────────────────────
app.get('/api/health', (req, res) => res.json({ ok: true, studio: 'ZARA&SEVI NAILS' }));

// ──────────────────────────────────────────────
// AUTH
// ──────────────────────────────────────────────
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
  if (!admin || !bcrypt.compareSync(password, admin.password_hash))
    return res.status(401).json({ error: 'Грешно потребителско име или парола' });
  const token = jwt.sign(
    { id: admin.id, username: admin.username, role: admin.role, manicuristId: admin.manicurist_id },
    JWT_SECRET,
    { expiresIn: '24h' }
  );
  res.json({ token, role: admin.role, manicuristId: admin.manicurist_id, displayName: admin.display_name || admin.username });
});

app.get('/api/auth/verify', auth, (req, res) => res.json({ valid: true, admin: req.admin }));

// ──────────────────────────────────────────────
// BOOKING HELPERS
// ──────────────────────────────────────────────
function getAvailableSlots(manId, date) {
  const d = new Date(date);
  const dow = (d.getDay() + 6) % 7; // Mon=0 … Sun=6
  const wh = db.prepare('SELECT * FROM working_hours WHERE manicurist_id=? AND day_of_week=?').get(manId, dow);
  if (!wh || !wh.is_active) return { available: [], booked: [], blocked: [], working: false };

  const booked  = db.prepare("SELECT time FROM bookings WHERE manicurist_id=? AND date=? AND status!='cancelled'")
                    .all(manId, date).map(r => r.time);
  const blocked = db.prepare('SELECT time FROM blocked_slots WHERE manicurist_id=? AND date=?')
                    .all(manId, date).map(r => r.time);
  const startH = parseInt(wh.start_time);
  const endH   = parseInt(wh.end_time);
  const available = ALL_SLOTS.filter(s => {
    const h = parseInt(s);
    return h >= startH && h < endH && !booked.includes(s) && !blocked.includes(s);
  });
  return { available, booked, blocked, working: true };
}

// ──────────────────────────────────────────────
// BOOKINGS
// ──────────────────────────────────────────────
app.get('/api/bookings/slots', (req, res) => {
  const { manId, date } = req.query;
  if (!manId || !date) return res.status(400).json({ error: 'manId and date required' });
  res.json(getAvailableSlots(parseInt(manId), date));
});

app.get('/api/bookings/available-soon', (req, res) => {
  const result = [];
  const today  = new Date();
  for (let i = 0; i < 7; i++) {
    const d  = new Date(today);
    d.setDate(d.getDate() + i);
    if (d.getDay() === 0) continue; // skip Sunday
    const ds = d.toISOString().split('T')[0];
    for (const manId of [1, 2]) {
      const { available } = getAvailableSlots(manId, ds);
      if (available.length > 0 && available.length <= 4) {
        result.push({
          manId,
          manName: manId === 1 ? 'Зара Пиримова' : 'Севи',
          date: ds,
          availCount: available.length,
          nextSlot: available[0],
        });
      }
    }
  }
  res.json(result.slice(0, 6));
});

app.get('/api/bookings', auth, (req, res) => {
  const { manId, status, date } = req.query;
  let q = 'SELECT * FROM bookings WHERE 1=1';
  const p = [];
  if (req.admin.role === 'manicurist') { q += ' AND manicurist_id=?'; p.push(req.admin.manicuristId); }
  else if (manId) { q += ' AND manicurist_id=?'; p.push(manId); }
  if (status) { q += ' AND status=?'; p.push(status); }
  if (date)   { q += ' AND date=?';   p.push(date);   }
  q += ' ORDER BY date ASC, time ASC';
  res.json(db.prepare(q).all(...p));
});

app.post('/api/bookings', (req, res) => {
  const { manicuristId, manicuristName, serviceId, serviceName, price, duration,
          date, time, clientName, clientPhone, clientEmail, note, designId, designTitle, designBg } = req.body;
  if (!manicuristId || !date || !time || !clientName || !clientPhone)
    return res.status(400).json({ error: 'Required fields missing' });

  const id = 'ZS' + Math.random().toString(36).substr(2, 6).toUpperCase();

  // Use a transaction to prevent race conditions (double-booking)
  const createBooking = db.transaction(() => {
    const { available } = getAvailableSlots(manicuristId, date);
    if (!available.includes(time)) return null;

    db.prepare(`INSERT INTO bookings
      (id,manicurist_id,manicurist_name,service_id,service_name,price,duration,
       date,time,client_name,client_phone,client_email,note,design_id,design_title,design_bg)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, manicuristId, manicuristName, serviceId, serviceName, price, duration,
           date, time, clientName, clientPhone, clientEmail || null, note || null,
           designId || null, designTitle || null, designBg || null);

    db.prepare('INSERT OR IGNORE INTO clients (phone,name,email) VALUES (?,?,?)').run(clientPhone, clientName, clientEmail || null);
    db.prepare('UPDATE clients SET name=?,email=COALESCE(?,email) WHERE phone=?').run(clientName, clientEmail || null, clientPhone);
    return true;
  });

  if (!createBooking())
    return res.status(409).json({ error: 'Слотът вече не е свободен' });

  // Confirmation email
  if (clientEmail) {
    sendMail(clientEmail, '✅ Записването е потвърдено — ZARA&SEVI NAILS', `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto">
        <h2 style="color:#b8956a">ZARA&SEVI NAILS</h2>
        <p>Здравей, <strong>${clientName}</strong>! Записването ти е потвърдено:</p>
        <table style="width:100%;border-collapse:collapse">
          <tr><td style="padding:8px;color:#888">Маникюристка</td><td><strong>${manicuristName}</strong></td></tr>
          <tr><td style="padding:8px;color:#888">Услуга</td><td>${serviceName}</td></tr>
          ${designTitle ? `<tr><td style="padding:8px;color:#888">Дизайн</td><td>${designTitle}</td></tr>` : ''}
          <tr><td style="padding:8px;color:#888">Дата</td><td>${date}</td></tr>
          <tr><td style="padding:8px;color:#888">Час</td><td>${time}</td></tr>
          <tr><td style="padding:8px;color:#888">Цена</td><td><strong>${price} €</strong></td></tr>
        </table>
        <p style="color:#888;font-size:12px">Номер на записването: ${id}</p>
        <p>Очакваме те! ✨<br><strong>Зара &amp; Севи</strong></p>
      </div>`
    );
  }
  res.json({ id, success: true });
});

app.put('/api/bookings/:id', auth, (req, res) => {
  const bk = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!bk) return res.status(404).json({ error: 'Not found' });
  if (req.admin.role === 'manicurist' && bk.manicurist_id !== req.admin.manicuristId)
    return res.status(403).json({ error: 'Forbidden' });

  const { status, date, time } = req.body;
  if (status) db.prepare('UPDATE bookings SET status=? WHERE id=?').run(status, req.params.id);
  if (date && time) {
    const { available } = getAvailableSlots(bk.manicurist_id, date);
    if (!available.includes(time)) return res.status(409).json({ error: 'Slot not available' });
    db.prepare('UPDATE bookings SET date=?,time=? WHERE id=?').run(date, time, req.params.id);
  }
  res.json({ success: true });
});

app.delete('/api/bookings/:id', auth, (req, res) => {
  const bk = db.prepare('SELECT * FROM bookings WHERE id=?').get(req.params.id);
  if (!bk) return res.status(404).json({ error: 'Not found' });
  if (req.admin.role === 'manicurist' && bk.manicurist_id !== req.admin.manicuristId)
    return res.status(403).json({ error: 'Forbidden' });
  db.prepare('DELETE FROM bookings WHERE id=?').run(req.params.id);
  res.json({ success: true });
});


// ──────────────────────────────────────────────
// CLIENTS
// ──────────────────────────────────────────────
app.get('/api/clients/profile', (req, res) => {
  const { phone } = req.query;
  if (!phone) return res.status(400).json({ error: 'Phone required' });
  const client   = db.prepare('SELECT * FROM clients WHERE phone=?').get(phone);
  if (!client) return res.json({ exists: false });
  const today    = new Date().toISOString().split('T')[0];
  const upcoming = db.prepare("SELECT * FROM bookings WHERE client_phone=? AND date>=? AND status='confirmed' ORDER BY date,time").all(phone, today);
  const history  = db.prepare("SELECT * FROM bookings WHERE client_phone=? AND date<? ORDER BY date DESC LIMIT 20").all(phone, today);
  const favIds   = db.prepare('SELECT gallery_item_id FROM gallery_favorites WHERE client_phone=?').all(phone).map(r => r.gallery_item_id);
  res.json({ exists: true, client, upcoming, history, favIds });
});

app.get('/api/clients', auth, (req, res) => {
  const clients = db.prepare(`
    SELECT c.*,COUNT(b.id) AS visits, MAX(b.date) AS last_visit
    FROM clients c
    LEFT JOIN bookings b ON b.client_phone=c.phone AND b.status='confirmed'
    GROUP BY c.phone ORDER BY last_visit DESC
  `).all();
  res.json(clients);
});

// ──────────────────────────────────────────────
// GALLERY LIKES & FAVORITES
// ──────────────────────────────────────────────
app.post('/api/gallery/like', (req, res) => {
  const { itemId, phone } = req.body;
  if (!itemId || !phone) return res.status(400).json({ error: 'itemId and phone required' });
  const exists = db.prepare('SELECT id FROM gallery_likes WHERE gallery_item_id=? AND client_phone=?').get(itemId, phone);
  if (exists) {
    db.prepare('DELETE FROM gallery_likes WHERE gallery_item_id=? AND client_phone=?').run(itemId, phone);
  } else {
    db.prepare('INSERT INTO gallery_likes (gallery_item_id,client_phone) VALUES (?,?)').run(itemId, phone);
  }
  const count = db.prepare('SELECT COUNT(*) AS n FROM gallery_likes WHERE gallery_item_id=?').get(itemId).n;
  res.json({ liked: !exists, count });
});

app.post('/api/gallery/favorite', (req, res) => {
  const { itemId, phone } = req.body;
  if (!itemId || !phone) return res.status(400).json({ error: 'itemId and phone required' });
  const exists = db.prepare('SELECT id FROM gallery_favorites WHERE gallery_item_id=? AND client_phone=?').get(itemId, phone);
  if (exists) {
    db.prepare('DELETE FROM gallery_favorites WHERE gallery_item_id=? AND client_phone=?').run(itemId, phone);
  } else {
    db.prepare('INSERT INTO gallery_favorites (gallery_item_id,client_phone) VALUES (?,?)').run(itemId, phone);
  }
  res.json({ faved: !exists });
});

app.get('/api/gallery/stats', (req, res) => {
  const { phone } = req.query;
  const rows = db.prepare('SELECT gallery_item_id,COUNT(*) AS n FROM gallery_likes GROUP BY gallery_item_id').all();
  const counts = {};
  rows.forEach(r => { counts[r.gallery_item_id] = r.n; });
  const byMe = phone
    ? db.prepare('SELECT gallery_item_id FROM gallery_likes WHERE client_phone=?').all(phone).map(r => r.gallery_item_id)
    : [];
  const favs = phone
    ? db.prepare('SELECT gallery_item_id FROM gallery_favorites WHERE client_phone=?').all(phone).map(r => r.gallery_item_id)
    : [];
  res.json({ counts, byMe, favs });
});

// ──────────────────────────────────────────────
// COURSE ENROLLMENTS
// ──────────────────────────────────────────────
app.post('/api/enrollments', (req, res) => {
  const { courseId, courseName, clientName, clientPhone, clientEmail, note } = req.body;
  if (!courseId || !clientName || !clientPhone) return res.status(400).json({ error: 'Required fields missing' });
  const id = 'CE' + Math.random().toString(36).substr(2, 5).toUpperCase();
  db.prepare('INSERT INTO course_enrollments (id,course_id,course_name,client_name,client_phone,client_email,note) VALUES (?,?,?,?,?,?,?)')
    .run(id, courseId, courseName, clientName, clientPhone, clientEmail || null, note || null);
  if (clientEmail) {
    sendMail(clientEmail, `Записване за курс "${courseName}" — ZARA&SEVI NAILS`,
      `<p>Здравей, <strong>${clientName}</strong>!</p>
       <p>Заявката ти за курс <strong>${courseName}</strong> е получена.</p>
       <p>Ще се свържем с теб до 24 часа. ✨</p>`);
  }
  res.json({ id, success: true });
});

app.get('/api/enrollments', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM course_enrollments ORDER BY created_at DESC').all());
});

app.put('/api/enrollments/:id', auth, (req, res) => {
  const { status } = req.body;
  if (!status) return res.status(400).json({ error: 'status required' });
  db.prepare('UPDATE course_enrollments SET status=? WHERE id=?').run(status, req.params.id);
  res.json({ success: true });
});

app.delete('/api/enrollments/:id', auth, (req, res) => {
  db.prepare('DELETE FROM course_enrollments WHERE id=?').run(req.params.id);
  res.json({ success: true });
});

// ──────────────────────────────────────────────
// SCHEDULE
// ──────────────────────────────────────────────
app.get('/api/schedule/:manId', (req, res) => {
  res.json(db.prepare('SELECT * FROM working_hours WHERE manicurist_id=? ORDER BY day_of_week').all(req.params.manId));
});

app.put('/api/schedule/:manId', auth, (req, res) => {
  const manId = parseInt(req.params.manId);
  if (req.admin.role === 'manicurist' && req.admin.manicuristId !== manId)
    return res.status(403).json({ error: 'Forbidden' });
  const upd = db.prepare('UPDATE working_hours SET is_active=?,start_time=?,end_time=? WHERE manicurist_id=? AND day_of_week=?');
  const run = db.transaction(items => items.forEach(i => upd.run(i.isActive?1:0, i.startTime, i.endTime, manId, i.dayOfWeek)));
  run(req.body.schedule);
  res.json({ success: true });
});

app.post('/api/schedule/block', auth, (req, res) => {
  const { manId, date, time, reason } = req.body;
  try {
    db.prepare('INSERT OR REPLACE INTO blocked_slots (manicurist_id,date,time,reason) VALUES (?,?,?,?)').run(manId, date, time, reason || 'Блокиран');
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/schedule/block/:id', auth, (req, res) => {
  db.prepare('DELETE FROM blocked_slots WHERE id=?').run(req.params.id);
  res.json({ success: true });
});

// ──────────────────────────────────────────────
// MESSAGES (contact form)
// ──────────────────────────────────────────────
app.post('/api/messages', (req, res) => {
  const { name, phone, email, msg } = req.body;
  if (!name || !phone || !msg) return res.status(400).json({ error: 'Required fields missing' });
  const result = db.prepare('INSERT INTO messages (name,phone,email,msg) VALUES (?,?,?,?)').run(name, phone, email || null, msg);
  // Notify admin by email
  if (process.env.EMAIL_USER) {
    sendMail(process.env.EMAIL_USER, `📩 Ново съобщение от ${name} — ZARA&SEVI NAILS`, `
      <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto">
        <h2 style="color:#b8956a">Ново съобщение от контактната форма</h2>
        <table style="width:100%;border-collapse:collapse">
          <tr><td style="padding:8px;color:#888">Име</td><td><strong>${name}</strong></td></tr>
          <tr><td style="padding:8px;color:#888">Телефон</td><td>${phone}</td></tr>
          ${email ? `<tr><td style="padding:8px;color:#888">Имейл</td><td>${email}</td></tr>` : ''}
          <tr><td style="padding:8px;color:#888;vertical-align:top">Съобщение</td><td>${msg}</td></tr>
        </table>
      </div>`);
  }
  res.json({ success: true, id: result.lastInsertRowid });
});

app.get('/api/messages', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM messages ORDER BY created_at DESC').all());
});

app.put('/api/messages/:id/read', auth, (req, res) => {
  db.prepare('UPDATE messages SET read=1 WHERE id=?').run(req.params.id);
  res.json({ success: true });
});

app.delete('/api/messages/:id', auth, (req, res) => {
  db.prepare('DELETE FROM messages WHERE id=?').run(req.params.id);
  res.json({ success: true });
});

// ──────────────────────────────────────────────
// GALLERY ITEMS (uploaded by manicurists)
// ──────────────────────────────────────────────
app.post('/api/gallery/upload', auth, upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const { title, description } = req.body;
  const category = req.query.category || req.body.category;
  const manId = req.admin.manicuristId;
  const cat = category === 'student' ? 'student' : 'work';
  console.log('[UPLOAD] query.category:', req.query.category, '| body.category:', req.body.category, '| resolved cat:', cat);
  const result = db.prepare(
    'INSERT INTO gallery_items (manicurist_id, title, description, file_name, file_type, category) VALUES (?,?,?,?,?,?)'
  ).run(manId, title || null, description || null, req.file.filename, req.file.mimetype, cat);
  res.json({ success: true, id: result.lastInsertRowid, fileName: req.file.filename });
});

app.get('/api/gallery/debug', (req, res) => {
  res.json(db.prepare('SELECT id, manicurist_id, file_name, category, created_at FROM gallery_items ORDER BY created_at DESC').all());
});

app.get('/api/gallery/items', (req, res) => {
  const { manId, category } = req.query;
  if (manId && category) {
    res.json(db.prepare('SELECT * FROM gallery_items WHERE manicurist_id=? AND category=? ORDER BY created_at DESC').all(manId, category));
  } else if (manId) {
    res.json(db.prepare('SELECT * FROM gallery_items WHERE manicurist_id=? ORDER BY created_at DESC').all(manId));
  } else if (category) {
    res.json(db.prepare('SELECT * FROM gallery_items WHERE category=? ORDER BY created_at DESC').all(category));
  } else {
    res.json(db.prepare('SELECT * FROM gallery_items ORDER BY created_at DESC').all());
  }
});

app.delete('/api/gallery/items/:id', auth, (req, res) => {
  const item = db.prepare('SELECT * FROM gallery_items WHERE id=?').get(req.params.id);
  if (!item) return res.status(404).json({ error: 'Not found' });
  if (req.admin.role === 'manicurist' && item.manicurist_id !== req.admin.manicuristId)
    return res.status(403).json({ error: 'Forbidden' });
  try { fs.unlinkSync(path.join(uploadsDir, item.file_name)); } catch {}
  db.prepare('DELETE FROM gallery_items WHERE id=?').run(req.params.id);
  res.json({ success: true });
});

// ──────────────────────────────────────────────
// STATS (admin dashboard)
// ──────────────────────────────────────────────
app.get('/api/stats', auth, (req, res) => {
  const today = new Date().toISOString().split('T')[0];
  const nextWeek = new Date(Date.now() + 7*24*60*60*1000).toISOString().split('T')[0];
  const totalBookings  = db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE status!='cancelled'").get().n;
  const todayBookings  = db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE date=? AND status='confirmed'").get(today).n;
  const weekBookings   = db.prepare("SELECT COUNT(*) AS n FROM bookings WHERE date>=? AND date<? AND status='confirmed'").get(today, nextWeek).n;
  const clients        = db.prepare('SELECT COUNT(*) AS n FROM clients').get().n;
  const revenue        = db.prepare("SELECT COALESCE(SUM(price),0) AS s FROM bookings WHERE status='confirmed'").get().s;
  const recentRows     = db.prepare("SELECT * FROM bookings ORDER BY created_at DESC LIMIT 8").all();
  const recentBookings = recentRows.map(b => ({
    id: b.id, manicuristId: b.manicurist_id, manicurist: b.manicurist_name,
    serviceId: b.service_id, service: b.service_name, price: b.price, dur: b.duration,
    date: b.date, time: b.time, name: b.client_name, phone: b.client_phone,
    email: b.client_email, note: b.note, status: b.status, createdAt: b.created_at
  }));
  res.json({ totalBookings, todayBookings, weekBookings, clients, revenue, recentBookings });
});

// Serve nail.html for non-API routes
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'nail.html')));

// ──────────────────────────────────────────────
// CRON: daily reminders at 10:00
// ──────────────────────────────────────────────
cron.schedule('0 10 * * *', async () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const ds = tomorrow.toISOString().split('T')[0];
  const bks = db.prepare(
    "SELECT * FROM bookings WHERE date=? AND status='confirmed' AND reminder_sent=0 AND client_email IS NOT NULL AND client_email!=''"
  ).all(ds);
  for (const b of bks) {
    await sendMail(b.client_email, '⏰ Напомняне за утрешен час — ZARA&SEVI NAILS', `
      <p>Здравей, <strong>${b.client_name}</strong>!</p>
      <p>Напомняме ти, че утре имаш запазен час:</p>
      <ul>
        <li><strong>Маникюристка:</strong> ${b.manicurist_name}</li>
        <li><strong>Услуга:</strong> ${b.service_name}</li>
        <li><strong>Час:</strong> ${b.time}</li>
        ${b.design_title ? `<li><strong>Дизайн:</strong> ${b.design_title}</li>` : ''}
      </ul>
      <p>Очакваме те! ✨ Зара &amp; Севи</p>`);
    db.prepare('UPDATE bookings SET reminder_sent=1 WHERE id=?').run(b.id);
    console.log(`[REMINDER] Sent to ${b.client_email}`);
  }
});

app.listen(PORT, () => {
  console.log(`\n🌸 ZARA&SEVI NAILS — Server started`);
  console.log(`   http://localhost:${PORT}/nail.html\n`);
});
