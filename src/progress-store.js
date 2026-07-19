import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_CLIENT_REVISIONS = 32;

export class ProgressConflictError extends Error {
  constructor(progress) {
    super('Reading progress changed on another client');
    this.progress = progress;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function revisionNumber(entry) {
  if (Number.isSafeInteger(entry)) return entry;
  return Number.isSafeInteger(entry?.revision) ? entry.revision : 0;
}

function clampedPercentage(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : fallback;
}

function furthestPosition(record) {
  const currentPercentage = clampedPercentage(record?.percentage);
  const currentCfi = typeof record?.cfi === 'string' ? record.cfi : null;
  if (typeof record?.furthestCfi === 'string' && Number.isFinite(Number(record.furthestPercentage))) {
    const storedFurthestPercentage = clampedPercentage(record.furthestPercentage, currentPercentage);
    if (currentCfi && currentPercentage > storedFurthestPercentage + 0.05) {
      return { cfi: currentCfi, percentage: currentPercentage };
    }
    return {
      cfi: record.furthestCfi,
      percentage: storedFurthestPercentage
    };
  }
  return { cfi: currentCfi, percentage: currentCfi ? currentPercentage : 0 };
}

function updateClientRevisions(previous, clientId, revision, positionVersion) {
  const entries = Object.entries(previous ?? {})
    .filter(([id]) => id !== clientId)
    .map(([id, entry]) => [id, {
      revision: revisionNumber(entry),
      positionVersion: Number.isSafeInteger(entry?.positionVersion) ? entry.positionVersion : null,
      updatedAt: typeof entry?.updatedAt === 'string' ? entry.updatedAt : '1970-01-01T00:00:00.000Z'
    }]);
  entries.push([clientId, { revision, positionVersion, updatedAt: new Date().toISOString() }]);
  entries.sort((a, b) => Date.parse(a[1].updatedAt) - Date.parse(b[1].updatedAt));
  return Object.fromEntries(entries.slice(-MAX_CLIENT_REVISIONS));
}

export class ProgressStore {
  constructor(filename) {
    this.filename = filename;
    this.records = {};
    this.writeQueue = Promise.resolve();
  }

  async recoverInvalidFile(reason) {
    const backup = `${this.filename}.invalid-${Date.now()}`;
    try {
      await rename(this.filename, backup);
      console.warn(`Moved invalid progress data to ${backup}: ${reason}`);
    } catch (error) {
      console.warn(`Ignoring invalid progress data in ${this.filename}: ${reason}; backup failed: ${error.message}`);
    }
    this.records = {};
  }

  async load() {
    await mkdir(path.dirname(this.filename), { recursive: true });
    try {
      const parsed = JSON.parse(await readFile(this.filename, 'utf8'));
      if (!isRecord(parsed)) {
        await this.recoverInvalidFile('expected a JSON object');
        return;
      }
      this.records = Object.fromEntries(Object.entries(parsed).filter(([, record]) => isRecord(record)));
    } catch (error) {
      if (error.code === 'ENOENT') {
        this.records = {};
      } else if (error instanceof SyntaxError) {
        await this.recoverInvalidFile(error.message);
      } else {
        throw error;
      }
    }
  }

  get(bookId, bookFingerprint = null) {
    const record = this.records[bookId] ?? null;
    if (bookFingerprint && record?.bookFingerprint && record.bookFingerprint !== bookFingerprint) return null;
    if (record) {
      const furthest = furthestPosition(record);
      record.furthestCfi = furthest.cfi;
      record.furthestPercentage = furthest.percentage;
    }
    return record;
  }

  all() {
    return this.records;
  }

  async commit(bookId, record, rollbackRecord) {
    this.records[bookId] = record;
    try {
      await this.persist();
    } catch (error) {
      if (this.records[bookId] === record) {
        if (rollbackRecord) this.records[bookId] = rollbackRecord;
        else delete this.records[bookId];
      }
      throw error;
    }
  }

  set(bookId, update, bookFingerprint = null) {
    const operation = this.writeQueue.then(async () => {
      const rollbackRecord = this.records[bookId] ?? null;
      const previous = this.get(bookId, bookFingerprint) ?? {};
      const clientId = typeof update.clientId === 'string' ? update.clientId : null;
      const revision = Number.isSafeInteger(update.revision) ? update.revision : null;
      const previousClientRevision = clientId ? previous.clientRevisions?.[clientId] : null;
      const previousRevision = revisionNumber(previousClientRevision);
      if (clientId && revision != null && revision <= previousRevision) return previous;
      const positionVersion = Number.isSafeInteger(previous.positionVersion) ? previous.positionVersion : 0;
      const baseVersion = Number.isSafeInteger(update.baseVersion) ? update.baseVersion : null;
      const followsOwnLatestSave = previousClientRevision
        && Number.isSafeInteger(previousClientRevision.positionVersion)
        && previousClientRevision.positionVersion === positionVersion;
      if (baseVersion != null && baseVersion !== positionVersion && !followsOwnLatestSave) {
        throw new ProgressConflictError(previous);
      }
      const nextPositionVersion = positionVersion + 1;
      let percentage = previous.percentage ?? 0;
      if (update.percentage != null) {
        if (!Number.isFinite(Number(update.percentage))) throw new TypeError('percentage must be a finite number');
        percentage = clampedPercentage(update.percentage);
      }
      const cfi = typeof update.cfi === 'string' ? update.cfi : previous.cfi ?? null;
      const furthest = furthestPosition(previous);
      if (update.percentage != null && typeof update.cfi === 'string'
        && (!furthest.cfi || percentage > furthest.percentage)) {
        furthest.cfi = update.cfi;
        furthest.percentage = percentage;
      }
      const record = {
        cfi,
        percentage: Math.round(percentage * 10) / 10,
        furthestCfi: furthest.cfi,
        furthestPercentage: Math.round(furthest.percentage * 10_000) / 10_000,
        completed: Boolean(update.completed) || percentage >= 98 || Boolean(previous.completed),
        updatedAt: new Date().toISOString(),
        lastOpenedAt: previous.lastOpenedAt ?? null,
        bookFingerprint: bookFingerprint ?? previous.bookFingerprint ?? null,
        positionVersion: nextPositionVersion,
        clientRevisions: clientId && revision != null
          ? updateClientRevisions(previous.clientRevisions, clientId, revision, nextPositionVersion)
          : previous.clientRevisions ?? {}
      };
      await this.commit(bookId, record, rollbackRecord);
      return record;
    });
    this.writeQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  markOpened(bookId, bookFingerprint = null) {
    const operation = this.writeQueue.then(async () => {
      const rollbackRecord = this.records[bookId] ?? null;
      const previous = this.get(bookId, bookFingerprint) ?? {};
      const furthest = furthestPosition(previous);
      const record = {
        cfi: previous.cfi ?? null,
        percentage: previous.percentage ?? 0,
        furthestCfi: furthest.cfi,
        furthestPercentage: furthest.percentage,
        completed: Boolean(previous.completed),
        updatedAt: previous.updatedAt ?? null,
        lastOpenedAt: new Date().toISOString(),
        bookFingerprint: bookFingerprint ?? previous.bookFingerprint ?? null,
        positionVersion: Number.isSafeInteger(previous.positionVersion) ? previous.positionVersion : 0,
        clientRevisions: previous.clientRevisions ?? {}
      };
      await this.commit(bookId, record, rollbackRecord);
      return record;
    });
    this.writeQueue = operation.then(() => undefined, () => undefined);
    return operation;
  }

  async persist() {
    const temporary = `${this.filename}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(this.records, null, 2)}\n`, 'utf8');
    await rename(temporary, this.filename);
  }
}
