import { classifyPageGesture } from './navigation.js?v=20260718-14';

const THEMES = new Set(['paper', 'sepia', 'dark']);
const FONTS = new Set(['publisher', 'serif', 'sans']);
const MIN_FONT_SIZE = 80;
const MAX_FONT_SIZE = 250;
const READING_THEMES = {
  paper: { color: '#25231f', background: '#fbf8f1', link: '#a8432c' },
  sepia: { color: '#332d23', background: '#efe3c8', link: '#8c3e29' },
  dark: { color: '#e7e0d4', background: '#22211f', link: '#df8c73' }
};
const FONT_FAMILIES = {
  serif: 'Georgia, "Times New Roman", serif',
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
};
const SCALABLE_TEXT = 'body, p, div, span, li, a, td, th, blockquote, figcaption, h1, h2, h3, h4, h5, h6';
const baseFontSizes = new WeakMap();
const pageClickDocuments = new WeakSet();

const elements = {
  libraryView: document.querySelector('#library-view'),
  readerView: document.querySelector('#reader-view'),
  grid: document.querySelector('#book-grid'),
  empty: document.querySelector('#empty-state'),
  summary: document.querySelector('#library-summary'),
  search: document.querySelector('#search-input'),
  refresh: document.querySelector('#refresh-button'),
  template: document.querySelector('#book-card-template'),
  back: document.querySelector('#back-button'),
  previous: document.querySelector('#previous-page'),
  next: document.querySelector('#next-page'),
  footerPrevious: document.querySelector('#footer-previous-page'),
  footerNext: document.querySelector('#footer-next-page'),
  viewer: document.querySelector('#viewer'),
  gestureLayer: document.querySelector('#reader-gesture-layer'),
  loading: document.querySelector('#reader-loading'),
  loadingSpinner: document.querySelector('#reader-spinner'),
  loadingMessage: document.querySelector('#reader-loading-message'),
  title: document.querySelector('#reader-title'),
  author: document.querySelector('#reader-author'),
  location: document.querySelector('#location-label'),
  readerProgress: document.querySelector('#reader-progress'),
  settings: document.querySelector('#settings-button'),
  settingsPanel: document.querySelector('#settings-panel'),
  closeSettings: document.querySelector('#close-settings'),
  decreaseFontSize: document.querySelector('#decrease-font-size'),
  increaseFontSize: document.querySelector('#increase-font-size'),
  fontSizeValue: document.querySelector('#font-size-value'),
  themeOptions: [...document.querySelectorAll('[data-theme]')],
  fontOptions: [...document.querySelectorAll('[data-font]')],
  contents: document.querySelector('#contents-button'),
  contentsPanel: document.querySelector('#contents-panel'),
  contentsList: document.querySelector('#contents-list'),
  closeContents: document.querySelector('#close-contents'),
  scrim: document.querySelector('#panel-scrim')
};

const state = {
  books: [],
  filter: 'all',
  query: '',
  book: null,
  rendition: null,
  locationsReady: false,
  activeBook: null,
  saveTimer: null,
  resizeTimer: null,
  readerSize: null,
  pendingProgress: null,
  pageTurnLocked: false,
  openVersion: 0,
  theme: THEMES.has(localStorage.getItem('reader-theme')) ? localStorage.getItem('reader-theme') : 'paper',
  font: FONTS.has(localStorage.getItem('reader-font')) ? localStorage.getItem('reader-font') : 'publisher',
  fontSize: Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Number.parseInt(localStorage.getItem('reader-font-size'), 10) || 100))
};

let gestureStart = null;
let ignoreGestureClickUntil = 0;

async function api(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || `Request failed (${response.status})`);
  return response.json();
}

function initials(title) {
  const words = title.split(/\s+/).filter(Boolean);
  return (words.length === 1 ? words[0].slice(0, 2) : `${words[0][0]}${words.at(-1)[0]}`).toUpperCase();
}

function hueFor(id) {
  return Number.parseInt(id.slice(0, 4), 16) % 360;
}

