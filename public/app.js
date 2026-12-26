import { bookIdFromHash, classifyPageGesture, classifyReaderKey, isInteractiveTarget, isSingleTouchStart, nextProgressRevisionValue, shouldOfferFurthestPosition } from './navigation.js?v=20260719-1';
import { createCoverUi } from './cover-ui.js?v=20260719-2';

const THEMES = new Set(['paper', 'sepia', 'dark']);
const FONTS = new Set(['publisher', 'serif', 'sans']);
const MIN_FONT_SIZE = 80;
const MAX_FONT_SIZE = 250;
const PROGRESS_SAVE_TIMEOUT_MS = 5000;
const CLOSE_SAVE_WAIT_MS = 1500;
const PROGRESS_RETRY_BASE_MS = 1000;
const PROGRESS_RETRY_MAX_MS = 30000;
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
const interactiveDocuments = new WeakSet();
const contentFrames = new WeakMap();
const volatileStorage = new Map();
const progressRevisionSlot = globalThis.crypto?.getRandomValues
  ? globalThis.crypto.getRandomValues(new Uint16Array(1))[0] % 1000
  : Math.floor(Math.random() * 1000);

function readStorage(key) {
  if (volatileStorage.has(key)) return volatileStorage.get(key);
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key, value) {
  const storedValue = String(value);
  volatileStorage.set(key, storedValue);
  try {
    localStorage.setItem(key, storedValue);
  } catch {
    // Preferences and progress revisions remain available for this page session.
  }
}

function getProgressClientId() {
  const stored = readStorage('reader-progress-client-id');
  if (stored) return stored;
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  writeStorage('reader-progress-client-id', id);
  return id;
}

function nextProgressRevision(bookId) {
  const key = `reader-progress-revision:${bookId}`;
  const current = Number.parseInt(readStorage(key), 10);
  const revision = nextProgressRevisionValue(current, Date.now(), progressRevisionSlot);
  writeStorage(key, revision);
  return revision;
}

const progressPageId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const PROGRESS_CLIENT_ID = `${getProgressClientId()}:${progressPageId}`;

const elements = {
  libraryView: document.querySelector('#library-view'),
  readerView: document.querySelector('#reader-view'),
  readerHeader: document.querySelector('.reader-header'),
  readerShell: document.querySelector('#reader-shell'),
  readerFooter: document.querySelector('.reader-footer'),
  grid: document.querySelector('#book-grid'),
  empty: document.querySelector('#empty-state'),
  summary: document.querySelector('#library-summary'),
  search: document.querySelector('#search-input'),
  refresh: document.querySelector('#refresh-button'),
  template: document.querySelector('#book-card-template'),
  back: document.querySelector('#back-button'),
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
  furthestPrompt: document.querySelector('#furthest-prompt'),
  furthestPromptMessage: document.querySelector('#furthest-prompt-message'),
  jumpToFurthest: document.querySelector('#jump-to-furthest'),
  dismissFurthest: document.querySelector('#dismiss-furthest'),
  scrim: document.querySelector('#panel-scrim')
};

const state = {
  books: [],
  libraryLoadVersion: 0,
  filter: 'all',
  query: '',
  book: null,
  rendition: null,
  locationsReady: false,
  activeBook: null,
  saveTimer: null,
  saveInFlight: null,
  saveInFlightRecord: null,
  saveRetryTimers: new Map(),
  saveRetryAttempts: new Map(),
  progressVersions: new Map(),
  conflictReloads: new Set(),
  resizeTimer: null,
  readerSize: null,
  pendingProgress: new Map(),
  furthestPosition: null,
  pageTurnLocked: false,
  openVersion: 0,
  openTimer: null,
  theme: THEMES.has(readStorage('reader-theme')) ? readStorage('reader-theme') : 'paper',
  font: FONTS.has(readStorage('reader-font')) ? readStorage('reader-font') : 'publisher',
  fontSize: Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Number.parseInt(readStorage('reader-font-size'), 10) || 100))
};

