const cinemaTimeZone = process.env.CINEMA_TIME_ZONE || 'Asia/Dhaka';
const clock = new Intl.DateTimeFormat('en-CA', {
  timeZone: cinemaTimeZone,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function cinemaNow() {
  const { year, month, day, hour, minute } = Object.fromEntries(
    clock.formatToParts().map(part => [part.type, part.value])
  );
  return { date: `${year}-${month}-${day}`, time: `${hour}:${minute}` };
}

function isValidDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

function isUpcoming(date, time) {
  const now = cinemaNow();
  return date > now.date || (date === now.date && time > now.time);
}

function seatRowLabel(index) {
  let label = '';
  for (let row = index + 1; row > 0; row = Math.floor((row - 1) / 26)) {
    label = String.fromCharCode(65 + (row - 1) % 26) + label;
  }
  return label;
}

const upcomingShowSql = "s.status = 'active' AND (s.show_date, s.show_time) > (?, ?)";

module.exports = { cinemaNow, cinemaTimeZone, isValidDate, isUpcoming, seatRowLabel, upcomingShowSql };