function renderLibrary() {
  const visible = state.books.filter((book) => {
    const matchesFilter = state.filter === 'all' || book.status === state.filter;
    const haystack = `${book.title} ${book.relativePath}`.toLowerCase();
    return matchesFilter && haystack.includes(state.query);
  });
  elements.grid.replaceChildren();
  for (const book of visible) {
    const card = elements.template.content.firstElementChild.cloneNode(true);
    const button = card.querySelector('.book-open');
    const cover = card.querySelector('.book-cover');
    cover.style.setProperty('--cover-hue', hueFor(book.id));
    card.querySelector('.book-initials').textContent = initials(book.title);
    card.querySelector('.book-title').textContent = book.title;
    card.querySelector('.book-path').textContent = book.relativePath;
    const status = card.querySelector('.book-status');
    status.textContent = book.status === 'read' ? 'Read' : book.status === 'reading' ? 'Reading' : '';
    card.querySelector('.book-progress-track').style.setProperty('--progress', `${book.percentage}%`);
    card.querySelector('.book-percent').textContent = `${Math.round(book.percentage)}%`;
    button.setAttribute('aria-label', `Open ${book.title}, ${Math.round(book.percentage)} percent complete`);
    button.addEventListener('click', () => { location.hash = `/book/${book.id}`; });
    elements.grid.append(card);
  }
  elements.summary.textContent = `${visible.length} ${visible.length === 1 ? 'book' : 'books'} · ${state.books.filter((b) => b.status === 'reading').length} in progress`;
  elements.empty.hidden = visible.length !== 0;
}

async function loadLibrary(refresh = false) {
  elements.refresh.disabled = true;
  elements.summary.textContent = 'Scanning library…';
  try {
    const result = await api(`/api/books${refresh ? '?refresh=1' : ''}`);
    state.books = result.books;
    renderLibrary();
  } catch (error) {
    elements.summary.textContent = error.message;
    elements.empty.hidden = false;
  } finally {
    elements.refresh.disabled = false;
  }
}