let gestureStart = null;
let gestureCancelled = false;
let ignoreGestureClickUntil = 0;

async function api(url, options) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

const coverUi = createCoverUi({
  api,
  bookById: (id) => state.books.find((book) => book.id === id),
  onCoverChanged: (id, cover) => {
    const book = state.books.find((candidate) => candidate.id === id);
    if (!book) return;
    book.cover = cover;
    renderLibrary();
  }
});

function initials(title) {
  const words = title.split(/\s+/).filter(Boolean);
  if (!words.length) return 'UT';
  return (words.length === 1 ? words[0].slice(0, 2) : `${words[0][0]}${words.at(-1)[0]}`).toUpperCase();
}

function hueFor(id) {
  return Number.parseInt(id.slice(0, 4), 16) % 360;
}

function renderLibrary() {
  const visible = state.books.filter((book) => {
    const matchesFilter = state.filter === 'all' || book.status === state.filter;
    const haystack = `${book.title} ${(book.creators || []).join(' ')} ${book.relativePath}`.toLowerCase();
    return matchesFilter && haystack.includes(state.query);
  });
  coverUi.reset();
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
    coverUi.decorateCard(card, book);
  }
  elements.summary.textContent = `${visible.length} ${visible.length === 1 ? 'book' : 'books'} · ${state.books.filter((b) => b.status === 'reading').length} in progress`;
  elements.empty.hidden = visible.length !== 0;
}

async function loadLibrary(refresh = false) {
  const loadVersion = ++state.libraryLoadVersion;
  elements.refresh.disabled = true;
  elements.summary.textContent = 'Scanning library…';
  try {
    const result = await api(`/api/books${refresh ? '?refresh=1' : ''}`);
    if (loadVersion !== state.libraryLoadVersion) return;
    state.books = result.books;
    renderLibrary();
  } catch (error) {
    if (loadVersion !== state.libraryLoadVersion) return;
    elements.summary.textContent = error.message;
    elements.empty.hidden = false;
  } finally {
    if (loadVersion === state.libraryLoadVersion) elements.refresh.disabled = false;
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
    html, body { background: ${theme.background} !important; }
    ${SCALABLE_TEXT} { color: ${theme.color} !important; }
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

async function closeBook() {
  state.openVersion += 1;
  clearTimeout(state.openTimer);
  clearTimeout(state.saveTimer);
  clearTimeout(state.resizeTimer);
  state.resizeTimer = null;
  state.readerSize = null;
  const finalSave = state.pendingProgress.size || state.saveInFlight ? persistAllProgress(true) : null;
  state.rendition?.destroy();
  state.book?.destroy();
  state.rendition = null;
  state.book = null;
  state.locationsReady = false;
  state.activeBook = null;
  hideFurthestPrompt();
  state.pageTurnLocked = false;
  setPageControlsDisabled(false);
  gestureStart = null;
  elements.viewer.replaceChildren();
  closeContents(false);
  closeSettings(false);
  if (!finalSave) return;
  let timeout;
  const completed = await Promise.race([
    finalSave.then(() => true),
    new Promise((resolve) => { timeout = setTimeout(() => resolve(false), CLOSE_SAVE_WAIT_MS); })
  ]);
  clearTimeout(timeout);
  if (!completed) {
    void finalSave.then(() => setTimeout(() => {
      if (elements.readerView.hidden) loadLibrary();
    }));
  }
}

function hideFurthestPrompt() {
  state.furthestPosition = null;
  elements.furthestPrompt.hidden = true;
}

function offerFurthestPosition(progress) {
  hideFurthestPrompt();
  if (!shouldOfferFurthestPosition(progress)) return;
  state.furthestPosition = {
    cfi: progress.furthestCfi,
    percentage: progress.furthestPercentage
  };
  elements.furthestPromptMessage.textContent = `You previously reached ${Math.round(progress.furthestPercentage)}%.`;
  elements.furthestPrompt.hidden = false;
}

function jumpToFurthestPosition() {
  const target = state.furthestPosition?.cfi;
  hideFurthestPrompt();
  if (target) displayBookTarget(target);
}

function requestProgressSave(pending, { keepalive = false, signal } = {}) {
  const { bookId, ...progress } = pending;
  return api(`/api/books/${bookId}/progress`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...progress,
      baseVersion: state.progressVersions.get(bookId) ?? 0
    }),
    keepalive,
    signal
  });
}

