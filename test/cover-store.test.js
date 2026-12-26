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

test('disabled lookup serves only downloaded candidates even with a warm search cache', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-cover-off-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new CoverStore(path.join(root, 'covers.json'));
  await store.load();
  const item = book();
  await store.syncBooks([item]);
  const asset = await store.importImage(PNG, { name: 'open-library' });
  await store.setCandidates(item.id, [{ id: '1', asset }, { id: '2' }]);
  const provider = { search: t.mock.fn(), download: t.mock.fn() };
  const service = new CoverService({ store, provider, lookupEnabled: false });
  assert.deepEqual((await service.candidates(item)).map(({ id }) => id), ['1']);
  assert.equal((await service.candidateAsset(item, '1')).hash, asset);
  await assert.rejects(service.candidateAsset(item, '2'), /no longer available/);
  await assert.rejects(service.select(item, '2'), /no longer available/);
  assert.deepEqual(await service.candidates(item, 'query'), []);
  assert.equal(provider.search.mock.callCount(), 0);
  assert.equal(provider.download.mock.callCount(), 0);
});
