const searchInput = document.getElementById('tmdbSearchInput');
const searchButton = document.getElementById('tmdbSearchBtn');
const searchStatus = document.getElementById('tmdbSearchStatus');
const results = document.getElementById('tmdbSearchResults');
const posterInput = document.getElementById('inputPosterUrl');
const posterFile = document.getElementById('poster_file');
const preview = document.getElementById('posterPreviewImg');
const noPoster = document.getElementById('noPosterNotice');
let previewObjectUrl;
let requestNumber = 0;

function previewPoster() {
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = posterFile.files[0] ? URL.createObjectURL(posterFile.files[0]) : null;
  const value = previewObjectUrl || posterInput.value.trim();
  preview.style.display = value ? 'block' : 'none';
  noPoster.style.display = value ? 'none' : 'block';
  if (value) preview.src = value;
  else preview.removeAttribute('src');
}

posterInput.addEventListener('input', previewPoster);
posterFile.addEventListener('change', previewPoster);
preview.addEventListener('error', () => {
  preview.style.display = 'none';
  noPoster.style.display = 'block';
});

async function requestJson(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || 'The request failed.');
  return data;
}

async function importMovie(id) {
  const request = ++requestNumber;
  searchStatus.textContent = 'Importing movie details…';
  try {
    const { movie } = await requestJson('/admin/movies/import-tmdb/' + encodeURIComponent(id));
    if (request !== requestNumber) return;
    const fields = {
      TmdbId: 'tmdb_id', CastJson: 'cast_json', Title: 'title', Genre: 'genre', Duration: 'duration',
      Description: 'description', PosterUrl: 'poster_url', BackdropUrl: 'backdrop_url',
      TrailerUrl: 'trailer_url', Rating: 'rating', ReleaseDate: 'release_date'
    };
    Object.entries(fields).forEach(([input, key]) => {
      document.getElementById('input' + input).value = movie[key] ?? '';
    });
    posterFile.value = '';
    previewPoster();
    searchStatus.textContent = 'Imported ' + movie.title + '. Review the details and save the movie.';
    document.getElementById('inputTitle').focus();
  } catch (error) {
    if (request === requestNumber) searchStatus.textContent = error.message;
  }
}

function resultButton(movie) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'tmdb-result-card';
  const image = document.createElement('img');
  image.className = 'tmdb-result-poster';
  image.src = movie.poster_url || '/images/poster-placeholder.svg';
  image.alt = '';
  image.loading = 'lazy';
  image.addEventListener('error', () => { image.src = '/images/poster-placeholder.svg'; }, { once: true });
  const title = document.createElement('span');
  title.className = 'tmdb-result-info';
  title.textContent = movie.title + (movie.release_date ? ' (' + movie.release_date.slice(0, 4) + ')' : '');
  button.append(image, title);
  button.addEventListener('click', () => importMovie(movie.id));
  return button;
}

async function searchMovies() {
  const query = searchInput.value.trim();
  if (!query) return;
  const request = ++requestNumber;
  searchStatus.textContent = 'Searching TMDB…';
  results.replaceChildren();
  try {
    const data = await requestJson('/admin/movies/search-tmdb?q=' + encodeURIComponent(query));
    if (request !== requestNumber) return;
    searchStatus.textContent = data.results.length ? 'Select a movie to import its details.' : 'No movies found.';
    results.replaceChildren(...data.results.map(resultButton));
  } catch (error) {
    if (request === requestNumber) searchStatus.textContent = error.message;
  }
}

searchButton?.addEventListener('click', searchMovies);
searchInput?.addEventListener('keydown', event => {
  if (event.key === 'Enter') searchMovies();
});
