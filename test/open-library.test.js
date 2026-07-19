import assert from 'node:assert/strict';
import test from 'node:test';
import { isbnFromIdentifiers, OpenLibraryProvider, scoreOpenLibraryResult } from '../src/open-library.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY4AAAAASUVORK5CYII=', 'base64');
const book = { title: 'Exact Title', creators: ['Example Author'], identifiers: ['ISBN 978-0-00-000000-2'] };

test('Open Library searches by ISBN and ranks exact editions first', async () => {
  const requests = [];
  const provider = new OpenLibraryProvider({
    minimumIntervalMs: 0,
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      return new Response(JSON.stringify({ docs: [
        { key: '/works/OL1W', title: 'Exact Title', author_name: ['Example Author'], cover_i: 123, isbn: ['9780000000002'] },
        { key: '/works/OL2W', title: 'Other Title', author_name: ['Other Author'], cover_i: 456 }
      ] }), { headers: { 'Content-Type': 'application/json' } });
    }
  });
  const candidates = await provider.search(book);
  assert.match(requests[0].url, /isbn=9780000000002/);
  assert.equal(candidates[0].id, '123');
  assert.equal(candidates[0].score, 100);
  assert.match(requests[0].options.headers['User-Agent'], /ShelfReader/);
});

test('Open Library cover downloads use generated identifiers and reject arbitrary input', async () => {
  const provider = new OpenLibraryProvider({
    minimumIntervalMs: 0,
    fetchImpl: async () => new Response(PNG, { headers: { 'Content-Type': 'image/png' } })
  });
  assert.deepEqual(await provider.download('123'), PNG);
  await assert.rejects(provider.download('https://example.com/image.jpg'), /Invalid Open Library/);
});

test('Open Library cover downloads follow only trusted Internet Archive redirects', async () => {
  const requested = [];
  const provider = new OpenLibraryProvider({
    minimumIntervalMs: 0,
    fetchImpl: async (url) => {
      requested.push(String(url));
      if (requested.length === 1) {
        return new Response(null, { status: 302, headers: { Location: 'https://archive.org/download/covers/cover.jpg' } });
      }
      if (requested.length === 2) {
        return new Response(null, { status: 302, headers: { Location: 'https://ia600100.us.archive.org/view_archive.php?file=cover.jpg' } });
      }
      return new Response(PNG, { headers: { 'Content-Type': 'image/png' } });
    }
  });
  assert.deepEqual(await provider.download('123'), PNG);
  assert.equal(requested.length, 3);

  const unsafe = new OpenLibraryProvider({
    minimumIntervalMs: 0,
    fetchImpl: async () => new Response(null, { status: 302, headers: { Location: 'https://example.com/cover.jpg' } })
  });
  await assert.rejects(unsafe.download('123'), /untrusted host/);
});

test('ISBN parsing and title-author scoring tolerate common metadata forms', () => {
  assert.equal(isbnFromIdentifiers(book.identifiers), '9780000000002');
  assert.equal(scoreOpenLibraryResult({ ...book, identifiers: [] }, { title: 'Exact Title', author_name: ['Example Author'] }), 95);
});
