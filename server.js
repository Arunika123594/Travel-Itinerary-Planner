const express = require("express");
const cors = require("cors");
const initSqlJs = require("sql.js");
const fs = require("fs");
const path = require("path");
const nodemailer = require("nodemailer");
const cron = require("node-cron");

const app = express();
app.use(cors());
app.use(express.json());

const DB_PATH = path.join(__dirname, "itineraries.db");
let db;

// ── DB helpers ──────────────────────────────────────────────
function save() {
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
}
function all(sql, params = []) {
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}
function get(sql, params = []) { return all(sql, params)[0] || null; }
function run(sql, params = []) {
  db.run(sql, params);
  save();
  return db.exec("SELECT last_insert_rowid() as id")[0]?.values[0][0];
}

async function initDB() {
  const SQL = await initSqlJs();
  db = fs.existsSync(DB_PATH)
    ? new SQL.Database(fs.readFileSync(DB_PATH))
    : new SQL.Database();

  db.run(`
    CREATE TABLE IF NOT EXISTS itineraries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL, destination TEXT NOT NULL,
      start_date TEXT NOT NULL, end_date TEXT NOT NULL,
      description TEXT, budget REAL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      itinerary_id INTEGER NOT NULL, day INTEGER NOT NULL,
      time TEXT, activity TEXT NOT NULL,
      FOREIGN KEY (itinerary_id) REFERENCES itineraries(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      itinerary_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      provider TEXT, confirmation TEXT,
      checkin TEXT, checkout TEXT,
      amount REAL DEFAULT 0, currency TEXT DEFAULT 'USD',
      notes TEXT,
      FOREIGN KEY (itinerary_id) REFERENCES itineraries(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      itinerary_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT DEFAULT 'USD',
      date TEXT,
      paid_by TEXT DEFAULT 'Me',
      FOREIGN KEY (itinerary_id) REFERENCES itineraries(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      itinerary_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      email TEXT,
      FOREIGN KEY (itinerary_id) REFERENCES itineraries(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      itinerary_id INTEGER NOT NULL,
      email TEXT NOT NULL,
      remind_date TEXT NOT NULL,
      message TEXT,
      sent INTEGER DEFAULT 0,
      FOREIGN KEY (itinerary_id) REFERENCES itineraries(id) ON DELETE CASCADE
    );
  `);
  save();
}

// ── Email transporter (configure via env or use Ethereal for demo) ──
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp.ethereal.email",
  port: process.env.SMTP_PORT || 587,
  auth: {
    user: process.env.SMTP_USER || "",
    pass: process.env.SMTP_PASS || "",
  },
});

// ── Cron: check reminders every hour ──
cron.schedule("0 * * * *", () => {
  const today = new Date().toISOString().split("T")[0];
  const due = all("SELECT * FROM reminders WHERE sent=0 AND remind_date<=?", [today]);
  due.forEach(async (r) => {
    const trip = get("SELECT * FROM itineraries WHERE id=?", [r.itinerary_id]);
    if (!trip) return;
    try {
      await transporter.sendMail({
        from: '"Travel Planner" <no-reply@travelplanner.app>',
        to: r.email,
        subject: `✈️ Reminder: ${trip.title}`,
        html: `<h2>Trip Reminder: ${trip.title}</h2>
               <p>📍 ${trip.destination}</p>
               <p>🗓 ${trip.start_date} → ${trip.end_date}</p>
               <p>${r.message || "Your trip is coming up!"}</p>`,
      });
      db.run("UPDATE reminders SET sent=1 WHERE id=?", [r.id]);
      save();
    } catch (e) { console.error("Email error:", e.message); }
  });
});

// ── Itineraries ──────────────────────────────────────────────
app.get("/api/itineraries", (req, res) =>
  res.json(all("SELECT * FROM itineraries ORDER BY start_date")));

