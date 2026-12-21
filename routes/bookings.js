const express = require('express');
const { randomBytes, randomUUID } = require('node:crypto');
const QRCode = require('qrcode');
const { db, transaction } = require('../database/init');
const { authenticateToken } = require('../middleware/auth');
const { cinemaNow, seatRowLabel, upcomingShowSql } = require('../services/cinema');

const router = express.Router();
const maxSeats = 8;
const orderIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function findBookableShow(id) {
  const now = cinemaNow();
  return db.prepare(
    "SELECT s.*, m.title AS movie_title, m.poster_url, m.backdrop_url, m.trailer_url, m.duration AS movie_duration, m.genre AS movie_genre, " +
    "h.name AS hall_name, h.screen_type, h.rows AS hall_rows, h.cols AS hall_cols " +
    "FROM showtimes s JOIN movies m ON m.id = s.movie_id JOIN halls h ON h.id = s.hall_id " +
    "WHERE s.id = ? AND m.status != 'archived' AND " + upcomingShowSql
  ).get(id, now.date, now.time);
}

function getMovieShowtimes(movieId) {
  const now = cinemaNow();
  return db.prepare(
    "SELECT s.id, s.show_date, s.show_time, s.format, s.price, h.name AS hall_name " +
    "FROM showtimes s JOIN halls h ON h.id = s.hall_id " +
    "WHERE s.movie_id = ? AND " + upcomingShowSql + " " +
    "ORDER BY s.show_date ASC, s.show_time ASC"
  ).all(movieId, now.date, now.time);
}

function getBookedSeats(showtimeId, userId) {
  return db.prepare(
    "SELECT seat_row, seat_col, user_id FROM bookings WHERE showtime_id = ? AND status = 'confirmed'"
  ).all(showtimeId).map(seat => ({
    seat: seat.seat_row + seat.seat_col,
    isMine: seat.user_id === userId
  }));
}

router.get('/select-seat/:showtimeId', (req, res) => {
  const showtime = findBookableShow(req.params.showtimeId);
  if (!showtime) {
    return res.status(404).render('error', {
      title: 'Showtime unavailable',
      message: 'This screening may have ended or been cancelled. Choose another showtime from the movie lineup.',
      status: 404
    });
  }

  res.set('Cache-Control', 'no-store').render('seat-select', {
    title: 'Select seats | ' + showtime.movie_title,
    showtime,
    otherShowtimes: getMovieShowtimes(showtime.movie_id),
    bookedMap: Object.fromEntries(getBookedSeats(showtime.id, req.user?.id).map(seat => [seat.seat, seat])),
    maxSeats
  });
});

router.get('/availability/:showtimeId', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const showtime = findBookableShow(req.params.showtimeId);
  if (!showtime) return res.status(404).json({ error: 'This screening is no longer available.' });
  return res.json({ booked: getBookedSeats(showtime.id, req.user?.id), price: showtime.price, start: showtime.show_date + 'T' + showtime.show_time });
});

