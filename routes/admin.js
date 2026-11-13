const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const { db, transaction } = require('../database/init');
const { authenticateToken, isAdmin } = require('../middleware/auth');
const tmdbService = require('../services/tmdbService');

const { randomUUID } = require('node:crypto');
const { normalizeTrailer, isImageUrl } = require('../services/movie-media');
const { cinemaNow, isValidDate, isUpcoming, upcomingShowSql } = require('../services/cinema');

router.use(authenticateToken, isAdmin, (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

const { uploadsDir } = require('../services/storage-paths');
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 16, fieldSize: 64 * 1024 }
}).single('poster_file');

function posterExtension(buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'jpg';
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))) return 'gif';
  return null;
}

function renderMovieForm(res, movie, isEdit, error = '', status = 200) {
  return res.status(status).render('admin/movie-form', {
    title: (isEdit ? 'Edit movie' : 'Add movie') + ' | Ticket Nau',
    movie,
    isEdit,
    error,
    tmdbConfigured: tmdbService.isConfigured()
  });
}

function movieFields(body) {
  const keys = ['tmdb_id', 'title', 'genre', 'duration', 'description', 'poster_url', 'backdrop_url',
    'trailer_url', 'rating', 'release_date', 'cast_json', 'status'];
  return Object.fromEntries(keys.map(key => [key, typeof body[key] === 'string' ? body[key].trim() : '']));
}

function showInterval(date, time, duration) {
  const start = Date.parse(date + 'T' + time + ':00Z');
  return { start, end: start + (duration + 20) * 60_000 };
}

function findConflict(slot, duration, excludedId = 0) {
  const requested = showInterval(slot.show_date, slot.show_time, duration);
  const nearby = db.prepare(`
    SELECT s.*, m.title AS movie_title, m.duration
    FROM showtimes s JOIN movies m ON m.id = s.movie_id
    WHERE s.hall_id = ? AND s.status = 'active' AND s.id != ?
      AND s.show_date BETWEEN date(?, '-1 day') AND date(?, '+1 day')
  `).all(slot.hall_id, excludedId, slot.show_date, slot.show_date);
  return nearby.find(show => {
    const existing = showInterval(show.show_date, show.show_time, show.duration);
    return requested.start < existing.end && requested.end > existing.start;
  });
}

function validateMovie(movie, existing, file) {
  if (!movie.title || movie.title.length > 160) return 'Enter a movie title of up to 160 characters.';
  if (!Number.isInteger(Number(movie.duration)) || Number(movie.duration) < 1 || Number(movie.duration) > 600) {
    return 'Enter a runtime between 1 and 600 minutes.';
  }
  if (movie.rating === '' || !Number.isFinite(Number(movie.rating)) || Number(movie.rating) < 0 || Number(movie.rating) > 10) {
    return 'Enter a rating from 0 to 10.';
  }
  if (!['now_showing', 'coming_soon', 'archived'].includes(movie.status)) return 'Choose a valid listing status.';
  if (movie.release_date && !isValidDate(movie.release_date)) return 'Enter a valid release date.';
  if (!file && !isImageUrl(movie.poster_url)) return 'Enter a valid poster image URL.';
  if (!isImageUrl(movie.backdrop_url)) return 'Enter a valid backdrop image URL.';
  if (movie.trailer_url && !normalizeTrailer(movie.trailer_url)) return 'Enter a valid YouTube trailer link.';
  if (movie.tmdb_id && !/^[1-9]\d{0,11}$/.test(movie.tmdb_id)) return 'Choose a valid TMDB movie.';
  try {
    if (!Array.isArray(JSON.parse(movie.cast_json || '[]'))) return 'Cast information must be a list.';
  } catch {
    return 'Cast information is invalid.';
  }

  if (existing && Number(movie.duration) > existing.duration && movie.status !== 'archived') {
    const now = cinemaNow();
    const upcoming = db.prepare(`
      SELECT s.* FROM showtimes s WHERE s.movie_id = ? AND s.status = 'active' AND (s.show_date, s.show_time) > (?, ?)
    `).all(existing.id, now.date, now.time);
    const conflicts = upcoming.some(slot => findConflict(slot, Number(movie.duration), slot.id));
    if (conflicts) return 'The new runtime overlaps an upcoming screening. Adjust its showtime before extending the runtime.';
  }

  return null;
}