app.get("/api/itineraries/:id", (req, res) => {
  const it = get("SELECT * FROM itineraries WHERE id=?", [req.params.id]);
  if (!it) return res.status(404).json({ error: "Not found" });
  it.activities = all("SELECT * FROM activities WHERE itinerary_id=? ORDER BY day,time", [req.params.id]);
  it.bookings   = all("SELECT * FROM bookings   WHERE itinerary_id=? ORDER BY checkin", [req.params.id]);
  it.expenses   = all("SELECT * FROM expenses   WHERE itinerary_id=? ORDER BY date",    [req.params.id]);
  it.members    = all("SELECT * FROM members    WHERE itinerary_id=?",                  [req.params.id]);
  it.reminders  = all("SELECT * FROM reminders  WHERE itinerary_id=?",                  [req.params.id]);
  res.json(it);
});

app.post("/api/itineraries", (req, res) => {
  const { title, destination, start_date, end_date, description, budget } = req.body;
  if (!title || !destination || !start_date || !end_date)
    return res.status(400).json({ error: "Required fields missing" });
  const id = run(
    "INSERT INTO itineraries (title,destination,start_date,end_date,description,budget) VALUES (?,?,?,?,?,?)",
    [title, destination, start_date, end_date, description || "", budget || 0]
  );
  res.status(201).json({ id, title, destination, start_date, end_date, description, budget });
});

app.put("/api/itineraries/:id", (req, res) => {
  const { title, destination, start_date, end_date, description, budget } = req.body;
  if (!get("SELECT id FROM itineraries WHERE id=?", [req.params.id]))
    return res.status(404).json({ error: "Not found" });
  run("UPDATE itineraries SET title=?,destination=?,start_date=?,end_date=?,description=?,budget=? WHERE id=?",
    [title, destination, start_date, end_date, description, budget || 0, req.params.id]);
  res.json({ id: Number(req.params.id), title, destination, start_date, end_date, description, budget });
});

app.delete("/api/itineraries/:id", (req, res) => {
  if (!get("SELECT id FROM itineraries WHERE id=?", [req.params.id]))
    return res.status(404).json({ error: "Not found" });
  ["activities","bookings","expenses","members","reminders"].forEach(t =>
    db.run(`DELETE FROM ${t} WHERE itinerary_id=?`, [req.params.id]));
  db.run("DELETE FROM itineraries WHERE id=?", [req.params.id]);
  save();
  res.json({ message: "Deleted" });
});

// ── Activities ───────────────────────────────────────────────
app.post("/api/itineraries/:id/activities", (req, res) => {
  const { day, time, activity } = req.body;
  if (!day || !activity) return res.status(400).json({ error: "day and activity required" });
  const id = run("INSERT INTO activities (itinerary_id,day,time,activity) VALUES (?,?,?,?)",
    [req.params.id, day, time || "", activity]);
  res.status(201).json({ id, itinerary_id: Number(req.params.id), day, time, activity });
});

app.delete("/api/activities/:id", (req, res) => {
  if (!get("SELECT id FROM activities WHERE id=?", [req.params.id]))
    return res.status(404).json({ error: "Not found" });
  db.run("DELETE FROM activities WHERE id=?", [req.params.id]); save();
  res.json({ message: "Deleted" });
});

// ── Bookings ─────────────────────────────────────────────────
app.get("/api/itineraries/:id/bookings", (req, res) =>
  res.json(all("SELECT * FROM bookings WHERE itinerary_id=? ORDER BY checkin", [req.params.id])));

app.post("/api/itineraries/:id/bookings", (req, res) => {
  const { type, title, provider, confirmation, checkin, checkout, amount, currency, notes } = req.body;
  if (!type || !title) return res.status(400).json({ error: "type and title required" });
  const id = run(
    "INSERT INTO bookings (itinerary_id,type,title,provider,confirmation,checkin,checkout,amount,currency,notes) VALUES (?,?,?,?,?,?,?,?,?,?)",
    [req.params.id, type, title, provider||"", confirmation||"", checkin||"", checkout||"", amount||0, currency||"USD", notes||""]
  );
  res.status(201).json({ id, itinerary_id: Number(req.params.id), type, title, provider, confirmation, checkin, checkout, amount, currency, notes });
});

