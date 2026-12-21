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
  if (!value || /^\/(?:uploads\/poster-[\w-]+|images\/movies\/[\w-]+)\.(?:jpe?g|png|webp|gif)$/i.test(value)) return true;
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
  'xOMo8BRK7PfcJv9JCnx7s5200bm.jpg': '693134-poster.jpg',
  'cWXtJhrlruF8CeYuaBGE8vdj3Q9.jpg': '1003596-poster.jpg',
  '6KDDoTq8Vq3HuQHULzuvPiCJbMI.jpg': '1003596-backdrop.jpg',
  'd43fvHQsIMa4kpyhKXw0haEJIvI.jpg': '1170608-poster.jpg',
  'Ab0xvjvnZIbqKUItfX08jf1qH17.jpg': '1170608-backdrop.jpg',
  '5ffVOGY3x3Sn3jovzvycJeizpks.jpg': '1300968-poster.jpg',
  'aqFZcr2dxSZ2UwWSo1WC6C0rwDf.jpg': '1300968-backdrop.jpg',
  '9l1NuFjel2j89hiuiJbsxfblqjy.jpg': '1400940-poster.jpg',
  'xSDoxv4pHvs4xZjvTb0Iqg1A6ro.jpg': '1400940-backdrop.jpg',
  '5rhTDKUhPYvpdQIijFIs5VoWsON.jpg': '1368337-poster.jpg',
  'c7btGYblBnfAaw713WvFM0Kimc7.jpg': '1368337-backdrop.jpg'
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
