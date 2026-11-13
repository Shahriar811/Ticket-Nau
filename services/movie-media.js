function normalizeTrailer(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol)) return '';
    const parts = url.pathname.split('/').filter(Boolean);
    let id;
    if (url.hostname === 'youtu.be') {
      id = parts[0];
    } else if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(url.hostname)) {
      id = parts[0] === 'watch' ? url.searchParams.get('v') : parts[1];
    }
    return /^[a-zA-Z0-9_-]{11}$/.test(id || '') ? 'https://www.youtube-nocookie.com/embed/' + id : '';
  } catch {
    return '';
  }
}

function isImageUrl(value) {
  if (!value || /^\/uploads\/poster-[\w-]+\.(?:jpe?g|png|webp|gif)$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password;
  } catch {
    return false;
  }
}

const sampleImages = {
  'qJ2tW6WMUDux911r6m7haRef0WH.jpg': '155-poster.jpg',
  'ljsZTbVsrQSqZgWeep2B1QiDKuh.jpg': '27205-poster.jpg',
  'gEU2QniE6E77NI6lCU6MxlNBvIx.jpg': '157336-poster.jpg',
  '1pdfLvkbY9ohJlCjQH2CZjjYVvJ.jpg': '693134-poster.jpg',
  'hkBaDkMWbLaf8B1rsqRqqYiqDrb.jpg': '155-backdrop.jpg',
  '8ZTVqvKDQ8emSGUEMjsS4yHAwrp.jpg': '27205-backdrop.jpg',
  'xJHokMbljvjADYdit5fK5VQsXEG.jpg': '157336-backdrop.jpg',
  'xOMo8BRK7PfcJv9JCnx7s5200bm.jpg': '693134-poster.jpg'
};

function localSample(value) {
  if (!value?.startsWith('https://image.tmdb.org/t/p/')) return value;
  const filename = sampleImages[value.split('/').pop()];
  return filename ? '/images/movies/' + filename : value;
}

function posterImage(value) {
  return isImageUrl(value) && value ? localSample(value) : '/images/poster-placeholder.svg';
}

function backdropImage(value) {
  return isImageUrl(value) && value ? localSample(value) : '';
}

module.exports = { normalizeTrailer, isImageUrl, posterImage, backdropImage };
