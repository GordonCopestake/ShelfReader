import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bookFingerprint, bookId, bookStatus, releaseEmbeddedCovers, scanLibrary, sortLibraryBooks, titleFromFilename } from '../src/library.js';

test('titleFromFilename makes a readable fallback title', () => {
  assert.equal(titleFromFilename('The_Great.Book - Author.epub'), 'The Great Book — Author');
  assert.equal(titleFromFilename('_.epub'), 'Untitled');
});

test('book IDs are stable and path-specific', () => {
  assert.equal(bookId('fiction/book.epub'), bookId('fiction/book.epub'));
  assert.notEqual(bookId('fiction/book.epub'), bookId('other/book.epub'));
});

test('book fingerprints change with the file version independently of its path ID', () => {
  const first = bookFingerprint('first contents');
  assert.equal(first, bookFingerprint('first contents'));
  assert.notEqual(first, bookFingerprint('other contents'));
});

test('book status requires positive progress before marking a book as reading', () => {
  assert.equal(bookStatus(null), 'unread');
  assert.equal(bookStatus({ percentage: 0, lastOpenedAt: '2026-07-18T12:00:00.000Z' }), 'unread');
  assert.equal(bookStatus({ percentage: 0.1 }), 'reading');
  assert.equal(bookStatus({ percentage: 0, completed: true }), 'read');
});

test('scanLibrary finds EPUBs recursively and ignores other files', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-reader-'));
  try {
    await mkdir(path.join(root, 'classics'));
    await writeFile(path.join(root, 'classics', 'A_Book.EPUB'), 'epub');
    await writeFile(path.join(root, 'notes.txt'), 'not a book');
    const books = await scanLibrary(root);
    assert.equal(books.length, 1);
    assert.equal(books[0].relativePath, path.join('classics', 'A_Book.EPUB'));
    assert.equal(books[0].title, 'A Book');
    const fingerprint = books[0].fingerprint;
    await utimes(path.join(root, 'classics', 'A_Book.EPUB'), new Date(), new Date('2030-01-01T00:00:00.000Z'));
    assert.equal((await scanLibrary(root))[0].fingerprint, fingerprint);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('scanLibrary returns an empty library for a missing directory', async () => {
  assert.deepEqual(await scanLibrary(path.join(tmpdir(), 'missing-shelf-reader-directory')), []);
});

test('scanLibrary skips EPUBs removed while a scan is in progress', async () => {
  const entries = ['kept.epub', 'removed.epub'].map((name) => ({
    name,
    isDirectory: () => false,
    isFile: () => true
  }));
  const filesystem = {
    readdir: async () => entries,
    fingerprint: async (filename) => bookFingerprint(filename),
    stat: async (filename) => {
      if (filename.endsWith('removed.epub')) {
        const error = new Error('file disappeared');
        error.code = 'ENOENT';
        throw error;
      }
      return { size: 4, mtime: new Date('2026-01-01T00:00:00.000Z') };
    }
  };

  const books = await scanLibrary('/books', filesystem);
  assert.deepEqual(books.map((book) => book.filename), ['kept.epub']);
});

test('library ordering prioritizes reading, then unread, then read books', () => {
  const books = [
    { title: 'Older unread', status: 'unread', modifiedAt: '2025-01-01T00:00:00.000Z' },
    { title: 'Recently opened', status: 'reading', lastOpenedAt: '2026-02-01T00:00:00.000Z', modifiedAt: '2024-01-01T00:00:00.000Z' },
    { title: 'Last opened', status: 'reading', lastOpenedAt: '2026-03-01T00:00:00.000Z', modifiedAt: '2023-01-01T00:00:00.000Z' },
    { title: 'Finished', status: 'read', lastOpenedAt: '2026-04-01T00:00:00.000Z', modifiedAt: '2026-04-01T00:00:00.000Z' },
    { title: 'Newest unread', status: 'unread', modifiedAt: '2026-01-01T00:00:00.000Z' }
  ];

  assert.deepEqual(sortLibraryBooks(books).map((book) => book.title), [
    'Last opened',
    'Recently opened',
    'Newest unread',
    'Older unread',
    'Finished'
  ]);
  assert.equal(books[0].title, 'Older unread');
});

test('scan releases imported cover bytes and evicts removed files from both caches', async () => {
  const root = '/cache-test';
  let present = true;
  let hashes = 0;
  let inspections = 0;
  const filesystem = {
    readdir: async () => present ? [{ name: 'book.epub', isDirectory: () => false, isFile: () => true }] : [],
    stat: async () => ({ size: 42, mtime: new Date(0) }),
    fingerprint: async () => { hashes++; return 'same-content'; },
    inspect: async () => {
      inspections++;
      return { title: 'Cached', embeddedCover: { bytes: Buffer.from('image') } };
    }
  };
  const books = await scanLibrary(root, filesystem);
  assert.ok(books[0].embeddedCover.bytes);
  releaseEmbeddedCovers(books);
  const [cached] = await scanLibrary(root, filesystem);
  assert.equal(cached.embeddedCover, null);
  assert.equal(cached.title, 'Cached');
  assert.deepEqual([hashes, inspections], [1, 1]);
  present = false;
  await scanLibrary(root, filesystem);
  present = true;
  await scanLibrary(root, filesystem);
  assert.deepEqual([hashes, inspections], [2, 2]);
});
