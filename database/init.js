const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { cinemaNow } = require('../services/cinema');
const { databasePath } = require('../services/storage-paths');

const dbDir = path.dirname(databasePath);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new DatabaseSync(databasePath);

// Enable foreign keys
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

function transaction(callback) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = callback();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function initDB() {
  // Create tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      role TEXT DEFAULT 'user' CHECK(role IN ('user', 'admin')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS movies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tmdb_id INTEGER UNIQUE,
      title TEXT NOT NULL,
      genre TEXT,
      duration INTEGER DEFAULT 120,
      description TEXT,
      poster_url TEXT,
      backdrop_url TEXT,
      trailer_url TEXT,
      rating REAL DEFAULT 8.0,
      release_date TEXT,
      cast_json TEXT,
      status TEXT DEFAULT 'now_showing' CHECK(status IN ('now_showing', 'coming_soon', 'archived')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS halls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      rows INTEGER DEFAULT 10,
      cols INTEGER DEFAULT 10,
      screen_type TEXT DEFAULT 'IMAX'
    );

    CREATE TABLE IF NOT EXISTS showtimes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      movie_id INTEGER NOT NULL,
      hall_id INTEGER NOT NULL,
      show_date TEXT NOT NULL,
      show_time TEXT NOT NULL,
      price REAL DEFAULT 350.00,
      format TEXT DEFAULT '2D' CHECK(format IN ('2D', '3D', 'IMAX', '4DX')),
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'cancelled')),
      FOREIGN KEY (movie_id) REFERENCES movies(id) ON DELETE CASCADE,
      FOREIGN KEY (hall_id) REFERENCES halls(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      showtime_id INTEGER NOT NULL,
      seat_row TEXT NOT NULL,
      seat_col INTEGER NOT NULL,
      ticket_code TEXT UNIQUE NOT NULL,
      qr_data TEXT,
      status TEXT DEFAULT 'confirmed' CHECK(status IN ('confirmed', 'cancelled')),
      booked_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (showtime_id) REFERENCES showtimes(id) ON DELETE CASCADE
    );
  `);

  transaction(() => {
    const columns = new Set(db.prepare('PRAGMA table_info(bookings)').all().map(column => column.name));
    if (!columns.has('order_id')) db.exec('ALTER TABLE bookings ADD COLUMN order_id TEXT');
    if (!columns.has('seat_price')) {
      db.exec(`
        ALTER TABLE bookings ADD COLUMN seat_price REAL;
        UPDATE bookings SET seat_price = (SELECT price FROM showtimes WHERE id = bookings.showtime_id);
      `);
    }
    // Preserve duplicate legacy tickets in history while keeping the earliest claim on each seat.
    db.exec(`
      UPDATE bookings SET status = 'cancelled'
      WHERE status = 'confirmed' AND id NOT IN (
        SELECT MIN(id) FROM bookings WHERE status = 'confirmed' GROUP BY showtime_id, seat_row, seat_col
      );
      CREATE UNIQUE INDEX IF NOT EXISTS bookings_confirmed_seat
        ON bookings (showtime_id, seat_row, seat_col) WHERE status = 'confirmed';
      CREATE INDEX IF NOT EXISTS bookings_order ON bookings(order_id) WHERE order_id IS NOT NULL;
    `);
  });

  transaction(seed);
}

function seed() {
  const demo = process.env.NODE_ENV !== 'production';
  const sampleCatalog = demo || process.env.SEED_SAMPLE_CATALOG === 'true';
  // Seed Halls if empty
  const hallCount = db.prepare('SELECT COUNT(*) as count FROM halls').get();
  if (hallCount.count === 0) {
    const insertHall = db.prepare('INSERT INTO halls (name, rows, cols, screen_type) VALUES (?, ?, ?, ?)');
    insertHall.run('Hall 1 - Dolby Atmos', 10, 10, 'Dolby Atmos');
    insertHall.run('Hall 2 - IMAX Laser', 10, 10, 'IMAX');
    insertHall.run('Hall 3 - Gold VIP', 10, 10, 'VIP');
    console.log('Seeded halls successfully.');
  }

  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (adminEmail && adminPassword && !db.prepare("SELECT id FROM users WHERE role = 'admin' AND email = ?").get(adminEmail)) {
    if (adminPassword.length < 12 || Buffer.byteLength(adminPassword) > 72) {
      throw new Error('ADMIN_PASSWORD must be at least 12 characters and at most 72 bytes.');
    }
    db.prepare("INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, 'admin')")
      .run('Cinema Admin', adminEmail, bcrypt.hashSync(adminPassword, 10));
  }

  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get();
  if (demo && userCount.count === 0) {
    const salt = bcrypt.genSaltSync(10);
    const adminPass = bcrypt.hashSync('admin123', salt);
    const userPass = bcrypt.hashSync('user123', salt);

    const insertUser = db.prepare('INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, ?)');
    insertUser.run('Super Admin', 'admin@ticketnau.com', adminPass, 'admin');
    insertUser.run('Tanvir Hasan', 'user@ticketnau.com', userPass, 'user');
    console.log('Seeded users (admin@ticketnau.com, user@ticketnau.com).');
  }

  // Seed sample rich movies if empty
  const movieCount = db.prepare('SELECT COUNT(*) as count FROM movies').get();
  const freshCatalog = movieCount.count === 0 && !db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'movies'").get();
  if (sampleCatalog && freshCatalog) {
    const insertMovie = db.prepare(`
      INSERT INTO movies (tmdb_id, title, genre, duration, description, poster_url, backdrop_url, trailer_url, rating, release_date, cast_json, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertMovie.run(
      27205,
      'Inception',
      'Sci-Fi, Action, Thriller',
      148,
      'Cobb, a skilled thief who steals corporate secrets through dream-sharing technology, is given the inverse task of planting an idea into the mind of a C.E.O., but his tragic past may doom the project and his team to disaster.',
      'https://image.tmdb.org/t/p/w500/ljsZTbVsrQSqZgWeep2B1QiDKuh.jpg',
      'https://image.tmdb.org/t/p/w1280/8ZTVqvKDQ8emSGUEMjsS4yHAwrp.jpg',
      'https://www.youtube.com/embed/YoHD9XEInc0',
      8.8,
      '2010-07-16',
      JSON.stringify([
        { name: 'Leonardo DiCaprio', character: 'Dom Cobb' },
        { name: 'Joseph Gordon-Levitt', character: 'Arthur' },
        { name: 'Elliot Page', character: 'Ariadne' },
        { name: 'Tom Hardy', character: 'Eames' },
        { name: 'Ken Watanabe', character: 'Saito' }
      ]),
      'now_showing'
    );

    insertMovie.run(
      155,
      'The Dark Knight',
      'Action, Crime, Drama',
      152,
      'Batman raises the stakes in his war on crime. With the help of Lt. Jim Gordon and District Attorney Harvey Dent, Batman sets out to dismantle the remaining criminal organizations that plague the streets.',
      'https://image.tmdb.org/t/p/w500/qJ2tW6WMUDux911r6m7haRef0WH.jpg',
      'https://image.tmdb.org/t/p/w1280/hkBaDkMWbLaf8B1rsqRqqYiqDrb.jpg',
      'https://www.youtube.com/embed/EXeTwQWrcwY',
      9.0,
      '2008-07-18',
      JSON.stringify([
        { name: 'Christian Bale', character: 'Bruce Wayne / Batman' },
        { name: 'Heath Ledger', character: 'Joker' },
        { name: 'Aaron Eckhart', character: 'Harvey Dent' },
        { name: 'Michael Caine', character: 'Alfred Pennyworth' }
      ]),
      'now_showing'
    );

    insertMovie.run(
      157336,
      'Interstellar',
      'Adventure, Drama, Sci-Fi',
      169,
      'The adventures of a group of explorers who make use of a newly discovered wormhole to surpass the limitations on human space travel and conquer the vast distances involved in an interstellar voyage.',
      'https://image.tmdb.org/t/p/w500/gEU2QniE6E77NI6lCU6MxlNBvIx.jpg',
      'https://image.tmdb.org/t/p/w1280/xJHokMbljvjADYdit5fK5VQsXEG.jpg',
      'https://www.youtube.com/embed/zSWdZVtXT7E',
      8.7,
      '2014-11-07',
      JSON.stringify([
        { name: 'Matthew McConaughey', character: 'Cooper' },
        { name: 'Anne Hathaway', character: 'Brand' },
        { name: 'Jessica Chastain', character: 'Murph' },
        { name: 'Michael Caine', character: 'Professor Brand' }
      ]),
      'now_showing'
    );

    insertMovie.run(
      693134,
      'Dune: Part Two',
      'Sci-Fi, Adventure',
      166,
      'Follow the mythic journey of Paul Atreides as he unites with Chani and the Fremen while on a path of revenge against the conspirators who destroyed his family.',
      'https://image.tmdb.org/t/p/w500/1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg',
      'https://image.tmdb.org/t/p/w1280/xOMo8BRK7PfcJv9JCnx7s5200bm.jpg',
      'https://www.youtube.com/embed/Way9Dexny3w',
      8.5,
      '2024-03-01',
      JSON.stringify([
        { name: 'Timothée Chalamet', character: 'Paul Atreides' },
        { name: 'Zendaya', character: 'Chani' },
        { name: 'Rebecca Ferguson', character: 'Lady Jessica' },
        { name: 'Javier Bardem', character: 'Stilgar' }
      ]),
      'coming_soon'
    );

    console.log('Seeded initial movies.');
  }

  // Seed sample showtimes if empty
  if (sampleCatalog && freshCatalog) {
    const insertShow = db.prepare(`
      INSERT INTO showtimes (movie_id, hall_id, show_date, show_time, price, format, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    // Helper to format date strings for today, tomorrow, day after
    const today = new Date(`${cinemaNow().date}T00:00:00Z`).getTime();
    const day = 86_400_000;
    const [d0, d1, d2] = [1, 2, 3].map(offset => new Date(today + day * offset).toISOString().slice(0, 10));

    // Movie 1: Inception
    insertShow.run(1, 1, d0, '14:30', 350.00, '2D', 'active');
    insertShow.run(1, 2, d0, '18:00', 450.00, 'IMAX', 'active');
    insertShow.run(1, 1, d1, '21:00', 380.00, '2D', 'active');

    // Movie 2: The Dark Knight
    insertShow.run(2, 2, d0, '21:30', 500.00, 'IMAX', 'active');
    insertShow.run(2, 1, d1, '15:00', 350.00, '2D', 'active');
    insertShow.run(2, 3, d1, '19:30', 600.00, 'IMAX', 'active');

    // Movie 3: Interstellar
    insertShow.run(3, 2, d1, '17:30', 450.00, 'IMAX', 'active');
    insertShow.run(3, 3, d2, '20:00', 600.00, 'IMAX', 'active');

    console.log('Seeded sample showtimes.');

    // Seed sample bookings for first showtime to populate admin dashboard
    const insertBooking = db.prepare(`
      INSERT INTO bookings (user_id, showtime_id, seat_row, seat_col, ticket_code, order_id, seat_price, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed')
    `);

    // Book seats E5, E6 for user 2
    const demoUser = db.prepare("SELECT id FROM users WHERE email = 'user@ticketnau.com'").get();
    if (demo && demoUser) {
      insertBooking.run(demoUser.id, 1, 'E', 5, 'TN-A9B8C7D1', 'sample-order-1', 350);
      insertBooking.run(demoUser.id, 1, 'E', 6, 'TN-A9B8C7D2', 'sample-order-1', 350);
      insertBooking.run(demoUser.id, 2, 'F', 5, 'TN-B8C7D6E3', 'sample-order-2', 450);
    }

    console.log('Seeded sample bookings.');
  }
}

module.exports = {
  db,
  initDB,
  transaction
};
