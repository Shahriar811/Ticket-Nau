document.documentElement.classList.add('js-ready');

document.addEventListener('DOMContentLoaded', () => {
  window.lucide?.createIcons();

  // Sticky navbar glass elevation on scroll
  const navbar = document.querySelector('.navbar');
  if (navbar) {
    const syncNavbar = () => navbar.classList.toggle('is-scrolled', window.scrollY > 12);
    syncNavbar();
    window.addEventListener('scroll', syncNavbar, { passive: true });
  }

  // Smooth scroll-reveal choreography
  const revealItems = Array.from(document.querySelectorAll('.reveal'));
  if (revealItems.length) {
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduceMotion || !('IntersectionObserver' in window)) {
      revealItems.forEach(el => el.classList.add('is-visible'));
    } else {
      const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      }, { rootMargin: '0px 0px -30px 0px', threshold: 0.08 });
      revealItems.forEach(el => observer.observe(el));
      // Safety net so nothing stays hidden on very short/tall viewports
      setTimeout(() => revealItems.forEach(el => el.classList.add('is-visible')), 900);
    }
  }

  // Subtle navigation progress indicator on internal page loads
  const progressBar = document.querySelector('.page-progress');
  if (progressBar) {
    document.addEventListener('click', event => {
      const link = event.target.closest('a[href]');
      if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const href = link.getAttribute('href') || '';
      if (!href || href.startsWith('#') || link.target === '_blank' || link.hasAttribute('download')) return;
      if (link.origin === window.location.origin && link.pathname !== window.location.pathname) {
        progressBar.classList.add('is-active');
      }
    });
    window.addEventListener('pageshow', () => progressBar.classList.remove('is-active'));
  }

  // Trailer modal state (declared before carousel so autoplay pauses cleanly while open)
  const modal = document.getElementById('trailerModal');
  const frame = document.getElementById('trailerIframe');
  let trigger;

  // Netflix-style auto-rotating & draggable hero carousel (R->L auto, L<->R drag)
  const heroCarousel = document.querySelector('[data-hero-carousel]');
  if (heroCarousel) {
    const viewport = heroCarousel.querySelector('[data-hero-viewport]');
    const track = heroCarousel.querySelector('[data-hero-track]');
    const realSlides = Array.from(track.querySelectorAll('[data-hero-slide]'));
    const dots = Array.from(heroCarousel.querySelectorAll('[data-hero-dot]'));
    const prevBtn = heroCarousel.querySelector('[data-hero-prev]');
    const nextBtn = heroCarousel.querySelector('[data-hero-next]');
    const count = realSlides.length;
    const autoplayMs = Number(heroCarousel.dataset.autoplayMs) || 5500;
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    heroCarousel.style.setProperty('--hero-autoplay-ms', autoplayMs + 'ms');

    if (count > 1) {
      // Clone sentinels so R->L and L->R wrap seamlessly in an infinite loop
      const cloneForSentinel = (slide) => {
        const clone = slide.cloneNode(true);
        clone.removeAttribute('data-hero-slide');
        clone.setAttribute('data-hero-clone', 'true');
        clone.setAttribute('aria-hidden', 'true');
        clone.classList.remove('is-active');
        clone.querySelectorAll('a, button').forEach(el => {
          el.setAttribute('tabindex', '-1');
        });
        return clone;
      };
      const firstClone = cloneForSentinel(realSlides[0]);
      const lastClone = cloneForSentinel(realSlides[count - 1]);
      track.insertBefore(lastClone, realSlides[0]);
      track.appendChild(firstClone);

      const allSlides = Array.from(track.children);
      let trackIndex = 1; // Starts on real slide 0 (after lastClone)
      let currentReal = 0;
      let timerId = null;
      let isHovered = false;
      let isDragging = false;
      let isTransitioning = false;
      let startX = 0;
      let startY = 0;
      let dragDeltaX = 0;
      let dragLocked = null;
      let pointerId = null;
      let suppressClick = false;

      const setTranslate = (pct, px = 0, animate = true) => {
        track.classList.toggle('is-animating', animate && !reduceMotion);
        track.style.transform = px
          ? `translate3d(calc(${pct}% + ${px}px), 0, 0)`
          : `translate3d(${pct}%, 0, 0)`;
      };

      const syncUI = (restartProgress = false) => {
        allSlides.forEach((slide, idx) => {
          const isReal = !slide.hasAttribute('data-hero-clone');
          const active = idx === trackIndex || (isReal && Number(slide.dataset.heroSlide) === currentReal && (trackIndex === 0 || trackIndex === count + 1));
          slide.classList.toggle('is-active', active);
          if (isReal) {
            const visible = Number(slide.dataset.heroSlide) === currentReal;
            slide.setAttribute('aria-hidden', String(!visible));
            slide.querySelectorAll('a, button').forEach(el => {
              if (visible) el.removeAttribute('tabindex');
              else el.setAttribute('tabindex', '-1');
            });
          }
        });
        dots.forEach((dot, idx) => {
          const active = idx === currentReal;
          dot.classList.toggle('is-active', active);
          dot.setAttribute('aria-selected', String(active));
          if (active && restartProgress) {
            const fill = dot.querySelector('.hero-dot-fill');
            if (fill) {
              fill.style.animation = 'none';
              void fill.offsetWidth;
              fill.style.animation = '';
            }
          }
        });
      };

      const stopTimer = () => {
        if (timerId) {
          clearTimeout(timerId);
          timerId = null;
        }
      };

      const isPausedNow = () => isHovered || isDragging || document.hidden || Boolean(modal?.open) || reduceMotion;

      const scheduleNext = () => {
        stopTimer();
        heroCarousel.classList.toggle('is-paused', isPausedNow());
        if (isPausedNow()) return;
        timerId = setTimeout(() => goTo(trackIndex + 1), autoplayMs);
      };

      const finishSnap = () => {
        isTransitioning = false;
        if (trackIndex === count + 1) {
          trackIndex = 1;
          setTranslate(-trackIndex * 100, 0, false);
        } else if (trackIndex === 0) {
          trackIndex = count;
          setTranslate(-trackIndex * 100, 0, false);
        }
      };

      const goTo = (nextTrackIndex) => {
        if (isTransitioning && !reduceMotion) return;
        trackIndex = Math.max(0, Math.min(count + 1, nextTrackIndex));
        currentReal = (trackIndex - 1 + count) % count;
        isTransitioning = !reduceMotion;
        setTranslate(-trackIndex * 100, 0, true);
        syncUI(true);
        if (reduceMotion) finishSnap();
        scheduleNext();
      };

      track.addEventListener('transitionend', event => {
        if (event.target !== track || event.propertyName !== 'transform') return;
        finishSnap();
      });

      // Fallback in case transitionend doesn't fire (e.g. background tab)
      const safeGoTo = (idx) => {
        goTo(idx);
        if (!reduceMotion) {
          setTimeout(() => {
            if (isTransitioning) finishSnap();
          }, 760);
        }
      };

      prevBtn?.addEventListener('click', () => safeGoTo(trackIndex - 1));
      nextBtn?.addEventListener('click', () => safeGoTo(trackIndex + 1));
      dots.forEach((dot, idx) => dot.addEventListener('click', () => safeGoTo(idx + 1)));

      heroCarousel.addEventListener('mouseenter', () => { isHovered = true; scheduleNext(); });
      heroCarousel.addEventListener('mouseleave', () => { isHovered = false; scheduleNext(); });
      heroCarousel.addEventListener('keydown', event => {
        if (event.key === 'ArrowRight') { event.preventDefault(); safeGoTo(trackIndex + 1); }
        if (event.key === 'ArrowLeft') { event.preventDefault(); safeGoTo(trackIndex - 1); }
      });

      // Drag / swipe in BOTH directions (right->left = next, left->right = prev)
      viewport.addEventListener('pointerdown', event => {
        if (event.button !== 0 || event.target.closest('a, button, [role="tab"]')) return;
        if (isTransitioning) finishSnap();
        pointerId = event.pointerId;
        startX = event.clientX;
        startY = event.clientY;
        dragDeltaX = 0;
        dragLocked = null;
        isDragging = true;
        suppressClick = false;
        stopTimer();
        heroCarousel.classList.add('is-paused');
      });

      viewport.addEventListener('pointermove', event => {
        if (!isDragging || event.pointerId !== pointerId) return;
        const dx = event.clientX - startX;
        const dy = event.clientY - startY;
        if (!dragLocked) {
          if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
          dragLocked = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
          if (dragLocked === 'x') {
            viewport.classList.add('is-dragging');
            viewport.setPointerCapture?.(pointerId);
          } else {
            isDragging = false;
            scheduleNext();
            return;
          }
        }
        dragDeltaX = dx;
        suppressClick = Math.abs(dx) > 8;
        setTranslate(-trackIndex * 100, dragDeltaX, false);
      });

      const endDrag = (event) => {
        if (!isDragging || (event && pointerId !== null && event.pointerId !== pointerId)) return;
        isDragging = false;
        viewport.classList.remove('is-dragging');
        const width = viewport.clientWidth || 1;
        const threshold = Math.min(110, width * 0.14);
        if (dragLocked === 'x' && Math.abs(dragDeltaX) > threshold) {
          // Swipe right-to-left (negative dx) -> next; left-to-right (positive dx) -> prev
          safeGoTo(dragDeltaX < 0 ? trackIndex + 1 : trackIndex - 1);
        } else {
          setTranslate(-trackIndex * 100, 0, true);
          scheduleNext();
        }
        dragDeltaX = 0;
        dragLocked = null;
        pointerId = null;
      };

      viewport.addEventListener('pointerup', endDrag);
      viewport.addEventListener('pointercancel', endDrag);
      viewport.addEventListener('click', event => {
        if (suppressClick) {
          event.preventDefault();
          event.stopPropagation();
          suppressClick = false;
        }
      }, true);

      // Re-bind trailer clicks on cloned sentinel buttons? Not needed since clones are hidden/non-interactive.
      document.addEventListener('visibilitychange', scheduleNext);
      modal?.addEventListener('close', scheduleNext);
      heroCarousel.querySelectorAll('[data-trailer-url]').forEach(btn => {
        btn.addEventListener('click', () => {
          stopTimer();
          heroCarousel.classList.add('is-paused');
        });
      });

      // Initialize at slide 0 without transition jump
      setTranslate(-trackIndex * 100, 0, false);
      syncUI(true);
      scheduleNext();
    }
  }

  // Trailer modal with focus restoration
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

  // Live showtime switcher inside the seat selection studio
  document.querySelectorAll('[data-showtime-switch]').forEach(select => {
    select.addEventListener('change', () => {
      if (select.value) {
        progressBar?.classList.add('is-active');
        window.location.assign('/bookings/select-seat/' + encodeURIComponent(select.value));
      }
    });
  });

  // Password visibility toggles on auth forms
  document.querySelectorAll('[data-toggle-password]').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      btn.setAttribute('aria-pressed', String(show));
      const icon = btn.querySelector('i, svg');
      if (icon) {
        icon.outerHTML = `<i data-lucide="${show ? 'eye-off' : 'eye'}" aria-hidden="true"></i>`;
        window.lucide?.createIcons();
      }
    });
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