function handleProgressConflict(pending, error) {
  clearProgressRetry(pending.bookId);
  state.pendingProgress.delete(pending.bookId);
  if (state.activeBook?.id !== pending.bookId || state.conflictReloads.has(pending.bookId)) return;
  state.conflictReloads.add(pending.bookId);
  elements.loading.classList.remove('hidden');
  elements.loadingSpinner.hidden = false;
  elements.loadingMessage.textContent = `${error.message}. Reloading the latest reading position…`;
  setTimeout(async () => {
    state.conflictReloads.delete(pending.bookId);
    if (state.activeBook?.id !== pending.bookId) return;
    await loadLibrary(true);
    if (state.activeBook?.id === pending.bookId) await openBook(pending.bookId);
  }, 0);
}

function restorePendingProgress(pending) {
  const existing = state.pendingProgress.get(pending.bookId);
  if (!existing || existing.revision < pending.revision) state.pendingProgress.set(pending.bookId, pending);
}

function clearProgressRetry(bookId) {
  clearTimeout(state.saveRetryTimers.get(bookId));
  state.saveRetryTimers.delete(bookId);
  state.saveRetryAttempts.delete(bookId);
}

function scheduleProgressRetry(bookId) {
  if (state.saveRetryTimers.has(bookId)) return;
  const attempt = (state.saveRetryAttempts.get(bookId) ?? 0) + 1;
  state.saveRetryAttempts.set(bookId, attempt);
  const delay = Math.min(PROGRESS_RETRY_BASE_MS * (2 ** (attempt - 1)), PROGRESS_RETRY_MAX_MS);
  const timer = setTimeout(() => {
    state.saveRetryTimers.delete(bookId);
    void persistProgress(bookId);
  }, delay);
  state.saveRetryTimers.set(bookId, timer);
}

async function persistProgress(bookId, keepalive = false) {
  while (state.saveInFlight) await state.saveInFlight.catch(() => {});
  const pending = state.pendingProgress.get(bookId);
  if (!pending) return true;
  state.pendingProgress.delete(bookId);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROGRESS_SAVE_TIMEOUT_MS);
  const save = requestProgressSave(pending, { keepalive, signal: controller.signal });
  state.saveInFlight = save;
  state.saveInFlightRecord = pending;
  try {
    const result = await save;
    const positionVersion = result.progress?.positionVersion;
    if (Number.isSafeInteger(positionVersion)) state.progressVersions.set(bookId, positionVersion);
    clearProgressRetry(bookId);
  } catch (error) {
    if (error.status === 409) {
      handleProgressConflict(pending, error);
      return false;
    }
    restorePendingProgress(pending);
    scheduleProgressRetry(bookId);
    console.error('Could not save reading position', error);
    return false;
  } finally {
    clearTimeout(timeout);
    if (state.saveInFlight === save) state.saveInFlight = null;
    if (state.saveInFlightRecord === pending) state.saveInFlightRecord = null;
  }
  return true;
}

async function persistAllProgress(keepalive = false) {
  while (state.saveInFlight) await state.saveInFlight.catch(() => {});
  const bookIds = [...state.pendingProgress.keys()];
  for (const bookId of bookIds) await persistProgress(bookId, keepalive);
}

