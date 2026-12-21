require('dotenv').config();
const express = require('express');
const path = require('node:path');
const cookieParser = require('cookie-parser');
const { initDB, db } = require('./database/init');
const { optionalAuth } = require('./middleware/auth');
const { cinemaNow, cinemaTimeZone, isUpcoming, seatRowLabel, upcomingShowSql } = require('./services/cinema');
const { normalizeTrailer, posterImage, backdropImage } = require('./services/movie-media');
const { uploadsDir } = require('./services/storage-paths');

initDB();

const app = express();
const port = process.env.PORT || 3000;
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});
app.use('/uploads', express.static(uploadsDir, { fallthrough: false, index: false, redirect: false }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => {
  db.prepare('SELECT 1').get();
  res.type('text/plain').send('ok');
});
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());
app.use(optionalAuth);

app.use((req, res, next) => {
  res.locals.formatCurrency = amount => '৳' + Number(amount || 0).toLocaleString('en-BD', { maximumFractionDigits: 2 });
  res.locals.formatDate = date => date ? new Date(date + 'T00:00:00Z').toLocaleDateString('en-US', {
    timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric', year: 'numeric'
  }) : '';
  res.locals.formatTime = time => {
    if (!time) return '';
    const [hour, minute] = time.split(':');
    return (Number(hour) % 12 || 12) + ':' + minute + (Number(hour) >= 12 ? ' PM' : ' AM');
  };
  res.locals.isUpcoming = isUpcoming;
  res.locals.posterImage = posterImage;
  res.locals.backdropImage = backdropImage;
  res.locals.seatRowLabel = seatRowLabel;
  res.locals.cinemaTimeZone = cinemaTimeZone;
  res.locals.demoMode = process.env.NODE_ENV !== 'production';
  res.locals.safeTrailer = normalizeTrailer;
  next();
});

app.get('/', (req, res) => {
  const now = cinemaNow();
  const nowShowing = db.prepare(
    'SELECT m.*, (SELECT COUNT(*) FROM showtimes s WHERE s.movie_id = m.id AND ' + upcomingShowSql + ') AS active_shows ' +
    "FROM movies m WHERE m.status = 'now_showing' ORDER BY m.rating DESC, m.title"
  ).all(now.date, now.time);
  const comingSoon = db.prepare("SELECT * FROM movies WHERE status = 'coming_soon' ORDER BY release_date ASC").all();

  const widescreen = movie => {
    const url = backdropImage(movie.backdrop_url);
    return url && url !== posterImage(movie.poster_url);
  };
  const nowSlides = [...nowShowing]
    .filter(widescreen)
    .sort((a, b) => (b.release_date || '').localeCompare(a.release_date || '') || (b.rating || 0) - (a.rating || 0));
  const comingSlides = comingSoon.filter(widescreen).map(movie => ({ ...movie, active_shows: 0 }));
  // Feature the latest 2026 releases first, weaving in upcoming premieres like King before classics
  const featuredMovies = [
    ...nowSlides.filter(movie => (movie.release_date || '') >= '2026-01-01'),
    ...comingSlides,
    ...nowSlides.filter(movie => (movie.release_date || '') < '2026-01-01')
  ];
  const featuredMovie = featuredMovies[0] || nowShowing[0];

  res.render('index', {
    title: 'Ticket Nau | Cinema tickets',
    featuredMovie,
    featuredMovies,
    nowShowing,
    comingSoon
  });
});

app.use('/auth', require('./routes/auth'));
app.use('/movies', require('./routes/movies'));
app.use('/bookings', require('./routes/bookings'));
app.use('/user', require('./routes/user'));
app.use('/admin', require('./routes/admin'));

app.use((req, res) => {
  res.status(404).render('error', {
    title: 'Page not found',
    message: 'This page may have moved.',
    status: 404
  });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) console.error('[Server error]', err);
  const message = status < 500 ? 'Check your input and try again.' : 'Something went wrong. Please try again.';
  if (req.headers.accept?.includes('application/json')) return res.status(status).json({ error: message });
  return res.status(status).render('error', { title: 'Request unsuccessful', message, status });
});

if (require.main === module) {
  const host = process.env.HOST || (process.env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1');
  app.listen(port, host, () => {
    console.log('Ticket Nau is listening on ' + host + ':' + port);
  });
}

module.exports = app;