function saveMovie(req, res, next) {
  const isEdit = Boolean(req.params.id);
  const existing = isEdit ? db.prepare('SELECT * FROM movies WHERE id = ?').get(req.params.id) : null;
  if (isEdit && !existing) {
    return res.status(404).render('error', { title: 'Movie not found', message: 'Open an existing movie to edit it.', status: 404 });
  }

  upload(req, res, error => {
    if (error) return renderMovieForm(res, existing, isEdit, 'Choose one image under 5 MB and try again.', 400);
    const movie = { ...movieFields(req.body || {}), id: existing?.id };
    const extension = req.file ? posterExtension(req.file.buffer) : null;
    if (req.file && !extension) return renderMovieForm(res, movie, isEdit, 'Upload a JPEG, PNG, WebP, or GIF image.', 400);

    let uploadedFile;
    try {
      const validationError = transaction(() => {
        const latest = isEdit ? db.prepare('SELECT * FROM movies WHERE id = ?').get(existing.id) : null;
        if (isEdit && !latest) return 'This movie was removed while you were editing it.';
        const problem = validateMovie(movie, latest, req.file);
        if (problem) return problem;
        const tmdbId = movie.tmdb_id ? Number(movie.tmdb_id) : null;
        if (tmdbId && db.prepare('SELECT id FROM movies WHERE tmdb_id = ? AND id != ?').get(tmdbId, existing?.id ?? 0)) {
          return 'This TMDB movie is already in your catalog.';
        }

        let posterUrl = movie.poster_url;
        if (req.file) {
          fs.mkdirSync(uploadsDir, { recursive: true });
          const filename = 'poster-' + randomUUID() + '.' + extension;
          uploadedFile = path.join(uploadsDir, filename);
          fs.writeFileSync(uploadedFile, req.file.buffer, { flag: 'wx' });
          posterUrl = '/uploads/' + filename;
        }

        const values = [tmdbId, movie.title, movie.genre, Number(movie.duration), movie.description,
          posterUrl, movie.backdrop_url, normalizeTrailer(movie.trailer_url), Number(movie.rating),
          movie.release_date || null, movie.cast_json || '[]', movie.status];
        if (isEdit) {
          db.prepare(`
            UPDATE movies SET tmdb_id = ?, title = ?, genre = ?, duration = ?, description = ?, poster_url = ?,
              backdrop_url = ?, trailer_url = ?, rating = ?, release_date = ?, cast_json = ?, status = ? WHERE id = ?
          `).run(...values, existing.id);
          if (movie.status === 'archived') cancelUpcomingMovieShows(existing.id);
        } else {
          db.prepare(`
            INSERT INTO movies (tmdb_id, title, genre, duration, description, poster_url, backdrop_url,
              trailer_url, rating, release_date, cast_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(...values);
        }
      });

      if (validationError) return renderMovieForm(res, movie, isEdit, validationError, 400);
      return res.redirect(303, '/admin/movies?success=' + encodeURIComponent(isEdit ? 'Movie updated.' : 'Movie added.'));
    } catch (err) {
      if (uploadedFile && fs.existsSync(uploadedFile)) fs.unlinkSync(uploadedFile);
      return next(err);
    }
  });
}

function cancelShow(id) {
  db.prepare("UPDATE showtimes SET status = 'cancelled' WHERE id = ?").run(id);
  db.prepare("UPDATE bookings SET status = 'cancelled' WHERE showtime_id = ? AND status = 'confirmed'").run(id);
}

function cancelUpcomingMovieShows(movieId) {
  const now = cinemaNow();
  const shows = db.prepare(`
    SELECT id FROM showtimes WHERE movie_id = ? AND status = 'active' AND (show_date, show_time) > (?, ?)
  `).all(movieId, now.date, now.time);
  shows.forEach(show => cancelShow(show.id));
}

// GET /admin/dashboard
router.get('/dashboard', (req, res) => {
  const totalSold = db.prepare("SELECT COUNT(*) as count FROM bookings WHERE status = 'confirmed'").get().count;

  const totalRevenue = db.prepare(`
    SELECT COALESCE(SUM(COALESCE(b.seat_price, s.price)), 0) as revenue
    FROM bookings b
    JOIN showtimes s ON b.showtime_id = s.id
    WHERE b.status = 'confirmed'
  `).get().revenue;

  const totalUsers = db.prepare("SELECT COUNT(*) as count FROM users WHERE role = 'user'").get().count;
  const activeMovies = db.prepare("SELECT COUNT(*) as count FROM movies WHERE status = 'now_showing'").get().count;

  const recentBookings = db.prepare(`
    SELECT b.*, u.name as user_name, u.email as user_email,
           m.title as movie_title, h.name as hall_name,
           s.show_date, s.show_time, COALESCE(b.seat_price, s.price) AS price
    FROM bookings b
    JOIN users u ON b.user_id = u.id
    JOIN showtimes s ON b.showtime_id = s.id
    JOIN movies m ON s.movie_id = m.id
    JOIN halls h ON s.hall_id = h.id
    ORDER BY b.booked_at DESC
    LIMIT 10
  `).all();

  const movieStats = db.prepare(`
    SELECT m.id, m.title, m.poster_url, m.status,
           COUNT(b.id) as tickets_sold,
           COALESCE(SUM(CASE WHEN b.id IS NOT NULL THEN COALESCE(b.seat_price, s.price) END), 0) as revenue
    FROM movies m
    LEFT JOIN showtimes s ON m.id = s.movie_id
    LEFT JOIN bookings b ON s.id = b.showtime_id AND b.status = 'confirmed'
    GROUP BY m.id
    ORDER BY tickets_sold DESC
    LIMIT 6
  `).all();

  res.render('admin/dashboard', {
    title: 'Admin Dashboard - Ticket Nau',
    stats: {
      totalSold,
      totalRevenue,
      totalUsers,
      activeMovies
    },
    recentBookings,
    movieStats
  });
});

// GET /admin/movies
router.get('/movies', (req, res) => {
  const now = cinemaNow();
  const movies = db.prepare(`
    SELECT m.*,
           (SELECT COUNT(*) FROM showtimes s WHERE s.movie_id = m.id AND ${upcomingShowSql}) as active_shows,
           (SELECT COUNT(*) FROM bookings b JOIN showtimes s ON b.showtime_id = s.id WHERE s.movie_id = m.id AND b.status = 'confirmed') as total_sold,
           EXISTS (SELECT 1 FROM bookings b JOIN showtimes s ON s.id = b.showtime_id WHERE s.movie_id = m.id) AS has_history
    FROM movies m
    ORDER BY m.created_at DESC
  `).all(now.date, now.time);

  res.render('admin/manage-movies', {
    title: 'Manage Movies - Ticket Nau Admin',
    movies,
    success: typeof req.query.success === 'string' ? req.query.success : '',
    tmdbConfigured: tmdbService.isConfigured()
  });
});

// AJAX GET /admin/movies/search-tmdb
router.get('/movies/search-tmdb', async (req, res) => {
  const query = req.query.q;
  if (typeof query !== 'string' || !query.trim()) {
    return res.json({ results: [] });
  }

  const result = await tmdbService.searchMovies(query.trim());
  res.json(result);
});

// AJAX GET /admin/movies/import-tmdb/:tmdbId
router.get('/movies/import-tmdb/:tmdbId', async (req, res) => {
  if (!/^[1-9]\d{0,11}$/.test(req.params.tmdbId)) return res.status(400).json({ error: 'Invalid movie ID.' });
  const result = await tmdbService.getMovieDetails(req.params.tmdbId);
  res.json(result);
});

router.get('/movies/add', (req, res) => renderMovieForm(res, null, false));
router.post('/movies/add', saveMovie);

router.get('/movies/edit/:id', (req, res) => {
  const movie = db.prepare('SELECT * FROM movies WHERE id = ?').get(req.params.id);
  if (!movie) {
    return res.status(404).render('error', { title: 'Movie not found', message: 'Open an existing movie to edit it.', status: 404 });
  }
  return renderMovieForm(res, movie, true);
});

router.post('/movies/edit/:id', saveMovie);

router.post('/movies/delete/:id', (req, res) => {
  const movieId = req.params.id;
  const archived = transaction(() => {
    const history = db.prepare(`
      SELECT 1 FROM bookings b JOIN showtimes s ON s.id = b.showtime_id WHERE s.movie_id = ? LIMIT 1
    `).get(movieId);
    if (!history) {
      db.prepare('DELETE FROM movies WHERE id = ?').run(movieId);
      return false;
    }

    db.prepare("UPDATE movies SET status = 'archived' WHERE id = ?").run(movieId);
    cancelUpcomingMovieShows(movieId);
    return true;
  });

  const message = archived ? 'Movie archived. Booking history is still available.' : 'Movie deleted.';
  return res.redirect(303, '/admin/movies?success=' + encodeURIComponent(message));
});


function showForm(req, res, { editShow = null, form = null, error = '', status = 200 } = {}) {
  const showtimes = db.prepare(`
    SELECT s.*, m.title AS movie_title, m.poster_url, m.duration, m.status AS movie_status,
           h.name AS hall_name, h.rows * h.cols AS total_seats,
           (SELECT COUNT(*) FROM bookings b WHERE b.showtime_id = s.id AND b.status = 'confirmed') AS booked_seats,
           EXISTS (SELECT 1 FROM bookings b WHERE b.showtime_id = s.id) AS has_history
    FROM showtimes s
    JOIN movies m ON s.movie_id = m.id
    JOIN halls h ON s.hall_id = h.id
    ORDER BY s.show_date DESC, s.show_time ASC
  `).all();
  const movies = db.prepare("SELECT id, title, duration FROM movies WHERE status != 'archived' ORDER BY title").all();
  const halls = db.prepare('SELECT id, name, screen_type FROM halls ORDER BY id').all();

  return res.status(status).render('admin/manage-shows', {
    title: 'Showtimes | Ticket Nau',
    showtimes,
    movies,
    halls,
    today: cinemaNow().date,
    editShow,
    form: form || editShow || { show_date: cinemaNow().date, show_time: '18:00', price: 350, format: '2D' },
    error,
    success: typeof req.query.success === 'string' ? req.query.success : ''
  });
}

function findEditableShow(id) {
  return db.prepare(`
    SELECT s.*, m.status AS movie_status,
      EXISTS (SELECT 1 FROM bookings b WHERE b.showtime_id = s.id) AS has_history
    FROM showtimes s JOIN movies m ON m.id = s.movie_id WHERE s.id = ?
  `).get(id);
}

router.get('/shows', (req, res) => showForm(req, res));
router.get('/shows/edit/:id', (req, res) => {
  const show = findEditableShow(req.params.id);
  if (!show || show.status !== 'active' || show.movie_status === 'archived' || !isUpcoming(show.show_date, show.show_time)) {
    return showForm(req, res, { error: 'Only upcoming, active showtimes can be edited.', status: 404 });
  }
  return showForm(req, res, { editShow: show });
});

function saveShow(req, res) {
  const id = req.params.id;
  const form = Object.fromEntries(['movie_id', 'hall_id', 'show_date', 'show_time', 'price', 'format'].map(key =>
    [key, typeof req.body?.[key] === 'string' ? req.body[key].trim() : '']
  ));

  const result = transaction(() => {
    const editShow = id ? findEditableShow(id) : null;
    if (id && (!editShow || editShow.status !== 'active' || editShow.movie_status === 'archived' || !isUpcoming(editShow.show_date, editShow.show_time))) {
      return { error: 'Only upcoming, active showtimes can be edited.', status: 404 };
    }
    const slot = editShow?.has_history ? { ...form, movie_id: editShow.movie_id, hall_id: editShow.hall_id, format: editShow.format } : form;
    const price = Number(slot.price);
    const failure = error => ({ error, status: 400, editShow, form: slot });
    if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(String(slot.price)) || price < 0) {
      return failure('Enter a ticket price from ৳0 to ৳99,999.99.');
    }

    const movie = db.prepare("SELECT duration FROM movies WHERE id = ? AND status != 'archived'").get(slot.movie_id);
    const hall = db.prepare('SELECT id FROM halls WHERE id = ?').get(slot.hall_id);
    if (!movie || !hall || !['2D', '3D', 'IMAX', '4DX'].includes(slot.format)) return failure('Choose a movie, auditorium, and format.');
    if (!isValidDate(slot.show_date) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(slot.show_time) ||
        !isUpcoming(slot.show_date, slot.show_time)) {
      return failure('Choose a future date and time in the cinema’s time zone.');
    }

    const conflict = findConflict(slot, movie.duration, id ? Number(id) : 0);
    if (conflict) {
      return failure('This auditorium is reserved for ' + conflict.movie_title + ' on ' + conflict.show_date + ' at ' + conflict.show_time + '. Allow 20 minutes for turnover.');
    }
    const values = [slot.movie_id, slot.hall_id, slot.show_date, slot.show_time, price, slot.format];
    if (id) {
      db.prepare('UPDATE showtimes SET movie_id = ?, hall_id = ?, show_date = ?, show_time = ?, price = ?, format = ? WHERE id = ?')
        .run(...values, id);
    } else {
      db.prepare('INSERT INTO showtimes (movie_id, hall_id, show_date, show_time, price, format) VALUES (?, ?, ?, ?, ?, ?)')
        .run(...values);
    }
    return {};
  });

  if (result.error) return showForm(req, res, result);
  return res.redirect(303, '/admin/shows?success=' + encodeURIComponent(id ? 'Showtime updated.' : 'Showtime scheduled.'));
}

router.post('/shows/add', saveShow);
router.post('/shows/edit/:id', saveShow);

router.post('/shows/delete/:id', (req, res) => {
  const outcome = transaction(() => {
    const show = findEditableShow(req.params.id);
    if (!show || show.status !== 'active') return null;
    if (!show.has_history) {
      db.prepare('DELETE FROM showtimes WHERE id = ?').run(show.id);
      return 'Showtime deleted.';
    }
    if (!isUpcoming(show.show_date, show.show_time)) return null;
    cancelShow(show.id);
    return 'Showtime cancelled. Its tickets are marked cancelled.';
  });

  if (!outcome) return showForm(req, res, { error: 'This showtime cannot be removed.', status: 400 });
  return res.redirect(303, '/admin/shows?success=' + encodeURIComponent(outcome));
});


// GET /admin/bookings (View who bought tickets, how many sold)
router.get('/bookings', (req, res) => {
  const movie_id = typeof req.query.movie_id === 'string' ? req.query.movie_id : '';
  const search = typeof req.query.search === 'string' ? req.query.search : '';

  let query = `
    SELECT b.*, u.name as user_name, u.email as user_email,
           m.title as movie_title, m.poster_url,
           h.name as hall_name,
           s.show_date, s.show_time, COALESCE(b.seat_price, s.price) AS price, s.format
    FROM bookings b
    JOIN users u ON b.user_id = u.id
    JOIN showtimes s ON b.showtime_id = s.id
    JOIN movies m ON s.movie_id = m.id
    JOIN halls h ON s.hall_id = h.id
    WHERE 1=1
  `;
  const params = [];

  if (movie_id) {
    query += ' AND m.id = ?';
    params.push(movie_id);
  }

  if (search && search.trim()) {
    query += ' AND (u.name LIKE ? OR u.email LIKE ? OR b.ticket_code LIKE ?)';
    const term = `%${search.trim()}%`;
    params.push(term, term, term);
  }

  query += ' ORDER BY b.booked_at DESC';

  const bookings = db.prepare(query).all(...params);
  const movies = db.prepare('SELECT id, title FROM movies ORDER BY title ASC').all();

  const totalTickets = bookings.filter(b => b.status === 'confirmed').length;
  const totalRevenue = bookings.filter(b => b.status === 'confirmed').reduce((sum, b) => sum + b.price, 0);

  res.render('admin/bookings', {
    title: 'All Bookings - Ticket Nau Admin',
    bookings,
    movies,
    selectedMovie: movie_id || '',
    searchQuery: search || '',
    totalTickets,
    totalRevenue
  });
});

// GET /admin/seat-map/:showtimeId (Admin visual seat occupancy map)
router.get('/seat-map/:showtimeId', (req, res) => {
  const showtimeId = req.params.showtimeId;

  const showtime = db.prepare(`
    SELECT s.*, m.title as movie_title, m.poster_url, m.duration,
           h.name as hall_name, h.rows as hall_rows, h.cols as hall_cols, h.screen_type
    FROM showtimes s
    JOIN movies m ON s.movie_id = m.id
    JOIN halls h ON s.hall_id = h.id
    WHERE s.id = ?
  `).get(showtimeId);

  if (!showtime) {
    return res.status(404).render('error', {
      title: 'Showtime Not Found',
      message: 'Showtime does not exist.',
      status: 404
    });
  }

  const bookedSeats = db.prepare(`
    SELECT b.seat_row, b.seat_col, b.ticket_code, b.booked_at, COALESCE(b.seat_price, s.price) AS price,
           u.name as user_name, u.email as user_email
    FROM bookings b
    JOIN users u ON b.user_id = u.id
    JOIN showtimes s ON s.id = b.showtime_id
    WHERE b.showtime_id = ? AND b.status = 'confirmed'
  `).all(showtimeId);

  const seatMap = {};
  bookedSeats.forEach(s => {
    seatMap[`${s.seat_row}${s.seat_col}`] = {
      isBooked: true,
      ticketCode: s.ticket_code,
      userName: s.user_name,
      userEmail: s.user_email,
      bookedAt: s.booked_at
    };
  });

  const totalSeats = showtime.hall_rows * showtime.hall_cols;
  const takenCount = bookedSeats.length;
  const availableCount = totalSeats - takenCount;
  const occupancyRate = Math.round((takenCount / totalSeats) * 100);

  res.render('admin/seat-map', {
    title: `Seat Map: ${showtime.movie_title} (${showtime.show_date} ${showtime.show_time})`,
    showtime,
    seatMap,
    totalSeats,
    takenCount,
    availableCount,
    occupancyRate,
    revenue: bookedSeats.reduce((sum, seat) => sum + seat.price, 0)
  });
});

module.exports = router;
