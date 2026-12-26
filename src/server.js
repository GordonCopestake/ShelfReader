import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bookStatus, releaseEmbeddedCovers, scanLibrary, sortLibraryBooks } from './library.js';
import { ProgressConflictError, ProgressStore } from './progress-store.js';
import { CoverStore } from './cover-store.js';
import { CoverService } from './cover-service.js';
import { OpenLibraryProvider } from './open-library.js';

const moduleFilename = fileURLToPath(import.meta.url);
const here = path.dirname(moduleFilename);
const projectRoot = path.resolve(here, '..');
const port = Number(process.env.PORT) || 8889;
const booksDirectory = path.resolve(process.env.BOOKS_DIR || '/media/books');
const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(projectRoot, 'data'));
const store = new ProgressStore(path.join(dataDirectory, 'progress.json'));
await store.load();
const coverStore = new CoverStore(path.join(dataDirectory, 'covers.json'));
await coverStore.load();
const coverService = new CoverService({
  store: coverStore,
  provider: new OpenLibraryProvider({ contact: process.env.COVER_LOOKUP_CONTACT || '' }),
  lookupEnabled: process.env.COVER_LOOKUP !== 'off'
});

const app = express();
app.disable('x-powered-by');
app.disable('etag');
app.use(express.json({ limit: '32kb' }));

export function createLibraryLoader(scan, ttlMs = 10_000) {
  let cache = { books: [], expiresAt: 0 };
  let scanInFlight = null;
  return async function loadLibrary(force = false) {
    if (!force && Date.now() < cache.expiresAt) return cache.books;
    if (!scanInFlight) {
      const activeScan = scan().then((books) => {
        cache = { books, expiresAt: Date.now() + ttlMs };
        return books;
      }).finally(() => {
        if (scanInFlight === activeScan) scanInFlight = null;
      });
      scanInFlight = activeScan;
    }
    return scanInFlight;
  }
}

const library = createLibraryLoader(async () => {
  const books = await scanLibrary(booksDirectory);
  await coverService.syncLibrary(books);
  releaseEmbeddedCovers(books);
  return books;
});

function publicBook(book) {
  const progress = store.get(book.id, book.fingerprint);
  const percentage = progress?.percentage ?? 0;
  const lastOpenedAt = progress?.lastOpenedAt ?? progress?.updatedAt ?? null;
  return {
    id: book.id,
    title: book.title,
    creators: book.creators,
    identifiers: book.identifiers,
    language: book.language,
    filename: book.filename,
    relativePath: book.relativePath,
    size: book.size,
    modifiedAt: book.modifiedAt,
    fingerprint: book.fingerprint,
    percentage,
    status: bookStatus(progress),
    updatedAt: progress?.updatedAt ?? null,
    lastOpenedAt,
    cover: coverService.publicCover(book)
  };
}

async function findBook(id) {
  return (await library()).find((candidate) => candidate.id === id) || null;
}

function sendCoverAsset(response, asset) {
  response.type(asset.mediaType);
  response.set({
    'Cache-Control': 'private, max-age=31536000, immutable',
    ETag: `"${asset.hash}"`,
    'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
    'X-Content-Type-Options': 'nosniff'
  });
  return response.sendFile(asset.absolutePath);
}

app.get('/api/health', (_request, response) => {
  response.json({ ok: true, booksDirectory });
});

