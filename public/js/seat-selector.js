const bookButton = document.getElementById('confirmBookBtn');
const buttons = Array.from(document.querySelectorAll('.seat-btn[data-seat]'));
const seatList = document.getElementById('selectedSeatsList');
const total = document.getElementById('totalPrice');
const priceLabel = document.getElementById('seatPrice');
const countLabel = document.getElementById('selectedCountLabel');
const sidebarCount = document.getElementById('sidebarSeatCount');
const errorLabel = document.getElementById('bookingError');
let lastTotalText = total?.textContent || '';
const buttonLabel = bookButton.querySelector('span');
const showtimeId = Number(bookButton.dataset.showtimeId);
const expectedStart = bookButton.dataset.start;
const maxSeats = Number(bookButton.dataset.maxSeats);
const currency = new Intl.NumberFormat('en-BD', { maximumFractionDigits: 2 });
const selectionKey = 'ticket-nau-seats-' + showtimeId;
const selected = new Set();
let price = Number(bookButton.dataset.price);
let pending = false;
let closed = false;
let orderId;
let needsRetry = false;
let refreshing = false;

function showError(message = '') {
  errorLabel.textContent = message;
  errorLabel.hidden = !message;
}

function renderSelection() {
  const chips = [...selected].map(seat => {
    const chip = document.createElement('span');
    chip.className = 'selected-seat-chip';
    chip.textContent = seat;
    return chip;
  });
  if (!chips.length) {
    const empty = document.createElement('span');
    empty.className = 'text-muted';
    empty.textContent = 'Choose seats on the map';
    chips.push(empty);
  }
  seatList.replaceChildren(...chips);
  priceLabel.textContent = '৳' + currency.format(price);
  const nextTotalText = '৳' + currency.format(price * selected.size);
  total.textContent = nextTotalText;
  if (nextTotalText !== lastTotalText) {
    lastTotalText = nextTotalText;
    total.classList.remove('is-ticking');
    void total.offsetWidth;
    total.classList.add('is-ticking');
  }
  if (countLabel) {
    countLabel.textContent = selected.size === 1 ? '1 seat selected' : selected.size + ' seats selected';
    countLabel.classList.toggle('has-seats', selected.size > 0);
  }
  if (sidebarCount) sidebarCount.textContent = String(selected.size);
  bookButton.disabled = pending || closed || !selected.size;
  buttons.forEach(button => {
    const isSelected = selected.has(button.dataset.seat);
    button.classList.toggle('selected', isSelected);
    button.setAttribute('aria-pressed', String(isSelected));
    button.disabled = pending || closed || button.classList.contains('occupied');
  });
}

function saveSelection() {
  try {
    sessionStorage.setItem(selectionKey, JSON.stringify([...selected]));
  } catch {}
}

function updateSeats(booked) {
  const reservations = new Map(booked.map(seat => [seat.seat, seat]));
  let selectionChanged = false;
  buttons.forEach(button => {
    const seat = button.dataset.seat;
    const reservation = reservations.get(seat);
    const suffix = reservation?.isMine ? ', your ticket' : reservation ? ', booked' : ', available';
    button.classList.toggle('occupied', Boolean(reservation));
    button.classList.toggle('mine', Boolean(reservation?.isMine));
    button.setAttribute('aria-label', 'Seat ' + seat + suffix);
    button.title = 'Seat ' + seat + suffix;
    if (reservation && selected.delete(seat)) selectionChanged = true;
  });
  if (selectionChanged) {
    orderId = undefined;
    showError('Some selected seats were just booked. Choose another seat to continue.');
  }
  renderSelection();
}

async function refreshAvailability() {
  if (pending || needsRetry || refreshing || closed || document.hidden) return;
  refreshing = true;
  try {
    const response = await fetch('/bookings/availability/' + showtimeId, { cache: 'no-store' });
    if (pending) return;
    if (response.status === 404) {
      closed = true;
      showError('This screening is no longer available. Return to the showtimes to choose another.');
      renderSelection();
      return;
    }
    if (!response.ok) return;
    const data = await response.json();
    if (pending) return;
    if (data.start !== expectedStart && !orderId) {
      closed = true;
      showError('This screening was rescheduled. Reload the page to see the new time.');
      renderSelection();
      return;
    }
    price = data.price;
    updateSeats(data.booked);
  } catch {
    // The next refresh or confirmation will check availability again.
  } finally {
    refreshing = false;
  }
}

try {
  const saved = JSON.parse(sessionStorage.getItem(selectionKey) || '[]');
  if (Array.isArray(saved)) {
    buttons.filter(button => !button.disabled && saved.includes(button.dataset.seat)).slice(0, maxSeats)
      .forEach(button => selected.add(button.dataset.seat));
  }
  sessionStorage.removeItem(selectionKey);
} catch {}

buttons.forEach(button => button.addEventListener('click', () => {
  const seat = button.dataset.seat;
  if (selected.has(seat)) {
    selected.delete(seat);
  } else if (selected.size < maxSeats) {
    selected.add(seat);
  } else {
    showError('Choose up to ' + maxSeats + ' seats per booking.');
    return;
  }
  button.classList.remove('is-pop');
  void button.offsetWidth;
  button.classList.add('is-pop');
  orderId = undefined;
  needsRetry = false;
  showError();
  renderSelection();
}));

bookButton.addEventListener('click', async () => {
  if (bookButton.dataset.login) {
    saveSelection();
    window.location.assign(bookButton.dataset.login);
    return;
  }

  pending = true;
  renderSelection();
  showError();
  buttonLabel.textContent = 'Confirming…';
  const seats = buttons.filter(button => selected.has(button.dataset.seat))
    .map(button => ({ row: button.dataset.row, col: Number(button.dataset.col) }));

  try {
    orderId ??= window.crypto.randomUUID();
    const response = await fetch('/bookings/book', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ showtimeId, seats, orderId, expectedPrice: price, expectedStart })
    });
    const data = await response.json();
    if (response.ok && data.success) {
      window.location.assign(data.redirectUrl);
      return;
    }
    if (response.status === 401) {
      saveSelection();
      window.location.assign('/auth/login?redirect=' + encodeURIComponent(window.location.pathname));
      return;
    }
    orderId = undefined;
    needsRetry = false;
    if (data.booked) updateSeats(data.booked);
    showError(data.error || 'Booking failed. Please try again.');
    pending = false;
    await refreshAvailability();
  } catch {
    needsRetry = true;
    showError('Connection interrupted. Try again to confirm the same order.');
  } finally {
    pending = false;
    buttonLabel.textContent = 'Buy Ticket';
    renderSelection();
  }
});

renderSelection();
window.addEventListener('focus', refreshAvailability);
document.addEventListener('visibilitychange', refreshAvailability);
setInterval(refreshAvailability, 8000);