function flushPendingProgress() {
  clearTimeout(state.saveTimer);
  for (const timer of state.saveRetryTimers.values()) clearTimeout(timer);
  state.saveRetryTimers.clear();
  const pendingRecords = [...state.pendingProgress.values()];
  if (state.saveInFlightRecord) pendingRecords.push(state.saveInFlightRecord);
  state.pendingProgress.clear();
  const uniqueRecords = new Map(pendingRecords.map((pending) => [`${pending.bookId}:${pending.revision}`, pending]));
  for (const pending of uniqueRecords.values()) {
    void requestProgressSave(pending, { keepalive: true }).catch((error) => {
      if (error.status === 409) {
        handleProgressConflict(pending, error);
        return;
      }
      restorePendingProgress(pending);
      scheduleProgressRetry(pending.bookId);
      console.error('Could not save reading position while closing', error);
    });
  }
}

function scheduleProgress(cfi, percentage, completed = false) {
  if (!state.activeBook) return;
  clearTimeout(state.saveTimer);
  const bookId = state.activeBook.id;
  clearProgressRetry(bookId);
  state.pendingProgress.set(bookId, {
    bookId,
    clientId: PROGRESS_CLIENT_ID,
    revision: nextProgressRevision(bookId),
    bookFingerprint: state.activeBook.fingerprint,
    cfi,
    percentage,
    completed
  });
  state.saveTimer = setTimeout(() => persistProgress(bookId), 350);
}

function updateLocation(location) {
  if (!state.book || !location?.start?.cfi) return;
  const completed = Boolean(location.atEnd);
  if (!state.locationsReady) {
    scheduleProgress(location.start.cfi, completed ? 100 : undefined, completed);
    return;
  }
  let percentage = state.book.locations.percentageFromCfi(location.start.cfi) * 100;
  if (!Number.isFinite(percentage)) percentage = 0;
  if (completed) percentage = 100;
  elements.location.textContent = `${Math.round(percentage)}%`;
  elements.readerProgress.style.width = `${percentage}%`;
  scheduleProgress(location.start.cfi, percentage, completed);
}
function setPageControlsDisabled(disabled) {
  const controls = [elements.footerPrevious, elements.footerNext];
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

function gesturePoint(touch, document) {
  const viewerRect = elements.viewer.getBoundingClientRect();
  if (!document) {
    return {
      x: touch.clientX - viewerRect.left,
      y: touch.clientY - viewerRect.top,
      width: viewerRect.width,
      clientX: touch.clientX,
      clientY: touch.clientY
    };
  }
  const frame = contentFrames.get(document) ?? document?.defaultView?.frameElement;
  const frameRect = frame?.getBoundingClientRect();
  const frameOffsetX = frameRect ? frameRect.left - viewerRect.left : 0;
  const frameOffsetY = frameRect ? frameRect.top - viewerRect.top : 0;
  return {
    x: frameOffsetX + touch.clientX,
    y: frameOffsetY + touch.clientY,
    width: viewerRect.width,
    clientX: touch.clientX,
    clientY: touch.clientY
  };
}

function handleGestureStart(event, document = event.currentTarget) {
  if (gestureCancelled || isInteractiveTarget(event.target) || !isSingleTouchStart(event)) {
    gestureStart = null;
    gestureCancelled = true;
    return;
  }
  const touch = event.changedTouches?.[0];
  gestureCancelled = false;
  const point = gesturePoint(touch, document);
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
  for (const frame of elements.viewer.querySelectorAll('iframe')) {
    const rect = frame.getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) continue;
    const target = frame.contentDocument?.elementFromPoint(clientX - rect.left, clientY - rect.top);
    const link = target?.closest?.('a[href]');
    if (!link) return false;
    link.click();
    return true;
  }
  return false;
}

function handleGestureEnd(event, document = event.currentTarget) {
  const touch = event.changedTouches?.[0];
  const start = gestureStart;
  gestureStart = null;
  if (gestureCancelled) {
    if (event.touches?.length === 0) gestureCancelled = false;
    return;
  }
  if (!start || !touch) return;
  if (document?.getSelection?.()?.toString()) return;
  const point = gesturePoint(touch, document);
  const durationMs = Date.now() - start.time;
  const isTap = durationMs <= 600
    && Math.abs(point.x - start.startX) <= 12
    && Math.abs(point.y - start.startY) <= 12;
  if (!document && isTap && activateContentLink(point.clientX, point.clientY)) {
    event.preventDefault();
    ignoreGestureClickUntil = Date.now() + 700;
    return;
  }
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
}

