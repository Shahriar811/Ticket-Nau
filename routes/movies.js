const express = require('express');
const router = express.Router();
const { db } = require('../database/init');
const { cinemaNow, upcomingShowSql } = require('../services/cinema');

// GET /movies
router.get('/', (req, res) => {
  const status = ['now_showing', 'coming_soon'].includes(req.query.status) ? req.query.status : 'all';
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const genre = typeof req.query.genre === 'string' ? req.query.genre.trim() : '';
  const now = cinemaNow();

  let query = 'SELECT m.*, COUNT(s.id) AS showtime_count FROM movies m LEFT JOIN showtimes s ON m.id = s.movie_id AND ' +
    upcomingShowSql + " WHERE m.status != 'archived'";
  const params = [now.date, now.time];

  if (status !== 'all') {
    query += ' AND m.status = ?';
    params.push(status);
  }

  if (search && search.trim()) {
    query += ' AND (m.title LIKE ? OR m.genre LIKE ? OR m.description LIKE ?)';
    const term = `%${search.trim()}%`;
    params.push(term, term, term);
  }

  if (genre && genre.trim()) {
    query += ' AND m.genre LIKE ?';
    params.push(`%${genre.trim()}%`);
  }

  query += ' GROUP BY m.id ORDER BY m.created_at DESC';

  const movies = db.prepare(query).all(...params);

  // Parse cast_json if needed
  movies.forEach(m => {
    try {
      m.cast = m.cast_json ? JSON.parse(m.cast_json) : [];
    } catch (e) {
      m.cast = [];
    }
  });

  res.render('movies', {
    title: 'Movies - Ticket Nau',
    movies,
    currentStatus: status || 'all',
    searchQuery: search || '',
    selectedGenre: genre || ''
  });
});

// GET /movies/:id
router.get('/:id', (req, res) => {
  const movie = db.prepare("SELECT * FROM movies WHERE id = ? AND status != 'archived'").get(req.params.id);

  if (!movie) {
    return res.status(404).render('error', {
      title: 'Movie Not Found',
      message: 'The movie you are looking for does not exist or has been removed.',
      status: 404
    });
  }

  try {
    movie.cast = movie.cast_json ? JSON.parse(movie.cast_json) : [];
    if (!Array.isArray(movie.cast)) movie.cast = [];
    movie.cast = movie.cast.filter(person => person && typeof person.name === 'string');
  } catch (e) {
    movie.cast = [];
  }

  // Fetch showtimes for this movie
  const now = cinemaNow();
  const showtimes = db.prepare(`
    SELECT s.*, h.name as hall_name, h.rows, h.cols, h.screen_type,
           (h.rows * h.cols) as total_seats,
           (SELECT COUNT(*) FROM bookings b WHERE b.showtime_id = s.id AND b.status = 'confirmed') as booked_seats
    FROM showtimes s
    JOIN halls h ON s.hall_id = h.id
    WHERE s.movie_id = ? AND ${upcomingShowSql}
    ORDER BY s.show_date ASC, s.show_time ASC
  `).all(movie.id, now.date, now.time);

  // Group showtimes by date
  const showtimesByDate = {};
  showtimes.forEach(st => {
    st.available_seats = st.total_seats - st.booked_seats;
    if (!showtimesByDate[st.show_date]) {
      showtimesByDate[st.show_date] = [];
    }
    showtimesByDate[st.show_date].push(st);
  });

  res.render('movie-detail', {
    title: `${movie.title} - Ticket Nau`,
    movie,
    showtimesByDate
  });
});

module.exports = router;