app.delete("/api/bookings/:id", (req, res) => {
  if (!get("SELECT id FROM bookings WHERE id=?", [req.params.id]))
    return res.status(404).json({ error: "Not found" });
  db.run("DELETE FROM bookings WHERE id=?", [req.params.id]); save();
  res.json({ message: "Deleted" });
});

// ── Expenses ─────────────────────────────────────────────────
app.get("/api/itineraries/:id/expenses", (req, res) =>
  res.json(all("SELECT * FROM expenses WHERE itinerary_id=? ORDER BY date", [req.params.id])));

app.post("/api/itineraries/:id/expenses", (req, res) => {
  const { category, description, amount, currency, date, paid_by } = req.body;
  if (!category || !description || !amount) return res.status(400).json({ error: "category, description, amount required" });
  const id = run(
    "INSERT INTO expenses (itinerary_id,category,description,amount,currency,date,paid_by) VALUES (?,?,?,?,?,?,?)",
    [req.params.id, category, description, amount, currency||"USD", date||new Date().toISOString().split("T")[0], paid_by||"Me"]
  );
  res.status(201).json({ id, itinerary_id: Number(req.params.id), category, description, amount, currency, date, paid_by });
});

app.delete("/api/expenses/:id", (req, res) => {
  if (!get("SELECT id FROM expenses WHERE id=?", [req.params.id]))
    return res.status(404).json({ error: "Not found" });
  db.run("DELETE FROM expenses WHERE id=?", [req.params.id]); save();
  res.json({ message: "Deleted" });
});

// ── Members ──────────────────────────────────────────────────
app.post("/api/itineraries/:id/members", (req, res) => {
  const { name, email } = req.body;
  if (!name) return res.status(400).json({ error: "name required" });
  const id = run("INSERT INTO members (itinerary_id,name,email) VALUES (?,?,?)",
    [req.params.id, name, email||""]);
  res.status(201).json({ id, itinerary_id: Number(req.params.id), name, email });
});

app.delete("/api/members/:id", (req, res) => {
  if (!get("SELECT id FROM members WHERE id=?", [req.params.id]))
    return res.status(404).json({ error: "Not found" });
  db.run("DELETE FROM members WHERE id=?", [req.params.id]); save();
  res.json({ message: "Deleted" });
});

// ── Reminders ────────────────────────────────────────────────
app.post("/api/itineraries/:id/reminders", (req, res) => {
  const { email, remind_date, message } = req.body;
  if (!email || !remind_date) return res.status(400).json({ error: "email and remind_date required" });
  const id = run("INSERT INTO reminders (itinerary_id,email,remind_date,message) VALUES (?,?,?,?)",
    [req.params.id, email, remind_date, message||""]);
  res.status(201).json({ id, itinerary_id: Number(req.params.id), email, remind_date, message, sent: 0 });
});

app.delete("/api/reminders/:id", (req, res) => {
  if (!get("SELECT id FROM reminders WHERE id=?", [req.params.id]))
    return res.status(404).json({ error: "Not found" });
  db.run("DELETE FROM reminders WHERE id=?", [req.params.id]); save();
  res.json({ message: "Deleted" });
});