function handleGestureClick(event) {
  if (Date.now() < ignoreGestureClickUntil) return;
  const point = gesturePoint(event, null);
  if (activateContentLink(point.clientX, point.clientY)) return;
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

function handleContentClick(event, document = event.currentTarget) {
  if (event.defaultPrevented || (event.button != null && event.button !== 0) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  if (isInteractiveTarget(event.target)) return;

  const frame = contentFrames.get(document) ?? document?.defaultView?.frameElement;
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

function spineTarget(target) {
  if (!target || target.startsWith('epubcfi(')) return target;
  const hashIndex = target.indexOf('#');
  const pathPart = (hashIndex === -1 ? target : target.slice(0, hashIndex)).split('?')[0].replace(/^\.?\//, '');
  const hash = hashIndex === -1 ? '' : target.slice(hashIndex);
  const normalizedTarget = pathPart.replace(/^\/+/, '');
  const section = state.book?.spine?.spineItems?.find((item) => {
    const sectionPath = item.href?.split(/[?#]/, 1)[0].replace(/^\.?\//, '').replace(/^\/+/, '');
    if (!sectionPath) return false;
    return sectionPath === normalizedTarget
      || normalizedTarget.endsWith(`/${sectionPath}`)
      || sectionPath.endsWith(`/${normalizedTarget}`);
  });
  return section ? `${section.href}${hash}` : target;
}

function displayBookTarget(target) {
  const rendition = state.rendition;
  if (!rendition || !target) return;
  const resolvedTarget = spineTarget(target);
  Promise.resolve(rendition.display(resolvedTarget)).catch((error) => {
    console.error(`Could not open EPUB link ${resolvedTarget}`, error);
  });
}

function internalBookTarget(link, document) {
  const href = link.getAttribute('href')?.trim();
  if (!href) return null;
  if (/^(?:https?:|mailto:|tel:)/i.test(href) || href.startsWith('//')) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) return false;

  try {
    const base = document.querySelector('base')?.getAttribute('href') || document.baseURI;
    const resolved = new URL(href, new URL(base, location.origin));
    if (resolved.origin !== location.origin) return null;
    return `${resolved.pathname.replace(/^\/+/, '')}${resolved.hash}`;
  } catch {
    return false;
  }
}

function handleContentLink(event, document) {
  const link = event.target?.closest?.('a[href]');
  if (!link) return false;
  const target = internalBookTarget(link, document);
  if (target === null) return false;

  event.preventDefault();
  event.stopImmediatePropagation();
  if (target) displayBookTarget(target);
  return true;
}

function enableContentInteractions(document, frame = null) {
  if (!document || interactiveDocuments.has(document)) return;
  if (frame) contentFrames.set(document, frame);
  document.addEventListener('click', (event) => {
    if (!handleContentLink(event, document)) handleContentClick(event, document);
  }, { capture: true });
  document.addEventListener('keydown', handleReaderKeyDown);
  document.addEventListener('touchstart', (event) => handleGestureStart(event, document), { capture: true, passive: true });
  document.addEventListener('touchend', (event) => handleGestureEnd(event, document), { capture: true, passive: false });
  document.addEventListener('touchcancel', () => {
    gestureStart = null;
    gestureCancelled = false;
  }, { passive: true });
  interactiveDocuments.add(document);
}

function prepareContentDocument(contents) {
  const document = contents?.document;
  if (!document) return;
  const frame = contents.window?.frameElement ?? document.defaultView?.frameElement ?? null;
  applyDocumentTheme(document);
  scaleDocumentFonts(document);
  enableContentInteractions(document, frame);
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
        displayBookTarget(item.href);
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
  const closing = closeBook();
  const openVersion = state.openVersion;
  await closing;
  if (openVersion !== state.openVersion) return;
  state.activeBook = selected;
  elements.libraryView.hidden = true;
  elements.readerView.hidden = false;
  elements.loading.classList.remove('hidden');
  elements.loadingSpinner.hidden = false;
  elements.loadingMessage.textContent = 'Preparing pages…';
  hideFurthestPrompt();
  elements.title.textContent = selected.title;
  elements.author.textContent = (selected.creators || []).join(', ');
  elements.location.textContent = `${Math.round(selected.percentage)}%`;
  elements.readerProgress.style.width = `${selected.percentage}%`;

  function failOpen(error) {
    if (openVersion !== state.openVersion) return;
    console.error(error);
    void closeBook();
    elements.loading.classList.remove('hidden');
    elements.loadingSpinner.hidden = true;
    elements.loadingMessage.textContent = `Unable to open this EPUB. ${error.message} Return to the library and try again.`;
  }

  state.openTimer = setTimeout(() => failOpen(new Error('Loading timed out.')), 30_000);
  try {
    const [progressResult] = await Promise.all([
      api(`/api/books/${id}/progress`),
      api(`/api/books/${id}/open`, { method: 'POST' }).catch((error) => console.error('Could not record book opening', error)),
      document.fonts.ready
    ]);
    if (openVersion !== state.openVersion) return;
    state.progressVersions.set(id, progressResult.progress?.positionVersion ?? 0);
    state.book = ePub(`/api/books/${id}/file?v=${encodeURIComponent(selected.fingerprint)}`, { openAs: 'epub' });
    state.book.on('openFailed', () => failOpen(new Error('Check that the file is a valid EPUB.')));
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
    state.rendition.hooks.content.register(prepareContentDocument);
    applyReadingPreferences();
    state.rendition.on('relocated', updateLocation);
    state.rendition.on('rendered', () => {
      if (openVersion !== state.openVersion) return;
      applyRenderedTheme();
      scaleRenderedFonts();
      elements.loading.classList.add('hidden');
    });
    const savedCfi = progressResult.progress?.cfi;
    if (savedCfi) {
      try {
        await state.rendition.display(savedCfi);
      } catch (error) {
        if (openVersion !== state.openVersion) return;
        console.warn('Could not restore the saved reading position; opening from the beginning', error);
        await state.rendition.display();
      }
    } else {
      await state.rendition.display();
    }
    if (openVersion !== state.openVersion) return;
    clearTimeout(state.openTimer);
    offerFurthestPosition(progressResult.progress);
    state.readerSize = { width: elements.viewer.clientWidth, height: elements.viewer.clientHeight };
    scheduleReaderResize(true);
    const openedBook = state.book;
    openedBook.ready.then(() => openedBook.locations.generate(1400)).then(() => {
      if (state.book !== openedBook) return;
      state.locationsReady = true;
      updateLocation(state.rendition.currentLocation());
    }).catch((error) => console.error('Could not calculate book locations', error));
  } catch (error) {
    failOpen(error);
  }
}

function syncPanelScrim() {
  const panelOpen = elements.contentsPanel.classList.contains('open') || elements.settingsPanel.classList.contains('open');
  elements.scrim.hidden = !panelOpen;
  for (const element of [elements.readerHeader, elements.readerShell, elements.readerFooter]) element.inert = panelOpen;
}

function openContents() {
  closeSettings(false);
  elements.contentsPanel.inert = false;
  elements.contentsPanel.classList.add('open');
  elements.contentsPanel.setAttribute('aria-hidden', 'false');
  elements.contents.setAttribute('aria-expanded', 'true');
  syncPanelScrim();
  elements.closeContents.focus();
}

function closeContents(restoreFocus = true) {
  const wasOpen = elements.contentsPanel.classList.contains('open');
  elements.contentsPanel.classList.remove('open');
  elements.contentsPanel.setAttribute('aria-hidden', 'true');
  elements.contentsPanel.inert = true;
  elements.contents.setAttribute('aria-expanded', 'false');
  syncPanelScrim();
  if (restoreFocus && wasOpen) elements.contents.focus();
}

function openSettings() {
  closeContents(false);
  updateSettingsUi();
  elements.settingsPanel.inert = false;
  elements.settingsPanel.classList.add('open');
  elements.settingsPanel.setAttribute('aria-hidden', 'false');
  elements.settings.setAttribute('aria-expanded', 'true');
  syncPanelScrim();
  elements.closeSettings.focus();
}

function closeSettings(restoreFocus = true) {
  const wasOpen = elements.settingsPanel.classList.contains('open');
  elements.settingsPanel.classList.remove('open');
  elements.settingsPanel.setAttribute('aria-hidden', 'true');
  elements.settingsPanel.inert = true;
  elements.settings.setAttribute('aria-expanded', 'false');
  syncPanelScrim();
  if (restoreFocus && wasOpen) elements.settings.focus();
}

function closePanels() {
  closeContents();
  closeSettings();
}

async function route() {
  const bookId = bookIdFromHash(location.hash);
  if (bookId) return openBook(bookId);
  const closing = closeBook();
  const closeVersion = state.openVersion;
  await closing;
  if (closeVersion !== state.openVersion) return;
  elements.readerView.hidden = true;
  elements.libraryView.hidden = false;
  await loadLibrary();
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
elements.settings.addEventListener('click', () => {
  if (elements.settingsPanel.classList.contains('open')) closeSettings();
  else openSettings();
});
for (const button of elements.themeOptions) button.addEventListener('click', () => {
  state.theme = button.dataset.theme;
  writeStorage('reader-theme', state.theme);
  applyReadingPreferences();
});
for (const button of elements.fontOptions) button.addEventListener('click', () => {
  state.font = button.dataset.font;
  writeStorage('reader-font', state.font);
  applyReadingPreferences(true);
});
function changeFontSize(change) {
  state.fontSize = Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, state.fontSize + change));
  writeStorage('reader-font-size', state.fontSize);
  applyReadingPreferences(true);
}
elements.decreaseFontSize.addEventListener('click', () => changeFontSize(-10));
elements.increaseFontSize.addEventListener('click', () => changeFontSize(10));
elements.closeSettings.addEventListener('click', closeSettings);
elements.contents.addEventListener('click', openContents);
elements.closeContents.addEventListener('click', closeContents);
elements.jumpToFurthest.addEventListener('click', jumpToFurthestPosition);
elements.dismissFurthest.addEventListener('click', hideFurthestPrompt);
elements.scrim.addEventListener('click', closePanels);
elements.gestureLayer.addEventListener('touchstart', (event) => handleGestureStart(event, null), { passive: true });
elements.gestureLayer.addEventListener('touchmove', handleGestureMove, { passive: false });
elements.gestureLayer.addEventListener('touchend', (event) => handleGestureEnd(event, null), { passive: false });
elements.gestureLayer.addEventListener('touchcancel', () => {
  gestureStart = null;
  gestureCancelled = false;
}, { passive: true });
elements.gestureLayer.addEventListener('click', handleGestureClick);
function handleReaderKeyDown(event) {
  if (elements.readerView.hidden) return;
  const command = classifyReaderKey(event.key, isInteractiveTarget(event.target));
  if (command === 'previous') turnPage('previous');
  if (command === 'next') { event.preventDefault(); turnPage('next'); }
  if (command === 'escape') {
    if (elements.settingsPanel.classList.contains('open')) closeSettings();
    else if (elements.contentsPanel.classList.contains('open')) closeContents();
    else location.hash = '';
  }
}

document.addEventListener('keydown', handleReaderKeyDown);

window.addEventListener('hashchange', route);
window.addEventListener('resize', () => scheduleReaderResize());
window.addEventListener('orientationchange', () => scheduleReaderResize(true));
window.visualViewport?.addEventListener('resize', () => scheduleReaderResize());
window.visualViewport?.addEventListener('scroll', () => scheduleReaderResize());
window.addEventListener('pagehide', flushPendingProgress);
window.addEventListener('beforeunload', flushPendingProgress);
applyReadingPreferences();
if (bookIdFromHash(location.hash)) await loadLibrary();
await route();
