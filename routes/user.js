const express = require('express');
const router = express.Router();
const { db } = require('../database/init');
const { authenticateToken } = require('../middleware/auth');

// GET /user/dashboard
router.get('/dashboard', authenticateToken, (req, res) => {
  const bookings = db.prepare(`
    SELECT b.*, m.title as movie_title, m.poster_url, m.duration,
           s.show_date, s.show_time, COALESCE(b.seat_price, s.price) AS price, s.format,
           h.name as hall_name, h.screen_type
    FROM bookings b
    JOIN showtimes s ON b.showtime_id = s.id
    JOIN movies m ON s.movie_id = m.id
    JOIN halls h ON s.hall_id = h.id
    WHERE b.user_id = ?
    ORDER BY b.booked_at DESC
  `).all(req.user.id);

  const totalSpent = bookings.reduce((sum, b) => sum + (b.status === 'confirmed' ? b.price : 0), 0);
  const totalTickets = bookings.filter(b => b.status === 'confirmed').length;

  res.set('Cache-Control', 'private, no-store').render('user/dashboard', {
    title: 'My Bookings - Ticket Nau',
    bookings,
    totalSpent,
    totalTickets
  });
});

module.exports = router;
