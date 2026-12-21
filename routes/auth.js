const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { db } = require('../database/init');
const { JWT_SECRET } = require('../middleware/auth');

const cookieOptions = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' };
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const defaultCollagePosters = [
  '/images/movies/1368337-poster.jpg',
  '/images/movies/1170608-poster.jpg',
  '/images/movies/1003596-poster.jpg',
  '/images/movies/1300968-poster.jpg'
];

function getCollagePosters() {
  try {
    const rows = db.prepare(
      "SELECT poster_url FROM movies WHERE status != 'archived' AND poster_url IS NOT NULL AND poster_url != '' " +
      "ORDER BY (tmdb_id IN (1368337, 1170608, 1003596, 1300968)) DESC, rating DESC, id DESC LIMIT 4"
    ).all();
    return rows.length === 4 ? rows.map(row => row.poster_url) : defaultCollagePosters;
  } catch {
    return defaultCollagePosters;
  }
}

function localRedirect(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\\\x00-\x1f]/.test(value) || value.startsWith('//')) return '';
  return value;
}

// GET /auth/login
router.get('/login', (req, res) => {
  if (req.user) {
    return res.redirect(localRedirect(req.query.redirect) || (req.user.role === 'admin' ? '/admin/dashboard' : '/'));
  }
  res.render('login', {
    title: 'Login - Ticket Nau',
    redirect: localRedirect(req.query.redirect),
    collagePosters: getCollagePosters(),
    error: null
  });
});

// POST /auth/login
router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const redirect = localRedirect(req.body?.redirect);

  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    return res.render('login', {
      title: 'Login - Ticket Nau',
      redirect: redirect || '',
      collagePosters: getCollagePosters(),
      error: 'Please provide both email and password.'
    });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email.trim().toLowerCase());

  const defaultDemoLogin = process.env.NODE_ENV === 'production' &&
    ((user?.email === 'admin@ticketnau.com' && password === 'admin123') ||
     (user?.email === 'user@ticketnau.com' && password === 'user123'));
  if (!user || defaultDemoLogin || !bcrypt.compareSync(password, user.password)) {
    return res.render('login', {
      title: 'Login - Ticket Nau',
      redirect: redirect || '',
      collagePosters: getCollagePosters(),
      error: 'Invalid email or password.'
    });
  }

  const token = jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    JWT_SECRET,
    { expiresIn: '7d' }
  );

  res.cookie('token', token, {
    ...cookieOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000
  });

  if (redirect) {
    return res.redirect(redirect);
  }

  if (user.role === 'admin') {
    return res.redirect('/admin/dashboard');
  }

  res.redirect('/');
});

// GET /auth/register
router.get('/register', (req, res) => {
  const redirect = localRedirect(req.query.redirect);
  if (req.user) return res.redirect(redirect || '/');
  res.render('register', {
    title: 'Register - Ticket Nau',
    redirect,
    collagePosters: getCollagePosters(),
    error: null,
    formData: {}
  });
});

// POST /auth/register
router.post('/register', (req, res) => {
  const body = req.body || {};
  const redirect = localRedirect(body.redirect);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const { password, confirmPassword } = body;

  if (!name || name.length > 100 || email.length > 254 || !emailPattern.test(email) || typeof password !== 'string') {
    return res.render('register', {
      title: 'Register - Ticket Nau',
      redirect,
      collagePosters: getCollagePosters(),
      error: 'Enter your name, a valid email address, and a password.',
      formData: { name, email }
    });
  }

  if (password !== confirmPassword) {
    return res.render('register', {
      title: 'Register - Ticket Nau',
      redirect,
      collagePosters: getCollagePosters(),
      error: 'Passwords do not match.',
      formData: { name, email }
    });
  }

  if (password.length < 6 || Buffer.byteLength(password) > 72) {
    return res.render('register', {
      title: 'Register - Ticket Nau',
      redirect,
      collagePosters: getCollagePosters(),
      error: 'Use at least 6 characters and no more than 72 bytes.',
      formData: { name, email }
    });
  }

  const normalizedEmail = email.trim().toLowerCase();

  const hashedPassword = bcrypt.hashSync(password, 10);
  const result = db.prepare("INSERT INTO users (name, email, password, role) VALUES (?, ?, ?, 'user') ON CONFLICT(email) DO NOTHING")
    .run(name, normalizedEmail, hashedPassword);
  if (!result.changes) {
    return res.render('register', {
      title: 'Register - Ticket Nau',
      redirect,
      collagePosters: getCollagePosters(),
      error: 'An account with this email already exists.',
      formData: { name, email }
    });
  }

  const token = jwt.sign(
    { id: Number(result.lastInsertRowid), email: normalizedEmail, role: 'user', name: name.trim() },
    JWT_SECRET,
    { expiresIn: '7d' }
  );

  res.cookie('token', token, {
    ...cookieOptions,
    maxAge: 7 * 24 * 60 * 60 * 1000
  });

  res.redirect(redirect || '/');
});

// GET /auth/logout
router.get('/logout', (req, res) => {
  res.clearCookie('token', cookieOptions);
  res.redirect('/');
});

module.exports = router;