app.get('/api/books', async (request, response, next) => {
  try {
    const books = await library(request.query.refresh === '1');
    response.json({ books: sortLibraryBooks(books.map(publicBook)) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/books/:id/file', async (request, response, next) => {
  try {
    const book = (await library()).find((candidate) => candidate.id === request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    response.type('application/epub+zip');
    response.set('Cache-Control', 'private, max-age=3600');
    return response.sendFile(book.absolutePath);
  } catch (error) {
    return next(error);
  }
});

app.get('/api/covers/:hash', (request, response, next) => {
  const asset = coverStore.asset(request.params.hash);
  if (!asset) return response.status(404).json({ error: 'Cover not found' });
  try {
    return sendCoverAsset(response, asset);
  } catch (error) {
    return next(error);
  }
});

app.post('/api/books/:id/cover/resolve', async (request, response, next) => {
  try {
    const book = await findBook(request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    return response.json({ cover: await coverService.resolve(book) });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/books/:id/cover/candidates', async (request, response, next) => {
  try {
    const book = await findBook(request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    const query = typeof request.query.q === 'string' ? request.query.q.trim() : '';
    if (query.length > 200) return response.status(400).json({ error: 'Cover search must be at most 200 characters' });
    const force = request.query.refresh === '1';
    return response.json({ candidates: await coverService.candidates(book, query, force) });
  } catch (error) {
    return next(error);
  }
});

app.get('/api/books/:id/cover/candidates/:candidateId/image', async (request, response, next) => {
  try {
    const book = await findBook(request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    const asset = await coverService.candidateAsset(book, request.params.candidateId);
    return sendCoverAsset(response, asset);
  } catch (error) {
    if (error.message === 'Cover candidate is no longer available') {
      return response.status(404).json({ error: error.message });
    }
    return next(error);
  }
});

app.put('/api/books/:id/cover', async (request, response, next) => {
  try {
    const book = await findBook(request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    const { mode, candidateId } = request.body || {};
    let cover;
    if (mode === 'none') cover = await coverService.remove(book);
    else if (mode === 'automatic') cover = await coverService.restoreAutomatic(book);
    else if (mode === 'selected' && typeof candidateId === 'string' && candidateId.length <= 32) {
      cover = await coverService.select(book, candidateId);
    } else {
      return response.status(400).json({ error: 'A valid cover mode and candidate are required' });
    }
    return response.json({ cover });
  } catch (error) {
    if (['Cover candidate is no longer available', 'This EPUB has no embedded cover'].includes(error.message)) {
      return response.status(409).json({ error: error.message });
    }
    return next(error);
  }
});

app.get('/api/books/:id/progress', async (request, response, next) => {
  try {
    const book = (await library()).find((candidate) => candidate.id === request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    return response.json({ progress: store.get(book.id, book.fingerprint) });
  } catch (error) {
    return next(error);
  }
});

app.post('/api/books/:id/open', async (request, response, next) => {
  try {
    const book = (await library()).find((candidate) => candidate.id === request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    const progress = await store.markOpened(request.params.id, book.fingerprint);
    return response.json({ progress });
  } catch (error) {
    return next(error);
  }
});

app.put('/api/books/:id/progress', async (request, response, next) => {
  try {
    const book = (await library()).find((candidate) => candidate.id === request.params.id);
    if (!book) return response.status(404).json({ error: 'Book not found' });
    const { cfi, percentage, completed, clientId, revision, bookFingerprint, baseVersion } = request.body ?? {};
    if (cfi != null && typeof cfi !== 'string') {
      return response.status(400).json({ error: 'cfi must be a string' });
    }
    if (percentage != null && (typeof percentage !== 'number' || !Number.isFinite(percentage))) {
      return response.status(400).json({ error: 'percentage must be a finite number' });
    }
    if (completed != null && typeof completed !== 'boolean') {
      return response.status(400).json({ error: 'completed must be a boolean' });
    }
    if ((clientId == null) !== (revision == null)) {
      return response.status(400).json({ error: 'clientId and revision must be provided together' });
    }
    if (clientId != null && (typeof clientId !== 'string' || !clientId || clientId.length > 100)) {
      return response.status(400).json({ error: 'clientId must be a non-empty string of at most 100 characters' });
    }
    if (revision != null && (!Number.isSafeInteger(revision) || revision < 1)) {
      return response.status(400).json({ error: 'revision must be a positive safe integer' });
    }
    if (bookFingerprint != null && typeof bookFingerprint !== 'string') {
      return response.status(400).json({ error: 'bookFingerprint must be a string' });
    }
    if (!Number.isSafeInteger(baseVersion) || baseVersion < 0) {
      return response.status(400).json({ error: 'baseVersion must be a non-negative safe integer' });
    }
    if (!bookFingerprint || bookFingerprint !== book.fingerprint) {
      return response.status(409).json({
        error: 'The EPUB changed while it was open',
        progress: store.get(book.id, book.fingerprint)
      });
    }
    try {
      const progress = await store.set(
        request.params.id,
        { cfi, percentage, completed, clientId, revision, baseVersion },
        book.fingerprint
      );
      return response.json({ progress });
    } catch (error) {
      if (error instanceof ProgressConflictError) {
        return response.status(409).json({
          error: error.message,
          progress: error.progress
        });
      }
      throw error;
    }
  } catch (error) {
    return next(error);
  }
});

app.use('/api', (_request, response) => {
  response.status(404).json({ error: 'API endpoint not found' });
});

app.use(express.static(path.join(projectRoot, 'public'), {
  maxAge: 0,
  etag: false,
  lastModified: false,
  setHeaders(response) {
    response.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    response.setHeader('Pragma', 'no-cache');
    response.setHeader('Expires', '0');
  }
}));
app.get('*splat', (request, response) => {
  if (path.extname(request.path)) {
    return response.status(404).type('text/plain').send('Not found');
  }
  response.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    Pragma: 'no-cache',
    Expires: '0'
  });
  return response.sendFile(path.join(projectRoot, 'public/index.html'));
});

app.use((error, _request, response, _next) => {
  const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 500 ? error.status : 500;
  if (status === 500) console.error(error);
  const message = error.type === 'entity.parse.failed'
    ? 'Request body must contain valid JSON'
    : status === 413
      ? 'Request body is too large'
      : status < 500 ? 'Invalid request' : 'Unexpected server error';
  response.status(status).json({ error: message });
});

if (process.argv[1] && path.resolve(process.argv[1]) === moduleFilename) {
  app.listen(port, '0.0.0.0', () => {
    console.log(`Shelf Reader is listening on http://0.0.0.0:${port}`);
    console.log(`Reading EPUBs from ${booksDirectory}`);
  });
}

export { app };