// ── Transport suggestions (static curated data) ───────────────
const TRANSPORT = {
  paris:     [{ mode:"✈️ Flight", tip:"Book 6-8 weeks ahead on Skyscanner", avg:"$400-900" }, { mode:"🚄 Eurostar", tip:"London↔Paris in 2h20m", avg:"$50-200" }, { mode:"🚇 Metro", tip:"Day pass €8.65", avg:"$9" }],
  tokyo:     [{ mode:"✈️ Flight", tip:"Fly into Narita or Haneda", avg:"$600-1200" }, { mode:"🚄 Shinkansen", tip:"JR Pass saves money for multi-city", avg:"$250 (7-day pass)" }, { mode:"🚇 Subway", tip:"IC Card (Suica) for all transit", avg:"$2-4/ride" }],
  "new york":[{ mode:"✈️ Flight", tip:"JFK/EWR — book 8 weeks ahead", avg:"$200-700" }, { mode:"🚇 Subway", tip:"7-day unlimited MetroCard", avg:"$34" }, { mode:"🚌 Bus", tip:"Greyhound for nearby cities", avg:"$20-60" }],
  london:    [{ mode:"✈️ Flight", tip:"Heathrow or Gatwick — compare both", avg:"$300-800" }, { mode:"🚇 Tube", tip:"Oyster card or contactless", avg:"$2-5/ride" }, { mode:"🚄 Eurostar", tip:"Paris/Brussels connections", avg:"$50-200" }],
  dubai:     [{ mode:"✈️ Flight", tip:"Emirates hub — great connections", avg:"$400-1000" }, { mode:"🚇 Metro", tip:"Nol card covers metro+bus", avg:"$1-3/ride" }, { mode:"🚕 Taxi", tip:"Metered, affordable vs Europe", avg:"$5-20" }],
  bali:      [{ mode:"✈️ Flight", tip:"Fly into Ngurah Rai (DPS)", avg:"$500-1100" }, { mode:"🛵 Scooter", tip:"Rent for $5-8/day — most flexible", avg:"$5-8/day" }, { mode:"🚗 Driver", tip:"Hire a local driver for day trips", avg:"$40-60/day" }],
  default:   [{ mode:"✈️ Flight", tip:"Use Google Flights & set price alerts", avg:"Varies" }, { mode:"🚌 Bus", tip:"FlixBus/Greyhound for budget travel", avg:"$10-50" }, { mode:"🚗 Car Rental", tip:"Compare on Kayak or Rentalcars.com", avg:"$30-80/day" }],
};

app.get("/api/transport/:destination", (req, res) => {
  const key = req.params.destination.toLowerCase();
  const match = Object.keys(TRANSPORT).find(k => key.includes(k) || k.includes(key.split(",")[0].trim()));
  res.json(match ? TRANSPORT[match] : TRANSPORT.default);
});

// ── Calendar export (.ics) ────────────────────────────────────
app.get("/api/itineraries/:id/calendar", (req, res) => {
  const it = get("SELECT * FROM itineraries WHERE id=?", [req.params.id]);
  if (!it) return res.status(404).json({ error: "Not found" });
  const acts = all("SELECT * FROM activities WHERE itinerary_id=? ORDER BY day,time", [req.params.id]);

  const fmt = (dateStr, timeStr) => {
    const d = new Date(dateStr + (timeStr ? `T${timeStr}` : "T00:00:00"));
    return d.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  };

  let ics = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//TravelPlanner//EN\r\n`;
  // Main trip event
  ics += `BEGIN:VEVENT\r\nUID:trip-${it.id}@travelplanner\r\nSUMMARY:✈️ ${it.title}\r\nDTSTART;VALUE=DATE:${it.start_date.replace(/-/g,"")}\r\nDTEND;VALUE=DATE:${it.end_date.replace(/-/g,"")}\r\nDESCRIPTION:${it.destination}\r\nEND:VEVENT\r\n`;

  acts.forEach((a, i) => {
    const base = new Date(it.start_date);
    base.setDate(base.getDate() + a.day - 1);
    const dateStr = base.toISOString().split("T")[0];
    ics += `BEGIN:VEVENT\r\nUID:act-${it.id}-${i}@travelplanner\r\nSUMMARY:${a.activity}\r\nDTSTART${a.time ? `:${fmt(dateStr, a.time)}` : `;VALUE=DATE:${dateStr.replace(/-/g,"")}`}\r\nDTEND${a.time ? `:${fmt(dateStr, a.time)}` : `;VALUE=DATE:${dateStr.replace(/-/g,"")}`}\r\nEND:VEVENT\r\n`;
  });

  ics += `END:VCALENDAR`;
  res.setHeader("Content-Type", "text/calendar");
  res.setHeader("Content-Disposition", `attachment; filename="${it.title.replace(/\s+/g,"-")}.ics"`);
  res.send(ics);
});

const PORT = process.env.PORT || 5000;
initDB().then(() => app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`)));
