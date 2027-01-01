const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const { cinemaNow, upcomingShowSql } = require('../services/cinema');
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

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Seed sample rich movies if empty
  const movieCount = db.prepare('SELECT COUNT(*) as count FROM movies').get();
  const freshCatalog = movieCount.count === 0 && !db.prepare("SELECT 1 FROM sqlite_sequence WHERE name = 'movies'").get();
  const insertMovie = db.prepare(`
    INSERT INTO movies (tmdb_id, title, genre, duration, description, poster_url, backdrop_url, trailer_url, rating, release_date, cast_json, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const lineup2026 = [
    [
      1003596,
      'Avengers: Doomsday',
      'Action, Sci-Fi, Adventure',
      151,
      'Beloved heroes from three distinct universes are thrust onto a deadly collision course as multiverse-collapsing incursions threaten total extinction. They must unite to confront an existential threat unlike anything they have ever faced: Doctor Doom.',
      'https://image.tmdb.org/t/p/w500/cWXtJhrlruF8CeYuaBGE8vdj3Q9.jpg',
      'https://image.tmdb.org/t/p/w1280/6KDDoTq8Vq3HuQHULzuvPiCJbMI.jpg',
      'https://www.youtube.com/embed/irVNGjRFZGk',
      6.9,
      '2026-12-18',
      JSON.stringify([
        { name: 'Robert Downey Jr.', character: 'Victor Von Doom / Doctor Doom' },
        { name: 'Pedro Pascal', character: 'Reed Richards / Mister Fantastic' },
        { name: 'Vanessa Kirby', character: 'Sue Storm / Invisible Woman' },
        { name: 'Chris Hemsworth', character: 'Thor' },
        { name: 'Anthony Mackie', character: 'Sam Wilson / Captain America' },
        { name: 'Florence Pugh', character: 'Yelena Belova' }
      ]),
      'now_showing'
    ],
    [
      1170608,
      'Dune: Part Three',
      'Sci-Fi, Adventure, Drama',
      150,
      'Set nearly two decades after Paul Atreides seized control of the Imperium, Emperor Paul confronts the devastating consequences of the holy war waged in his name. Haunted by visions of imperial collapse and a sweeping political conspiracy, he must face old allies and dangerous new threats.',
      'https://image.tmdb.org/t/p/w500/d43fvHQsIMa4kpyhKXw0haEJIvI.jpg',
      'https://image.tmdb.org/t/p/w1280/Ab0xvjvnZIbqKUItfX08jf1qH17.jpg',
      'https://www.youtube.com/embed/NdvqHc56lE0',
      7.9,
      '2026-12-18',
      JSON.stringify([
        { name: 'Timothée Chalamet', character: 'Paul Atreides' },
        { name: 'Zendaya', character: 'Chani' },
        { name: 'Florence Pugh', character: 'Princess Irulan' },
        { name: 'Rebecca Ferguson', character: 'Lady Jessica' },
        { name: 'Javier Bardem', character: 'Stilgar' },
        { name: 'Robert Pattinson', character: 'Scytale' }
      ]),
      'now_showing'
    ],
    [
      1300968,
      'The Hunger Games: Sunrise on the Reaping',
      'Sci-Fi, Action, Adventure',
      158,
      'Set 24 years before the events of the original Hunger Games, the 50th Annual Hunger Games—the Second Quarter Quell—pits twice the usual number of tributes against one another. Sixteen-year-old Haymitch Abernathy from District 12 enters the arena and dares to challenge the Capitol from within.',
      'https://image.tmdb.org/t/p/w500/5ffVOGY3x3Sn3jovzvycJeizpks.jpg',
      'https://image.tmdb.org/t/p/w1280/aqFZcr2dxSZ2UwWSo1WC6C0rwDf.jpg',
      'https://www.youtube.com/embed/lYXtL5TreOE',
      7.6,
      '2026-11-20',
      JSON.stringify([
        { name: 'Joseph Zada', character: 'Haymitch Abernathy' },
        { name: 'Mckenna Grace', character: 'Maysilee Donner' },
        { name: 'Ralph Fiennes', character: 'President Snow' },
        { name: 'Jesse Plemons', character: 'Plutarch Heavensbee' },
        { name: 'Elle Fanning', character: 'Effie Trinket' },
        { name: 'Kieran Culkin', character: 'Caesar Flickerman' }
      ]),
      'now_showing'
    ],
    [
      1400940,
      'Clayface',
      'Horror, Sci-Fi, Thriller',
      108,
      'After a local crime boss leaves rising Hollywood actor Matt Hagen horribly disfigured, he turns to an experimental treatment that restores his appearance. When unforeseen side effects warp his body and grip on reality, Matt spirals down a dark path of obsession and vengeance.',
      'https://image.tmdb.org/t/p/w500/9l1NuFjel2j89hiuiJbsxfblqjy.jpg',
      'https://image.tmdb.org/t/p/w1280/xSDoxv4pHvs4xZjvTb0Iqg1A6ro.jpg',
      'https://www.youtube.com/embed/OGO4Mqvo3jI',
      7.4,
      '2026-10-23',
      JSON.stringify([
        { name: 'Tom Rhys Harries', character: 'Matt Hagen / Clayface' },
        { name: 'Naomi Ackie', character: 'Caitlyn Corr' },
        { name: 'Max Minghella' },
        { name: 'David Dencik' },
        { name: 'Eddie Marsan' }
      ]),
      'now_showing'
    ],
    [
      1368337,
      'The Odyssey',
      'Action, Adventure, Fantasy',
      173,
      "Adapted from Homer's ancient Greek epic by Christopher Nolan, Odysseus, the king of Ithaca, endures a perilous decade-long voyage home after the Trojan War—confronting monsters, wrathful gods, and treacherous seas to reunite with his wife Penelope and son Telemachus.",
      'https://image.tmdb.org/t/p/w500/5rhTDKUhPYvpdQIijFIs5VoWsON.jpg',
      'https://image.tmdb.org/t/p/w1280/c7btGYblBnfAaw713WvFM0Kimc7.jpg',
      'https://www.youtube.com/embed/f_bKjZeJBBI',
      8.2,
      '2026-07-17',
      JSON.stringify([
        { name: 'Matt Damon', character: 'Odysseus' },
        { name: 'Tom Holland', character: 'Telemachus' },
        { name: 'Anne Hathaway', character: 'Penelope' },
        { name: 'Robert Pattinson', character: 'Antinous' },
        { name: 'Zendaya', character: 'Athena' },
        { name: "Lupita Nyong'o", character: 'Helen of Troy / Clytemnestra' }
      ]),
      'now_showing'
    ],
    [
      null,
      'King',
      'Action, Thriller',
      197,
      'Directed by Siddharth Anand, King follows a feared, enigmatic underworld figure haunted by a violent past. Thrust into a high-stakes game of power, betrayal, and vengeance, he risks everything to protect the one person who could change his fate.',
      '/images/movies/king-poster.jpg',
      '/images/movies/king-backdrop.jpg',
      'https://www.youtube.com/embed/ICA0FzFn1eE',
      0,
      '2026-12-24',
      JSON.stringify([
        { name: 'Shah Rukh Khan' },
        { name: 'Suhana Khan' },
        { name: 'Deepika Padukone' },
        { name: 'Abhishek Bachchan' },
        { name: 'Anil Kapoor' },
        { name: 'Rani Mukerji' }
      ]),
      'coming_soon'
    ]
  ];

  if (sampleCatalog && freshCatalog) {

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

    lineup2026.forEach(movie => insertMovie.run(...movie));
    db.prepare('INSERT OR IGNORE INTO schema_migrations (id) VALUES (?)').run('seed_2026_lineup_v1');

    console.log('Seeded initial movies.');
  }

  // One-time migration to add the 2026 lineup to existing sample catalogs (never resurrects deleted movies later)
  const applied2026 = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?').get('seed_2026_lineup_v1');
  if (sampleCatalog && !freshCatalog && !applied2026) {
    let added = 0;
    for (const movie of lineup2026) {
      const [tmdbId, title] = movie;
      const exists = tmdbId
        ? db.prepare('SELECT id FROM movies WHERE tmdb_id = ?').get(tmdbId)
        : db.prepare('SELECT id FROM movies WHERE title = ?').get(title);
      if (!exists) {
        insertMovie.run(...movie);
        added++;
      }
    }
    db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('seed_2026_lineup_v1');
    if (added > 0) console.log(`Added ${added} movie(s) from the 2026 lineup.`);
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

  // One-time migration to ensure every now_showing movie in a sample catalog has upcoming screenings
  const appliedNowShowingShows = db.prepare('SELECT 1 FROM schema_migrations WHERE id = ?').get('seed_now_showing_showtimes_v1');
  if (sampleCatalog && !appliedNowShowingShows) {
    const addedShows = seedMissingNowShowingShows();
    db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('seed_now_showing_showtimes_v1');
    if (addedShows > 0) console.log(`Added ${addedShows} upcoming showtime(s) for now-showing movies.`);
  }
}

function showInterval(date, time, duration) {
  const start = Date.parse(date + 'T' + time + ':00Z');
  return { start, end: start + ((duration || 120) + 20) * 60_000 };
}

function hasShowConflict(hallId, date, time, duration) {
  const requested = showInterval(date, time, duration);
  const nearby = db.prepare(`
    SELECT s.show_date, s.show_time, m.duration
    FROM showtimes s JOIN movies m ON m.id = s.movie_id
    WHERE s.hall_id = ? AND s.status = 'active'
      AND s.show_date BETWEEN date(?, '-1 day') AND date(?, '+1 day')
  `).all(hallId, date, date);
  return nearby.some(show => {
    const existing = showInterval(show.show_date, show.show_time, show.duration);
    return requested.start < existing.end && requested.end > existing.start;
  });
}

function seedMissingNowShowingShows() {
  const halls = db.prepare('SELECT id, screen_type FROM halls ORDER BY id').all();
  if (!halls.length) return 0;

  const now = cinemaNow();
  const moviesWithoutShows = db.prepare(`
    SELECT m.id, m.duration
    FROM movies m
    WHERE m.status = 'now_showing'
      AND NOT EXISTS (
        SELECT 1 FROM showtimes s
        WHERE s.movie_id = m.id AND ${upcomingShowSql}
      )
    ORDER BY m.id
  `).all(now.date, now.time);
  if (!moviesWithoutShows.length) return 0;

  const today = new Date(`${now.date}T00:00:00Z`).getTime();
  const day = 86_400_000;
  const days = [1, 2, 3].map(offset => new Date(today + day * offset).toISOString().slice(0, 10));
  const timeSlots = ['10:30', '14:00', '17:30', '21:00'];
  const hallPricing = (screenType, slotIdx) => {
    if (screenType === 'IMAX') return { format: 'IMAX', price: slotIdx >= 3 ? 500 : 450 };
    if (screenType === 'VIP') return { format: 'IMAX', price: 600 };
    return { format: slotIdx % 2 === 1 ? '3D' : '2D', price: slotIdx >= 3 ? 380 : 350 };
  };

  const insertShow = db.prepare(`
    INSERT INTO showtimes (movie_id, hall_id, show_date, show_time, price, format, status)
    VALUES (?, ?, ?, ?, ?, ?, 'active')
  `);

  let added = 0;
  moviesWithoutShows.forEach((movie, movieIdx) => {
    const usedDays = new Set();
    const usedHalls = new Set();
    let scheduled = 0;
    const target = Math.min(3, days.length);

    for (const requireNewDay of [true, false]) {
      for (let dOffset = 0; dOffset < days.length && scheduled < target; dOffset++) {
        const showDate = days[(movieIdx + dOffset) % days.length];
        if (requireNewDay && usedDays.has(showDate)) continue;

        let placed = false;
        for (const preferNewHall of [true, false]) {
          for (let hOffset = 0; hOffset < halls.length && !placed; hOffset++) {
            const hall = halls[(movieIdx + dOffset + hOffset) % halls.length];
            if (preferNewHall && usedHalls.has(hall.id)) continue;
            for (let tOffset = 0; tOffset < timeSlots.length && !placed; tOffset++) {
              const slotIdx = (movieIdx + dOffset + tOffset) % timeSlots.length;
              const showTime = timeSlots[slotIdx];
              if (hasShowConflict(hall.id, showDate, showTime, movie.duration)) continue;
              const { format, price } = hallPricing(hall.screen_type, slotIdx);
              insertShow.run(movie.id, hall.id, showDate, showTime, price, format);
              usedDays.add(showDate);
              usedHalls.add(hall.id);
              scheduled++;
              added++;
              placed = true;
            }
          }
        }
      }
    }
  });

  return added;
}

module.exports = {
  db,
  initDB,
  transaction
};
