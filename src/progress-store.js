import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export class ProgressStore {
  constructor(filename) {
    this.filename = filename;
    this.records = {};
    this.writeQueue = Promise.resolve();
  }

  async load() {
    await mkdir(path.dirname(this.filename), { recursive: true });
    try {
      this.records = JSON.parse(await readFile(this.filename, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.records = {};
    }
  }

  get(bookId) {
    return this.records[bookId] ?? null;
  }

  all() {
    return this.records;
  }

  async set(bookId, update) {
    const previous = this.get(bookId) ?? {};
    let percentage = previous.percentage ?? 0;
    if (update.percentage != null) {
      const candidate = Number(update.percentage);
      if (!Number.isFinite(candidate)) throw new TypeError('percentage must be a finite number');
      percentage = Math.max(0, Math.min(100, candidate));
    }
    const record = {
      cfi: typeof update.cfi === 'string' ? update.cfi : previous.cfi ?? null,
      percentage: Math.round(percentage * 10) / 10,
      completed: Boolean(update.completed) || percentage >= 98 || Boolean(previous.completed),
      updatedAt: new Date().toISOString(),
      lastOpenedAt: previous.lastOpenedAt ?? null
    };
    this.records[bookId] = record;
    this.writeQueue = this.writeQueue.catch(() => {}).then(() => this.persist());
    await this.writeQueue;
    return record;
  }

  async markOpened(bookId) {
    const previous = this.get(bookId) ?? {};
    const record = {
      cfi: previous.cfi ?? null,
      percentage: previous.percentage ?? 0,
      completed: Boolean(previous.completed),
      updatedAt: previous.updatedAt ?? null,
      lastOpenedAt: new Date().toISOString()
    };
    this.records[bookId] = record;
    this.writeQueue = this.writeQueue.catch(() => {}).then(() => this.persist());
    await this.writeQueue;
    return record;
  }

  async persist() {
    const temporary = `${this.filename}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.records, null, 2)}\n`, 'utf8');
    await rename(temporary, this.filename);
  }
}