function updateSettingsUi() {
  for (const button of elements.themeOptions) {
    const selected = button.dataset.theme === state.theme;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  for (const button of elements.fontOptions) {
    const selected = button.dataset.font === state.font;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  elements.fontSizeValue.textContent = `${state.fontSize}%`;
  elements.decreaseFontSize.disabled = state.fontSize <= MIN_FONT_SIZE;
  elements.increaseFontSize.disabled = state.fontSize >= MAX_FONT_SIZE;
}

function scaleDocumentFonts(document) {
  if (!document?.body) return;
  const elements = [...document.querySelectorAll(SCALABLE_TEXT)];
  for (const element of elements) {
    if (baseFontSizes.has(element)) continue;
    const size = Number.parseFloat(document.defaultView.getComputedStyle(element).fontSize);
    if (Number.isFinite(size) && size > 0) baseFontSizes.set(element, size);
  }
  const scale = state.fontSize / 100;
  for (const element of elements) {
    const baseSize = baseFontSizes.get(element);
    if (baseSize) element.style.setProperty('font-size', `${baseSize * scale}px`, 'important');
  }
}

function scaleRenderedFonts() {
  for (const frame of elements.viewer.querySelectorAll('iframe')) scaleDocumentFonts(frame.contentDocument);
}

function applyDocumentTheme(document) {
  if (!document?.body) return;
  const theme = READING_THEMES[state.theme];
  let style = document.querySelector('#shelf-reader-theme');
  if (!style) {
    style = document.createElement('style');
    style.id = 'shelf-reader-theme';
    document.head.append(style);
  }
  style.textContent = `
    html, body { color: ${theme.color} !important; background: ${theme.background} !important; }
    a:link { color: ${theme.link} !important; }
  `;
}

function applyRenderedTheme() {
  for (const frame of elements.viewer.querySelectorAll('iframe')) applyDocumentTheme(frame.contentDocument);
}

function applyReadingPreferences(redisplay = false) {
  document.body.classList.toggle('reader-dark', state.theme === 'dark');
  document.body.classList.toggle('reader-sepia', state.theme === 'sepia');
  updateSettingsUi();
  if (!state.rendition) return;
  applyRenderedTheme();
  state.rendition.themes.removeOverride('font-size');
  if (state.font === 'publisher') state.rendition.themes.removeOverride('font-family');
  else state.rendition.themes.override('font-family', FONT_FAMILIES[state.font], true);
  scaleRenderedFonts();
  if (redisplay) scheduleReaderResize(true);
}

function closeBook() {
  state.openVersion += 1;
  clearTimeout(state.saveTimer);
  clearTimeout(state.resizeTimer);
  state.resizeTimer = null;
  state.readerSize = null;
  if (state.pendingProgress) persistProgress(true);
  state.rendition?.destroy();
  state.book?.destroy();
  state.rendition = null;
  state.book = null;
  state.locationsReady = false;
  state.activeBook = null;
  state.pageTurnLocked = false;
  setPageControlsDisabled(false);
  gestureStart = null;
  elements.viewer.replaceChildren();
  closeContents();
  closeSettings();
}

async function persistProgress(keepalive = false) {
  if (!state.activeBook || !state.pendingProgress) return;
  const bookId = state.activeBook.id;
  const progress = state.pendingProgress;
  state.pendingProgress = null;
  try {
    await api(`/api/books/${bookId}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(progress),
      keepalive
    });
  } catch (error) {
    console.error('Could not save reading position', error);
  }
}

function scheduleProgress(cfi, percentage, completed = false) {
  clearTimeout(state.saveTimer);
  state.pendingProgress = { cfi, percentage, completed };
  state.saveTimer = setTimeout(() => persistProgress(), 350);
}

function updateLocation(location) {
  if (!state.book || !state.locationsReady || !location?.start?.cfi) return;
  let percentage = state.book.locations.percentageFromCfi(location.start.cfi) * 100;
  if (!Number.isFinite(percentage)) percentage = 0;
  const completed = Boolean(location.atEnd);
  if (completed) percentage = 100;
  elements.location.textContent = `${Math.round(percentage)}%`;
  elements.readerProgress.style.width = `${percentage}%`;
  scheduleProgress(location.start.cfi, percentage, completed);
}
function setPageControlsDisabled(disabled) {
  const controls = [elements.previous, elements.next, elements.footerPrevious, elements.footerNext];
  for (const control of controls) control.disabled = disabled;
}

function unlockPageTurn(rendition) {
  if (state.rendition !== rendition) return;
  state.pageTurnLocked = false;
  setPageControlsDisabled(false);
}

function turnPage(direction) {
  const rendition = state.rendition;
  if (!rendition || state.pageTurnLocked || !['next', 'previous'].includes(direction)) return false;
  state.pageTurnLocked = true;
  setPageControlsDisabled(true);

  try {
    const result = direction === 'next' ? rendition.next() : rendition.prev();
    Promise.resolve(result)
      .catch((error) => console.error(`Could not turn page ${direction}`, error))
      .finally(() => setTimeout(() => unlockPageTurn(rendition), 140));
  } catch (error) {
    console.error(`Could not turn page ${direction}`, error);
    unlockPageTurn(rendition);
  }
  return true;
}

function gesturePoint(touch) {
  const rect = elements.gestureLayer.getBoundingClientRect();
  return {
    x: touch.clientX - rect.left,
    y: touch.clientY - rect.top,
    width: rect.width,
    clientX: touch.clientX,
    clientY: touch.clientY
  };
}


function handleGestureStart(event) {
  const touch = event.changedTouches?.[0];
  if (!touch || event.changedTouches.length !== 1) {
    gestureStart = null;
    return;
  }
  const point = gesturePoint(touch);
  gestureStart = {
    startX: point.x,
    startY: point.y,
    clientX: point.clientX,
    clientY: point.clientY,
    time: Date.now()
  };
}

function handleGestureMove(event) {
  if (!gestureStart) return;
  const touch = event.changedTouches?.[0];
  if (!touch) return;
  const deltaX = touch.clientX - gestureStart.clientX;
  const deltaY = touch.clientY - gestureStart.clientY;
  if (Math.abs(deltaX) > 8 && Math.abs(deltaX) > Math.abs(deltaY)) event.preventDefault();
}

function activateContentLink(clientX, clientY) {
  const frames = elements.viewer.querySelectorAll('iframe');
  for (const frame of frames) {
    const rect = frame.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) continue;
    const document = frame.contentDocument;
    const target = document?.elementFromPoint(clientX - rect.left, clientY - rect.top);
    const link = target?.closest?.('a[href]');
    if (link) {
      link.click();
      return true;
    }
  }
  return false;
}

function handleGestureEnd(event) {
  const touch = event.changedTouches?.[0];
  const start = gestureStart;
  gestureStart = null;
  if (!start || !touch) return;
  const point = gesturePoint(touch);
  const durationMs = Date.now() - start.time;
  const direction = classifyPageGesture({
    startX: start.startX,
    startY: start.startY,
    endX: point.x,
    endY: point.y,
    width: point.width,
    durationMs
  });
  if (direction) {
    event.preventDefault();
    ignoreGestureClickUntil = Date.now() + 700;
    turnPage(direction);
    return;
  }
  const isTap = durationMs <= 600 && Math.abs(point.x - start.startX) <= 12 && Math.abs(point.y - start.startY) <= 12;
  if (isTap) activateContentLink(point.clientX, point.clientY);
}

function handleGestureClick(event) {
  if (Date.now() < ignoreGestureClickUntil) return;
  const point = gesturePoint(event);
  const direction = classifyPageGesture({
    startX: point.x,
    startY: point.y,
    endX: point.x,
    endY: point.y,
    width: point.width,
    durationMs: 0
  });
  if (direction) turnPage(direction);
}

function handleContentClick(event) {
  if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (event.target?.closest?.('a[href], button, input, select, textarea, summary, [role="button"]')) return;

  const frame = event.currentTarget.defaultView?.frameElement;
  if (!frame) return;
  const viewerRect = elements.viewer.getBoundingClientRect();
  const frameRect = frame.getBoundingClientRect();
  const x = frameRect.left - viewerRect.left + event.clientX;
  const y = frameRect.top - viewerRect.top + event.clientY;
  const direction = classifyPageGesture({
    startX: x,
    startY: y,
    endX: x,
    endY: y,
    width: viewerRect.width,
    durationMs: 0
  });
  if (!direction) return;

  event.preventDefault();
  turnPage(direction);
}

function enableContentPageClicks() {
  for (const frame of elements.viewer.querySelectorAll('iframe')) {
    const document = frame.contentDocument;
    if (!document || pageClickDocuments.has(document)) continue;
    document.addEventListener('click', handleContentClick);
    pageClickDocuments.add(document);
  }
}

function scheduleReaderResize(forceRedisplay = false) {
  clearTimeout(state.resizeTimer);
  state.resizeTimer = setTimeout(() => {
    if (!state.rendition || elements.readerView.hidden) return;
    const width = Math.round(elements.viewer.clientWidth);
    const height = Math.round(elements.viewer.clientHeight);
    if (!width || !height) return;

    const current = state.rendition.currentLocation();
    const cfi = current?.start?.cfi;
    const previous = state.readerSize;
    const changed = !previous || previous.width !== width || previous.height !== height;
    state.readerSize = { width, height };

    if (changed) {
      state.rendition.resize(width, height, cfi);
    } else if (forceRedisplay && cfi) {
      state.rendition.display(cfi);
    }
  }, 220);
}

function fillContents(navigation) {
  elements.contentsList.replaceChildren();
  const addItems = (items, depth = 0) => {
    for (const item of items) {
      const button = document.createElement('button');
      button.textContent = item.label.trim();
      button.style.paddingLeft = `${3 + depth * 15}px`;
      button.addEventListener('click', () => {
        state.rendition.display(item.href);
        closeContents();
      });
      elements.contentsList.append(button);
      if (item.subitems?.length) addItems(item.subitems, depth + 1);
    }
  };
  addItems(navigation.toc);
}

async function openBook(id) {
  const selected = state.books.find((book) => book.id === id);
  if (!selected) {
    await loadLibrary();
    if (!state.books.some((book) => book.id === id)) { location.hash = ''; return; }
    return openBook(id);
  }
  closeBook();
  const openVersion = state.openVersion;
  state.activeBook = selected;
  elements.libraryView.hidden = true;
  elements.readerView.hidden = false;
  elements.loading.classList.remove('hidden');
  elements.loadingSpinner.hidden = false;
  elements.loadingMessage.textContent = 'Preparing pages…';
  elements.title.textContent = selected.title;
  elements.author.textContent = '';
  elements.location.textContent = `${Math.round(selected.percentage)}%`;
  elements.readerProgress.style.width = `${selected.percentage}%`;

  try {
    const [progressResult] = await Promise.all([
      api(`/api/books/${id}/progress`),
      api(`/api/books/${id}/open`, { method: 'POST' }).catch((error) => console.error('Could not record book opening', error)),
      document.fonts.ready
    ]);
    if (openVersion !== state.openVersion) return;
    state.book = ePub(`/api/books/${id}/file`, { openAs: 'epub' });
    const [metadata, navigation] = await Promise.all([
      state.book.loaded.metadata,
      state.book.loaded.navigation
    ]);
    if (openVersion !== state.openVersion) return;
    elements.title.textContent = metadata.title || selected.title;
    elements.author.textContent = metadata.creator || '';
    fillContents(navigation);
    state.rendition = state.book.renderTo(elements.viewer, {
      width: elements.viewer.clientWidth,
      height: elements.viewer.clientHeight,
      flow: 'paginated',
      spread: 'auto',
      minSpreadWidth: 900,
      allowScriptedContent: false
    });
    applyReadingPreferences();
    state.rendition.on('relocated', updateLocation);
    state.rendition.on('rendered', () => {
      if (openVersion !== state.openVersion) return;
      applyRenderedTheme();
      scaleRenderedFonts();
      enableContentPageClicks();
      elements.loading.classList.add('hidden');
    });
    await state.rendition.display(progressResult.progress?.cfi || undefined);
    if (openVersion !== state.openVersion) return;
    state.readerSize = { width: elements.viewer.clientWidth, height: elements.viewer.clientHeight };
    scheduleReaderResize(true);
    const openedBook = state.book;
    openedBook.ready.then(() => openedBook.locations.generate(1400)).then(() => {
      if (state.book !== openedBook) return;
      state.locationsReady = true;
      updateLocation(state.rendition.currentLocation());
    }).catch((error) => console.error('Could not calculate book locations', error));
  } catch (error) {
    if (openVersion !== state.openVersion) return;
    console.error(error);
    elements.loadingSpinner.hidden = true;
    elements.loadingMessage.textContent = `Unable to open this EPUB. ${error.message}`;
  }
}

function syncPanelScrim() {
  elements.scrim.hidden = !elements.contentsPanel.classList.contains('open') && !elements.settingsPanel.classList.contains('open');
}

function openContents() {
  closeSettings();
  elements.contentsPanel.classList.add('open');
  elements.contentsPanel.setAttribute('aria-hidden', 'false');
  syncPanelScrim();
}

function closeContents() {
  elements.contentsPanel.classList.remove('open');
  elements.contentsPanel.setAttribute('aria-hidden', 'true');
  syncPanelScrim();
}

function openSettings() {
  closeContents();
  updateSettingsUi();
  elements.settingsPanel.classList.add('open');
  elements.settingsPanel.setAttribute('aria-hidden', 'false');
  elements.settings.setAttribute('aria-expanded', 'true');
  syncPanelScrim();
}

function closeSettings() {
  elements.settingsPanel.classList.remove('open');
  elements.settingsPanel.setAttribute('aria-hidden', 'true');
  elements.settings.setAttribute('aria-expanded', 'false');
  syncPanelScrim();
}

function closePanels() {
  closeContents();
  closeSettings();
}

function route() {
  const match = location.hash.match(/^#\/book\/([a-f0-9]+)$/);
  if (match) return openBook(match[1]);
  closeBook();
  elements.readerView.hidden = true;
  elements.libraryView.hidden = false;
  loadLibrary();
}

elements.search.addEventListener('input', (event) => { state.query = event.target.value.trim().toLowerCase(); renderLibrary(); });
elements.refresh.addEventListener('click', () => loadLibrary(true));
document.querySelectorAll('.filter').forEach((button) => button.addEventListener('click', () => {
  document.querySelector('.filter.active')?.classList.remove('active');
  button.classList.add('active');
  state.filter = button.dataset.filter;
  renderLibrary();
}));
elements.back.addEventListener('click', () => { location.hash = ''; });
elements.footerPrevious.addEventListener('click', () => turnPage('previous'));
elements.footerNext.addEventListener('click', () => turnPage('next'));
elements.previous.addEventListener('click', () => turnPage('previous'));
elements.next.addEventListener('click', () => turnPage('next'));
elements.settings.addEventListener('click', () => {
  if (elements.settingsPanel.classList.contains('open')) closeSettings();
  else openSettings();
});
for (const button of elements.themeOptions) button.addEventListener('click', () => {
  state.theme = button.dataset.theme;
  localStorage.setItem('reader-theme', state.theme);
  applyReadingPreferences();
});
for (const button of elements.fontOptions) button.addEventListener('click', () => {
  state.font = button.dataset.font;
  localStorage.setItem('reader-font', state.font);
  applyReadingPreferences(true);
});
function changeFontSize(change) {
  state.fontSize = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, state.fontSize + change));
  localStorage.setItem('reader-font-size', String(state.fontSize));
  applyReadingPreferences(true);
}
elements.decreaseFontSize.addEventListener('click', () => changeFontSize(-10));
elements.increaseFontSize.addEventListener('click', () => changeFontSize(10));
elements.closeSettings.addEventListener('click', closeSettings);
elements.contents.addEventListener('click', openContents);
elements.closeContents.addEventListener('click', closeContents);
elements.scrim.addEventListener('click', closePanels);
elements.gestureLayer.addEventListener('touchstart', handleGestureStart, { passive: true });
elements.gestureLayer.addEventListener('touchmove', handleGestureMove, { passive: false });
elements.gestureLayer.addEventListener('touchend', handleGestureEnd, { passive: false });
elements.gestureLayer.addEventListener('touchcancel', () => { gestureStart = null; }, { passive: true });
elements.gestureLayer.addEventListener('click', handleGestureClick);

document.addEventListener('keydown', (event) => {
  if (elements.readerView.hidden) return;
  if (event.key === 'ArrowLeft' || event.key === 'PageUp') turnPage('previous');
  if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') { event.preventDefault(); turnPage('next'); }
  if (event.key === 'Escape') {
    if (elements.settingsPanel.classList.contains('open')) closeSettings();
    else if (elements.contentsPanel.classList.contains('open')) closeContents();
    else location.hash = '';
  }
});

window.addEventListener('hashchange', route);
window.addEventListener('resize', () => scheduleReaderResize());
window.addEventListener('orientationchange', () => scheduleReaderResize(true));
window.visualViewport?.addEventListener('resize', () => scheduleReaderResize());
window.visualViewport?.addEventListener('scroll', () => scheduleReaderResize());
window.addEventListener('beforeunload', () => {
  clearTimeout(state.saveTimer);
  if (state.pendingProgress) persistProgress(true);
});
applyReadingPreferences();
await loadLibrary();
route();
