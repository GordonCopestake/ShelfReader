import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bookStatus, scanLibrary, sortLibraryBooks } from './library.js';
import { ProgressStore } from './progress-store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, '..');
const port = Number(process.env.PORT) || 8889;
const booksDirectory = path.resolve(process.env.BOOKS_DIR || '/media/books');
const dataDirectory = path.resolve(process.env.DATA_DIR || path.join(projectRoot, 'data'));
const store = new ProgressStore(path.join(dataDirectory, 'progress.json'));
await store.load();

const app = express();
app.disable('x-powered-by');
app.disable('etag');
app.use(express.json({ limit: '32kb' }));

let libraryCache = { books: [], expiresAt: 0 };
async function library(force = false) {
  if (force || Date.now() >= libraryCache.expiresAt) {
    libraryCache = { books: await scanLibrary(booksDirectory), expiresAt: Date.now() + 10_000 };
  }
  return libraryCache.books;
}

function publicBook(book) {
  const progress = store.get(book.id);
  const percentage = progress?.percentage ?? 0;
  const lastOpenedAt = progress?.lastOpenedAt ?? progress?.updatedAt ?? null;
  return {
    id: book.id,
    title: book.title,
    filename: book.filename,
    relativePath: book.relativePath,
    size: book.size,
    modifiedAt: book.modifiedAt,
    percentage,
    status: bookStatus(progress),
    updatedAt: progress?.updatedAt ?? null,
    lastOpenedAt
  };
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

app.get('/api/books/:id/progress', (request, response) => {
  response.json({ progress: store.get(request.params.id) });
});

app.post('/api/books/:id/open', async (request, response, next) => {
  try {
    const exists = (await library()).some((book) => book.id === request.params.id);
    if (!exists) return response.status(404).json({ error: 'Book not found' });
    const progress = await store.markOpened(request.params.id);
    return response.json({ progress });
  } catch (error) {
    return next(error);
  }
});

app.put('/api/books/:id/progress', async (request, response, next) => {
  try {
    const exists = (await library()).some((book) => book.id === request.params.id);
    if (!exists) return response.status(404).json({ error: 'Book not found' });
    const { cfi, percentage, completed } = request.body ?? {};
    if (cfi != null && typeof cfi !== 'string') {
      return response.status(400).json({ error: 'cfi must be a string' });
    }
    if (percentage != null && (typeof percentage !== 'number' || !Number.isFinite(percentage))) {
      return response.status(400).json({ error: 'percentage must be a finite number' });
    }
    if (completed != null && typeof completed !== 'boolean') {
      return response.status(400).json({ error: 'completed must be a boolean' });
    }
    const progress = await store.set(request.params.id, { cfi, percentage, completed });
    return response.json({ progress });
  } catch (error) {
    return next(error);
  }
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
app.get('*splat', (_request, response) => {
  response.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
    Pragma: 'no-cache',
    Expires: '0'
  });
  response.sendFile(path.join(projectRoot, 'public/index.html'));
});

app.use((error, _request, response, _next) => {
  console.error(error);
  response.status(500).json({ error: 'Unexpected server error' });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Shelf Reader is listening on http://0.0.0.0:${port}`);
  console.log(`Reading EPUBs from ${booksDirectory}`);
});
