import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProgressConflictError, ProgressStore } from '../src/progress-store.js';

test('progress persists and completion remains sticky', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  const filename = path.join(root, 'nested', 'progress.json');
  try {
    const store = new ProgressStore(filename);
    await store.load();
    await store.set('book-1', { cfi: 'epubcfi(/6/2)', percentage: 99 });

    const reloaded = new ProgressStore(filename);
    await reloaded.load();
    assert.equal(reloaded.get('book-1').completed, true);
    assert.equal(reloaded.get('book-1').percentage, 99);

    await reloaded.set('book-1', { cfi: 'epubcfi(/6/1)', percentage: 20 });
    assert.equal(reloaded.get('book-1').completed, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('furthest position survives backward current-position saves', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  const filename = path.join(root, 'progress.json');
  try {
    const store = new ProgressStore(filename);
    await store.load();
    await store.set('book', { cfi: 'furthest-cfi', percentage: 62.3456 });
    await store.set('book', { cfi: 'orientation-reflow-cfi', percentage: 41.2 });

    const progress = store.get('book');
    assert.equal(progress.cfi, 'orientation-reflow-cfi');
    assert.equal(progress.percentage, 41.2);
    assert.equal(progress.furthestCfi, 'furthest-cfi');
    assert.equal(progress.furthestPercentage, 62.3456);

    const reloaded = new ProgressStore(filename);
    await reloaded.load();
    assert.equal(reloaded.get('book').furthestCfi, 'furthest-cfi');
    assert.equal(reloaded.get('book').furthestPercentage, 62.3456);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('legacy progress seeds its furthest position when opened', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  const filename = path.join(root, 'progress.json');
  try {
    await writeFile(filename, JSON.stringify({ book: { cfi: 'legacy-cfi', percentage: 28 } }), 'utf8');
    const store = new ProgressStore(filename);
    await store.load();
    const legacy = store.get('book');
    assert.equal(legacy.furthestCfi, 'legacy-cfi');
    assert.equal(legacy.furthestPercentage, 28);

    await store.markOpened('book');
    const reloaded = new ProgressStore(filename);
    await reloaded.load();
    assert.equal(reloaded.get('book').furthestCfi, 'legacy-cfi');
    assert.equal(reloaded.get('book').furthestPercentage, 28);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('progress percentage is rounded and clamped', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    const store = new ProgressStore(path.join(root, 'progress.json'));
    await store.load();
    assert.equal((await store.set('high', { percentage: 120 })).percentage, 100);
    assert.equal((await store.set('precise', { percentage: 12.345 })).percentage, 12.3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('omitted percentages preserve existing progress and malformed values fail', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    const store = new ProgressStore(path.join(root, 'progress.json'));
    await store.load();
    await store.set('book', { cfi: 'epubcfi(/6/2)', percentage: 42 });
    await store.set('book', { cfi: 'epubcfi(/6/4)' });
    assert.equal(store.get('book').percentage, 42);
    assert.equal(store.get('book').cfi, 'epubcfi(/6/4)');
    await assert.rejects(store.set('book', { percentage: 'not-a-number' }), /finite number/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a failed persistence attempt does not poison later queued saves', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    class FlakyStore extends ProgressStore {
      failNext = true;

      async persist() {
        if (this.failNext) {
          this.failNext = false;
          throw new Error('simulated write failure');
        }
        return super.persist();
      }
    }

    const store = new FlakyStore(path.join(root, 'progress.json'));
    await store.load();
    await assert.rejects(store.set('book', { percentage: 10 }), /simulated write failure/);
    await store.set('book', { percentage: 20 });
    assert.equal(store.get('book').percentage, 20);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a failed revisioned save rolls back so the same retry is persisted', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    class FlakyStore extends ProgressStore {
      attempts = 0;

      async persist() {
        this.attempts += 1;
        if (this.attempts === 1) throw new Error('simulated write failure');
        return super.persist();
      }
    }

    const filename = path.join(root, 'progress.json');
    const store = new FlakyStore(filename);
    await store.load();
    const update = { percentage: 45, clientId: 'browser-a', revision: 1 };
    await assert.rejects(store.set('book', update), /simulated write failure/);
    assert.equal(store.get('book'), null);
    await store.set('book', update);
    assert.equal(store.attempts, 2);

    const reloaded = new ProgressStore(filename);
    await reloaded.load();
    assert.equal(reloaded.get('book').percentage, 45);
    assert.equal(reloaded.get('book').clientRevisions['browser-a'].revision, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('opening a book records a durable timestamp without changing progress', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  const filename = path.join(root, 'progress.json');
  try {
    const store = new ProgressStore(filename);
    await store.load();
    await store.set('book', { cfi: 'epubcfi(/6/2)', percentage: 35 });
    const previousUpdatedAt = store.get('book').updatedAt;
    const opened = await store.markOpened('book');
    assert.match(opened.lastOpenedAt, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(opened.updatedAt, previousUpdatedAt);
    assert.equal(opened.percentage, 35);
    assert.equal(opened.cfi, 'epubcfi(/6/2)');

    const reloaded = new ProgressStore(filename);
    await reloaded.load();
    assert.equal(reloaded.get('book').lastOpenedAt, opened.lastOpenedAt);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a changed book fingerprint starts with fresh progress', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    const store = new ProgressStore(path.join(root, 'progress.json'));
    await store.load();
    await store.set('book', { cfi: 'old-cfi', percentage: 100 }, 'version-a');
    assert.equal(store.get('book', 'version-b'), null);
    const opened = await store.markOpened('book', 'version-b');
    assert.equal(opened.cfi, null);
    assert.equal(opened.percentage, 0);
    assert.equal(opened.furthestCfi, null);
    assert.equal(opened.furthestPercentage, 0);
    assert.equal(opened.completed, false);
    assert.equal(opened.bookFingerprint, 'version-b');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('stale revisions from the same client cannot overwrite newer progress', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    const store = new ProgressStore(path.join(root, 'progress.json'));
    await store.load();
    await store.set('book', { percentage: 60, clientId: 'browser-a', revision: 2 });
    const stale = await store.set('book', { percentage: 20, clientId: 'browser-a', revision: 1 });
    assert.equal(stale.percentage, 60);
    assert.equal(store.get('book').clientRevisions['browser-a'].revision, 2);

    await store.set('book', { percentage: 70, clientId: 'browser-a', revision: 3 });
    assert.equal(store.get('book').percentage, 70);

    store.records.legacy = { percentage: 40, clientRevisions: { 'browser-old': 4 } };
    await store.set('legacy', { percentage: 10, clientId: 'browser-old', revision: 3 });
    assert.equal(store.get('legacy').percentage, 40);
    await store.set('legacy', { percentage: 50, clientId: 'browser-old', revision: 5 });
    assert.equal(store.get('legacy').clientRevisions['browser-old'].revision, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a stale cross-client base version cannot overwrite newer progress', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    const store = new ProgressStore(path.join(root, 'progress.json'));
    await store.load();
    await store.set('book', {
      percentage: 80,
      clientId: 'phone',
      revision: 1,
      baseVersion: 0
    });
    await assert.rejects(store.set('book', {
      percentage: 20,
      clientId: 'tablet',
      revision: 1,
      baseVersion: 0
    }), (error) => error instanceof ProgressConflictError && error.progress.percentage === 80);
    assert.equal(store.get('book').percentage, 80);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('queued saves from the same client can chain from their last accepted version', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    const store = new ProgressStore(path.join(root, 'progress.json'));
    await store.load();
    await store.set('book', { percentage: 10, clientId: 'phone', revision: 1, baseVersion: 0 });
    await store.set('book', { percentage: 20, clientId: 'phone', revision: 2, baseVersion: 0 });
    assert.equal(store.get('book').percentage, 20);
    assert.equal(store.get('book').positionVersion, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('client revision metadata is bounded and evicts the oldest entries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  try {
    const store = new ProgressStore(path.join(root, 'progress.json'));
    await store.load();
    for (let index = 0; index < 40; index += 1) {
      await store.set('book', { percentage: index, clientId: `browser-${index}`, revision: 1 });
    }
    const revisions = store.get('book').clientRevisions;
    assert.equal(Object.keys(revisions).length, 32);
    assert.equal(revisions['browser-0'], undefined);
    assert.equal(revisions['browser-39'].revision, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('invalid progress container shapes are ignored safely', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  const filename = path.join(root, 'progress.json');
  try {
    await writeFile(filename, '[]', 'utf8');
    const store = new ProgressStore(filename);
    await store.load();
    assert.deepEqual(store.all(), {});
    await store.set('book', { percentage: 15 });

    const reloaded = new ProgressStore(filename);
    await reloaded.load();
    assert.equal(reloaded.get('book').percentage, 15);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('invalid individual progress records are discarded', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  const filename = path.join(root, 'progress.json');
  try {
    await writeFile(filename, JSON.stringify({ valid: { percentage: 20 }, broken: null }), 'utf8');
    const store = new ProgressStore(filename);
    await store.load();
    assert.equal(store.get('valid').percentage, 20);
    assert.equal(store.get('broken'), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('malformed progress JSON is quarantined and startup recovers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-progress-'));
  const filename = path.join(root, 'progress.json');
  try {
    await writeFile(filename, '{"unfinished":', 'utf8');
    const store = new ProgressStore(filename);
    await store.load();
    assert.deepEqual(store.all(), {});
    assert.equal((await readdir(root)).some((entry) => entry.startsWith('progress.json.invalid-')), true);
    await store.set('book', { percentage: 25 });

    const reloaded = new ProgressStore(filename);
    await reloaded.load();
    assert.equal(reloaded.get('book').percentage, 25);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
