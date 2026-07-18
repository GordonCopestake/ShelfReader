import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ProgressStore } from '../src/progress-store.js';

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
