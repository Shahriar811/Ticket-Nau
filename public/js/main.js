document.addEventListener('DOMContentLoaded', () => {
  window.lucide?.createIcons();

  const modal = document.getElementById('trailerModal');
  const frame = document.getElementById('trailerIframe');
  let trigger;

  document.querySelectorAll('[data-trailer-url]').forEach(button => {
    button.addEventListener('click', () => {
      trigger = button;
      frame.src = button.dataset.trailerUrl + '?autoplay=1';
      modal.showModal();
    });
  });
  document.getElementById('modalClose')?.addEventListener('click', () => modal.close());
  modal?.addEventListener('click', event => {
    if (event.target === modal) modal.close();
  });
  modal?.addEventListener('close', () => {
    frame.removeAttribute('src');
    trigger?.focus();
  });

  document.querySelectorAll('[data-confirm]').forEach(form => {
    form.addEventListener('submit', event => {
      if (!window.confirm(form.dataset.confirm)) event.preventDefault();
    });
  });

  document.querySelectorAll('img[data-poster]').forEach(image => {
    const useFallback = () => {
      if (!image.src.endsWith('/images/poster-placeholder.svg')) image.src = '/images/poster-placeholder.svg';
    };
    image.addEventListener('error', useFallback);
    if (image.complete && !image.naturalWidth) useFallback();
  });
});
