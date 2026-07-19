export function createCoverUi({ api, bookById, onCoverChanged }) {
  const dialog = document.querySelector('#cover-dialog');
  const dialogTitle = document.querySelector('#cover-dialog-title');
  const closeDialog = document.querySelector('#close-cover-dialog');
  const searchForm = document.querySelector('#cover-search-form');
  const searchInput = document.querySelector('#cover-search-input');
  const status = document.querySelector('#cover-dialog-status');
  const candidates = document.querySelector('#cover-candidates');
  const resolving = new Set();
  let activeBookId = null;
  let searchVersion = 0;

  function applyCover(card, book) {
    const image = card.querySelector('.book-cover-image');
    const cover = card.querySelector('.book-cover');
    const initials = card.querySelector('.book-initials');
    const showFallback = () => {
      image.hidden = true;
      image.removeAttribute('src');
      initials.hidden = false;
      cover.classList.remove('has-image');
    };
    if (!book.cover?.url) return showFallback();
    image.onload = () => {
      image.hidden = false;
      initials.hidden = true;
      cover.classList.add('has-image');
    };
    image.onerror = showFallback;
    image.src = book.cover.url;
    image.hidden = false;
  }

  async function resolve(bookId) {
    if (resolving.has(bookId)) return;
    resolving.add(bookId);
    try {
      const result = await api(`/api/books/${bookId}/cover/resolve`, { method: 'POST' });
      onCoverChanged(bookId, result.cover);
    } catch (error) {
      console.warn('Could not find a cover automatically', error);
    } finally {
      resolving.delete(bookId);
    }
  }

  const observer = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      resolve(entry.target.dataset.bookId);
    }
  }, { rootMargin: '240px' }) : null;

  function closeMenus(except = null) {
    for (const menu of document.querySelectorAll('.book-menu:not([hidden])')) {
      if (menu === except) continue;
      menu.hidden = true;
      menu.previousElementSibling?.setAttribute('aria-expanded', 'false');
    }
  }

  async function updateMode(book, mode) {
    const result = await api(`/api/books/${book.id}/cover`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode })
    });
    onCoverChanged(book.id, result.cover);
    if (mode === 'automatic' && result.cover.status === 'unresolved') resolve(book.id);
  }

  function decorateCard(card, book) {
    card.dataset.bookId = book.id;
    applyCover(card, book);
    const menuButton = card.querySelector('.book-menu-button');
    const menu = card.querySelector('.book-menu');
    menuButton.setAttribute('aria-label', `Cover options for ${book.title}`);
    menuButton.addEventListener('click', (event) => {
      event.stopPropagation();
      const opening = menu.hidden;
      closeMenus(opening ? menu : null);
      menu.hidden = !opening;
      menuButton.setAttribute('aria-expanded', String(opening));
      if (opening) menu.querySelector('button:not([hidden])')?.focus();
    });
    const remove = menu.querySelector('[data-cover-action="remove"]');
    const automatic = menu.querySelector('[data-cover-action="automatic"]');
    remove.hidden = book.cover?.status !== 'ready';
    automatic.hidden = book.cover?.mode === 'automatic';
    menu.querySelector('[data-cover-action="change"]').addEventListener('click', () => {
      closeMenus();
      openPicker(book);
    });
    remove.addEventListener('click', async () => {
      closeMenus();
      try {
        await updateMode(book, 'none');
      } catch (error) {
        console.error('Could not remove cover', error);
      }
    });
    automatic.addEventListener('click', async () => {
      closeMenus();
      try {
        await updateMode(book, 'automatic');
      } catch (error) {
        console.error('Could not restore automatic cover', error);
      }
    });
    if (book.cover?.status === 'unresolved') {
      if (observer) observer.observe(card);
      else resolve(book.id);
    }
  }

  function renderCandidates(book, results) {
    candidates.replaceChildren();
    if (!results.length) {
      status.textContent = 'No covers found. Try changing the search terms.';
      return;
    }
    status.textContent = `${results.length} ${results.length === 1 ? 'cover' : 'covers'} found`;
    for (const candidate of results) {
      const button = document.createElement('button');
      button.className = 'cover-candidate';
      button.type = 'button';
      const image = document.createElement('img');
      image.src = candidate.imageUrl;
      image.alt = `Cover for ${candidate.title}`;
      image.loading = 'lazy';
      image.decoding = 'async';
      const title = document.createElement('strong');
      title.textContent = candidate.title;
      const detail = document.createElement('span');
      detail.textContent = [...(candidate.authors || []).slice(0, 1), candidate.year].filter(Boolean).join(' · ') || 'EPUB artwork';
      button.append(image, title, detail);
      button.addEventListener('click', async () => {
        for (const item of candidates.querySelectorAll('button')) item.disabled = true;
        status.textContent = 'Saving cover…';
        try {
          const result = await api(`/api/books/${book.id}/cover`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'selected', candidateId: candidate.id })
          });
          dialog.close();
          onCoverChanged(book.id, result.cover);
        } catch (error) {
          status.textContent = error.message;
          for (const item of candidates.querySelectorAll('button')) item.disabled = false;
        }
      });
      candidates.append(button);
    }
  }

  async function loadCandidates(book, query = '') {
    const version = ++searchVersion;
    status.textContent = 'Searching for covers…';
    candidates.replaceChildren();
    try {
      const suffix = query ? `?q=${encodeURIComponent(query)}` : '';
      const result = await api(`/api/books/${book.id}/cover/candidates${suffix}`);
      if (version === searchVersion && activeBookId === book.id) renderCandidates(book, result.candidates);
    } catch (error) {
      if (version === searchVersion) status.textContent = error.message;
    }
  }

  function openPicker(book) {
    activeBookId = book.id;
    dialogTitle.textContent = `Cover for ${book.title}`;
    searchInput.value = [book.title, book.creators?.[0]].filter(Boolean).join(' ');
    dialog.showModal();
    loadCandidates(book);
  }

  searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const book = bookById(activeBookId);
    if (book) loadCandidates(book, searchInput.value.trim());
  });
  closeDialog.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    activeBookId = null;
    searchVersion += 1;
  });
  document.addEventListener('click', () => closeMenus());

  return {
    decorateCard,
    reset() {
      observer?.disconnect();
      closeMenus();
    }
  };
}
