const jwt = require('jsonwebtoken');
const { db } = require('../database/init');

const { randomBytes } = require('node:crypto');
const configuredSecret = process.env.JWT_SECRET;
const JWT_SECRET = configuredSecret && configuredSecret.length >= 32 && configuredSecret !== 'ticket_nau_super_secret_jwt_key_2026'
  ? configuredSecret
  : randomBytes(32).toString('hex');

if (process.env.NODE_ENV === 'production' && JWT_SECRET !== configuredSecret) {
  throw new Error('Set a unique JWT_SECRET of at least 32 characters for production.');
}

function getUserFromToken(token) {
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded || !decoded.id) return null;
    const user = db.prepare('SELECT id, name, email, role FROM users WHERE id = ?').get(decoded.id);
    return user || null;
  } catch (err) {
    return null;
  }
}

function optionalAuth(req, res, next) {
  const token = req.cookies?.token || (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.split(' ')[1] : null);
  const user = getUserFromToken(token);
  req.user = user;
  res.locals.user = user;
  res.locals.currentPath = req.path;
  next();
}

function authenticateToken(req, res, next) {
  const user = req.user;
  if (!user) {
    if (req.is('application/json') || req.xhr || req.headers.accept?.includes('json')) {
      return res.status(401).json({ error: 'Please login to continue' });
    }
    return res.redirect(`/auth/login?redirect=${encodeURIComponent(req.originalUrl)}`);
  }

  req.user = user;
  res.locals.user = user;
  next();
}

function isAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    if (req.xhr || req.headers.accept?.includes('json')) {
      return res.status(403).json({ error: 'Admin privileges required' });
    }
    return res.status(403).render('error', {
      title: 'Access Denied',
      message: 'You need administrator privileges to view this page.',
      status: 403
    });
  }
  next();
}

module.exports = {
  JWT_SECRET,
  optionalAuth,
  authenticateToken,
  isAdmin
};