function reserveSeats({ showtimeId, seats, orderId, expectedPrice, expectedStart }, userId) {
  const previous = db.prepare('SELECT * FROM bookings WHERE order_id = ? AND user_id = ? ORDER BY id')
    .all(orderId, userId);
  if (previous.length) {
    const sameOrder = previous.length === seats.length && previous.every(ticket =>
      ticket.showtime_id === showtimeId && seats.some(seat =>
        seat.row === ticket.seat_row && seat.col === ticket.seat_col
      )
    );
    return sameOrder
      ? { ticketCodes: previous.map(ticket => ticket.ticket_code) }
      : { status: 409, error: 'This booking reference is already in use. Try again.' };
  }

  const showtime = findBookableShow(showtimeId);
  if (!showtime) return { status: 404, error: 'This screening is no longer available.' };

  if (expectedStart !== undefined && expectedStart !== showtime.show_date + 'T' + showtime.show_time) {
    return { status: 409, error: 'This screening was rescheduled. Reload the page to see the new time.' };
  }

  const rows = new Set(Array.from({ length: showtime.hall_rows }, (_, index) => seatRowLabel(index)));
  const keys = seats.map(seat => seat.row + seat.col);
  if (new Set(keys).size !== seats.length || seats.some(seat => !rows.has(seat.row) || seat.col < 1 || seat.col > showtime.hall_cols)) {
    return { status: 400, error: 'Choose distinct seats from the auditorium map.' };
  }

  if (expectedPrice !== undefined && expectedPrice !== showtime.price) {
    return { status: 409, error: 'The ticket price changed. Review the updated total before confirming.' };
  }

  const booked = getBookedSeats(showtimeId, userId);
  const taken = booked.filter(seat => keys.includes(seat.seat));
  if (taken.length) {
    return { status: 409, error: 'Some seats were just booked. Pick another seat to continue.', booked };
  }

  const insert = db.prepare(
    "INSERT INTO bookings (user_id, showtime_id, seat_row, seat_col, ticket_code, order_id, seat_price, status) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, 'confirmed')"
  );
  const ticketCodes = seats.map(seat => {
    const code = 'TN-' + randomBytes(8).toString('hex').toUpperCase();
    insert.run(userId, showtimeId, seat.row, seat.col, code, orderId, showtime.price);
    return code;
  });

  return { ticketCodes };
}

router.post('/book', authenticateToken, (req, res, next) => {
  const { showtimeId, seats, expectedPrice, expectedStart } = req.body || {};
  const orderId = req.body?.orderId ?? randomUUID();
  if (!Number.isSafeInteger(showtimeId) || showtimeId <= 0 ||
      typeof orderId !== 'string' || !orderIdPattern.test(orderId) ||
      !Array.isArray(seats) || seats.length < 1 || seats.length > maxSeats ||
      seats.some(seat => typeof seat?.row !== 'string' || !Number.isInteger(seat.col))) {
    return res.status(400).json({ error: 'Choose up to ' + maxSeats + ' valid seats before confirming.' });
  }

  try {
    const result = transaction(() => reserveSeats({ showtimeId, seats, orderId, expectedPrice, expectedStart }, req.user.id));
    if (result.error) return res.status(result.status).json({ error: result.error, booked: result.booked });

    const { ticketCodes } = result;
    return res.json({
      success: true,
      primaryTicketCode: ticketCodes[0],
      ticketCodes,
      redirectUrl: '/bookings/ticket/' + ticketCodes[0]
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/ticket/:ticketCode', authenticateToken, async (req, res, next) => {
  try {
    const ticket = db.prepare(
      "SELECT b.*, u.name AS user_name, u.email AS user_email, m.title AS movie_title, m.genre, m.duration, m.rating, " +
      "s.show_date, s.show_time, s.format, COALESCE(b.seat_price, s.price) AS price, h.name AS hall_name " +
      "FROM bookings b JOIN users u ON b.user_id = u.id JOIN showtimes s ON b.showtime_id = s.id " +
      "JOIN movies m ON s.movie_id = m.id JOIN halls h ON s.hall_id = h.id " +
      "WHERE b.ticket_code = ? AND (b.user_id = ? OR ? = 'admin')"
    ).get(req.params.ticketCode, req.user.id, req.user.role);

    if (!ticket) {
      return res.status(404).render('error', {
        title: 'Ticket not found',
        message: 'Open your tickets from My bookings.',
        status: 404
      });
    }

    const siblingTickets = ticket.order_id ? db.prepare(
      'SELECT ticket_code, seat_row, seat_col FROM bookings ' +
      'WHERE order_id = ? AND user_id = ? AND showtime_id = ? ORDER BY seat_row, seat_col'
    ).all(ticket.order_id, ticket.user_id, ticket.showtime_id) : [];

    const qrImage = ticket.status === 'confirmed'
      ? await QRCode.toDataURL(ticket.ticket_code, { width: 250, margin: 2 })
      : null;
    return res.set('Cache-Control', 'private, no-store').render('ticket', {
      title: 'Ticket ' + ticket.ticket_code + ' | ' + ticket.movie_title,
      ticket,
      siblingTickets,
      qrImage
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
