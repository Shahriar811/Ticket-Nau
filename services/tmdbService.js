const axios = require('axios');

const TMDB_BASE_URL = process.env.TMDB_BASE_URL || 'https://api.themoviedb.org/3';
const TMDB_IMAGE_BASE_URL = process.env.TMDB_IMAGE_BASE_URL || 'https://image.tmdb.org/t/p';

function getAuthHeadersOrParams() {
  const token = process.env.TMDB_ACCESS_TOKEN;
  const apiKey = process.env.TMDB_API_KEY;

  if (token && token.trim() && token !== 'your_tmdb_bearer_token_here') {
    return {
      headers: {
        accept: 'application/json',
        Authorization: `Bearer ${token.trim()}`
      },
      params: {}
    };
  } else if (apiKey && apiKey.trim() && apiKey !== 'your_tmdb_api_key_here') {
    return {
      headers: { accept: 'application/json' },
      params: { api_key: apiKey.trim() }
    };
  }

  return null;
}

const tmdbService = {
  isConfigured() {
    return getAuthHeadersOrParams() !== null;
  },

  buildImageUrl(path, size = 'w500') {
    if (!path) return null;
    if (path.startsWith('http')) return path;
    return `${TMDB_IMAGE_BASE_URL}/${size}${path}`;
  },

  extractTrailerUrl(videos) {
    if (!videos || !videos.results || !videos.results.length) return null;
    // Look for official trailer first
    const officialTrailer = videos.results.find(
      v => v.site === 'YouTube' && v.type === 'Trailer' && v.official
    );
    if (officialTrailer) {
      return `https://www.youtube.com/embed/${officialTrailer.key}`;
    }
    // Fallback to any YouTube trailer or teaser
    const anyTrailer = videos.results.find(
      v => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser')
    );
    if (anyTrailer) {
      return `https://www.youtube.com/embed/${anyTrailer.key}`;
    }
    // Any YouTube video
    const anyVideo = videos.results.find(v => v.site === 'YouTube');
    return anyVideo ? `https://www.youtube.com/embed/${anyVideo.key}` : null;
  },

  async searchMovies(query, page = 1) {
    const auth = getAuthHeadersOrParams();
    if (!auth) {
      return {
        configured: false,
        error: 'TMDB API key or Access Token is not set in .env. You can get one free at https://www.themoviedb.org/settings/api',
        results: []
      };
    }

    try {
      const response = await axios.get(`${TMDB_BASE_URL}/search/movie`, {
        headers: auth.headers,
        params: {
          ...auth.params,
          query: query,
          page: page,
          include_adult: false,
          language: 'en-US'
        },
        timeout: 10000
      });

      const movies = (response.data.results || []).map(m => ({
        id: m.id,
        title: m.title,
        overview: m.overview,
        release_date: m.release_date,
        poster_path: m.poster_path,
        backdrop_path: m.backdrop_path,
        poster_url: this.buildImageUrl(m.poster_path, 'w500'),
        backdrop_url: this.buildImageUrl(m.backdrop_path, 'w1280'),
        rating: m.vote_average ? Math.round(m.vote_average * 10) / 10 : null,
        vote_count: m.vote_count
      }));

      return {
        configured: true,
        page: response.data.page,
        total_results: response.data.total_results,
        total_pages: response.data.total_pages,
        results: movies
      };
    } catch (err) {
      console.error('[TMDB searchMovies Error]', err.response?.data || err.message);
      return {
        configured: true,
        error: err.response?.data?.status_message || err.message,
        results: []
      };
    }
  },

  async getMovieDetails(movieId) {
    const auth = getAuthHeadersOrParams();
    if (!auth) {
      return {
        configured: false,
        error: 'TMDB API key or Access Token not configured'
      };
    }

    try {
      const response = await axios.get(`${TMDB_BASE_URL}/movie/${movieId}`, {
        headers: auth.headers,
        params: {
          ...auth.params,
          append_to_response: 'videos,credits,images',
          language: 'en-US'
        },
        timeout: 10000
      });

      const data = response.data;
      const trailerUrl = this.extractTrailerUrl(data.videos);

      const cast = (data.credits?.cast || []).slice(0, 10).map(c => ({
        name: c.name,
        character: c.character,
        profile_path: c.profile_path,
        profile_url: this.buildImageUrl(c.profile_path, 'w185')
      }));

      const genres = (data.genres || []).map(g => g.name).join(', ');

      return {
        configured: true,
        movie: {
          tmdb_id: data.id,
          title: data.title,
          genre: genres,
          duration: data.runtime || 120,
          description: data.overview || '',
          poster_url: this.buildImageUrl(data.poster_path, 'w500'),
          backdrop_url: this.buildImageUrl(data.backdrop_path, 'w1280'),
          trailer_url: trailerUrl || '',
          rating: data.vote_average ? Math.round(data.vote_average * 10) / 10 : 8.0,
          release_date: data.release_date || '',
          tagline: data.tagline || '',
          cast: cast,
          cast_json: JSON.stringify(cast)
        }
      };
    } catch (err) {
      console.error('[TMDB getMovieDetails Error]', err.response?.data || err.message);
      return {
        configured: true,
        error: err.response?.data?.status_message || err.message
      };
    }
  },

  async getNowPlaying(page = 1) {
    const auth = getAuthHeadersOrParams();
    if (!auth) return { configured: false, results: [] };

    try {
      const response = await axios.get(`${TMDB_BASE_URL}/movie/now_playing`, {
        headers: auth.headers,
        params: { ...auth.params, page, language: 'en-US' },
        timeout: 10000
      });
      return {
        configured: true,
        results: (response.data.results || []).map(m => ({
          id: m.id,
          title: m.title,
          poster_url: this.buildImageUrl(m.poster_path, 'w500'),
          backdrop_url: this.buildImageUrl(m.backdrop_path, 'w1280'),
          rating: m.vote_average,
          release_date: m.release_date
        }))
      };
    } catch (err) {
      return { configured: true, error: err.message, results: [] };
    }
  }
};

module.exports = tmdbService;
