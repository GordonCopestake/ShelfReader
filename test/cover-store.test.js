import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { CoverStore } from '../src/cover-store.js';
import { CoverService } from '../src/cover-service.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY4AAAAASUVORK5CYII=', 'base64');

function book(overrides = {}) {
  return {
    id: 'book-id',
    fingerprint: 'fingerprint-one',
    title: 'Stored Book',
    creators: ['Stored Author'],
    identifiers: ['9780000000002'],
    relativePath: 'Stored Book.epub',
    ...overrides
  };
}

test('embedded covers are cached and an explicit removal survives restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-cover-store-'));
  try {
    const filename = path.join(root, 'covers.json');
    const first = new CoverStore(filename);
    await first.load();
    await first.syncBooks([book({ embeddedCover: { bytes: PNG, mediaType: 'image/png' } })]);
    assert.equal(first.cover('book-id').source, 'embedded');
    assert.equal(first.cover('book-id').status, 'ready');
    await first.setMode('book-id', 'none');

    const reopened = new CoverStore(filename);
    await reopened.load();
    assert.deepEqual(reopened.cover('book-id'), { mode: 'none', status: 'none', asset: null, source: null });
    await reopened.setMode('book-id', 'automatic');
    assert.equal(reopened.cover('book-id').source, 'embedded');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('automatic cover lookup is skipped for embedded covers and cached after a match', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-cover-service-'));
  try {
    const store = new CoverStore(path.join(root, 'covers.json'));
    await store.load();
    const provider = {
      searches: 0,
      downloads: 0,
      async search() {
        this.searches += 1;
        return [{ id: '42', title: 'Stored Book', authors: ['Stored Author'], score: 95, sourceUrl: 'https://openlibrary.org/works/example' }];
      },
      async download() { this.downloads += 1; return PNG; }
    };
    const service = new CoverService({ store, provider, lookupEnabled: true });
    const embedded = book({ embeddedCover: { bytes: PNG, mediaType: 'image/png' } });
    await service.syncLibrary([embedded]);
    await service.resolve(embedded);
    assert.equal(provider.searches, 0);

    const online = book({ id: 'online-book', fingerprint: 'online-fingerprint', embeddedCover: null });
    await service.syncLibrary([online]);
    assert.equal((await service.resolve(online)).status, 'ready');
    assert.equal(provider.searches, 1);
    assert.equal(provider.downloads, 1);
    await service.resolve(online);
    assert.equal(provider.searches, 1);
    assert.equal(provider.downloads, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
