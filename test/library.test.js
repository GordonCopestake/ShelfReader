import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bookId, bookStatus, scanLibrary, sortLibraryBooks, titleFromFilename } from '../src/library.js';

test('titleFromFilename makes a readable fallback title', () => {
  assert.equal(titleFromFilename('The_Great.Book - Author.epub'), 'The Great Book — Author');
});

test('book IDs are stable and path-specific', () => {
  assert.equal(bookId('fiction/book.epub'), bookId('fiction/book.epub'));
  assert.notEqual(bookId('fiction/book.epub'), bookId('other/book.epub'));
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
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('scanLibrary returns an empty library for a missing directory', async () => {
  assert.deepEqual(await scanLibrary(path.join(tmpdir(), 'missing-shelf-reader-directory')), []);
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
