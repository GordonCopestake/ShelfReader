import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

function imageFormat(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mediaType: 'image/jpeg', extension: 'jpg' };
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return { mediaType: 'image/png', extension: 'png' };
  }
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return { mediaType: 'image/webp', extension: 'webp' };
  }
  if (bytes.length >= 6 && ['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) {
    return { mediaType: 'image/gif', extension: 'gif' };
  }
  const xmlPrefix = bytes.subarray(0, Math.min(bytes.length, 2048)).toString('utf8').replace(/^\uFEFF/, '').trimStart();
  if (/^(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(xmlPrefix)) {
    return { mediaType: 'image/svg+xml', extension: 'svg' };
  }
  throw new Error('Cover image must be JPEG, PNG, WebP, GIF, or SVG');
}

function normalizedIdentity(book) {
  const isbn = (book.identifiers || []).map((value) => String(value).replace(/[^0-9X]/gi, '')).find((value) => /^(?:\d{9}[\dX]|\d{13})$/i.test(value));
  if (isbn) return `isbn:${isbn.toUpperCase()}`;
  const normalize = (value) => String(value || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return `text:${normalize(book.title)}|${normalize(book.creators?.[0])}`;
}

function freshData() {
  return { version: 1, books: {}, assets: {} };
}

export class CoverStore {
  constructor(filename) {
    this.filename = filename;
    this.directory = path.dirname(filename);
    this.imagesDirectory = path.join(this.directory, 'covers', 'images');
    this.data = freshData();
    this.writeQueue = Promise.resolve();
  }

  async load() {
    await mkdir(this.imagesDirectory, { recursive: true });
    try {
      const parsed = JSON.parse(await readFile(this.filename, 'utf8'));
      if (!parsed || parsed.version !== 1 || typeof parsed.books !== 'object' || typeof parsed.assets !== 'object') {
        throw new Error('expected a versioned cover object');
      }
      this.data = parsed;
    } catch (error) {
      if (error.code !== 'ENOENT') {
        const backup = `${this.filename}.invalid-${Date.now()}`;
        try {
          await rename(this.filename, backup);
          console.warn(`Moved invalid cover data to ${backup}: ${error.message}`);
        } catch (backupError) {
          console.warn(`Ignoring invalid cover data in ${this.filename}: ${error.message}; backup failed: ${backupError.message}`);
        }
      }
      this.data = freshData();
    }
  }

  save() {
    const snapshot = JSON.stringify(this.data, null, 2);
    const operation = this.writeQueue.then(async () => {
      await mkdir(this.directory, { recursive: true });
      const temporary = `${this.filename}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(temporary, snapshot, { mode: 0o600 });
      await rename(temporary, this.filename);
    });
    this.writeQueue = operation.catch(() => {});
    return operation;
  }

  async importImage(bytes, source = {}) {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_IMAGE_BYTES) {
      throw new Error('Cover image has an invalid size');
    }
    const format = imageFormat(bytes);
    const hash = createHash('sha256').update(bytes).digest('hex');
    const filename = `${hash}.${format.extension}`;
    const absolute = path.join(this.imagesDirectory, filename);
    try {
      await stat(absolute);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const temporary = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(temporary, bytes, { mode: 0o600 });
      await rename(temporary, absolute);
    }
    if (!this.data.assets[hash]) {
      this.data.assets[hash] = {
        filename,
        mediaType: format.mediaType,
        bytes: bytes.length,
        source: source.name || null,
        sourceId: source.id || null,
        createdAt: new Date().toISOString()
      };
    }
    return hash;
  }

  async syncBooks(books) {
    let changed = false;
    for (const book of books) {
      const identity = normalizedIdentity(book);
      const previous = this.data.books[book.id];
      const identityChanged = previous?.identity && previous.identity !== identity;
      const fingerprintChanged = previous?.fingerprint !== book.fingerprint;
      const record = identityChanged ? { mode: 'automatic' } : { mode: 'automatic', ...previous };
      if (identityChanged || fingerprintChanged) {
        record.embeddedAsset = null;
        record.automaticAsset = identityChanged ? null : record.automaticAsset || null;
        record.candidates = null;
        record.candidatesExpireAt = null;
        record.noResultUntil = null;
      }
      record.identity = identity;
      record.fingerprint = book.fingerprint;
      if (book.embeddedCover?.bytes) {
        try {
          record.embeddedAsset = await this.importImage(book.embeddedCover.bytes, { name: 'embedded' });
        } catch (error) {
          console.warn(`Ignoring unsupported embedded cover in ${book.relativePath}: ${error.message}`);
          record.embeddedAsset = null;
        }
      }
      delete book.embeddedCover;
      this.data.books[book.id] = record;
      if (!previous || JSON.stringify(previous) !== JSON.stringify(record)) changed = true;
    }
    if (changed) await this.save();
  }

  record(bookId) {
    return this.data.books[bookId] || null;
  }

  cover(bookId, lookupEnabled = true) {
    const record = this.record(bookId);
    const mode = record?.mode || 'automatic';
    if (mode === 'none') return { mode, status: 'none', asset: null, source: null };
    const asset = mode === 'selected'
      ? record?.selectedAsset
      : record?.embeddedAsset || record?.automaticAsset;
    const source = asset ? this.data.assets[asset]?.source || null : null;
    if (asset) return { mode, status: 'ready', asset, source };
    const noResult = Date.parse(record?.noResultUntil) > Date.now();
    return { mode, status: lookupEnabled && !noResult ? 'unresolved' : 'not-found', asset: null, source: null };
  }

  asset(hash) {
    const asset = this.data.assets[hash];
    if (!asset || !/^[a-f0-9]{64}$/.test(hash)) return null;
    return { ...asset, hash, absolutePath: path.join(this.imagesDirectory, asset.filename) };
  }

  async setCandidates(bookId, candidates, ttlMs = 24 * 60 * 60 * 1000) {
    const record = this.record(bookId);
    if (!record) throw new Error('Book cover record is missing');
    record.candidates = candidates;
    record.candidatesExpireAt = new Date(Date.now() + ttlMs).toISOString();
    record.noResultUntil = null;
    await this.save();
  }

  cachedCandidates(bookId) {
    const record = this.record(bookId);
    if (!record?.candidates || Date.parse(record.candidatesExpireAt) <= Date.now()) return null;
    return record.candidates;
  }

  async setCandidateAsset(bookId, candidateId, asset) {
    const record = this.record(bookId);
    const candidate = record?.candidates?.find((item) => item.id === String(candidateId));
    if (!candidate) throw new Error('Cover candidate is no longer available');
    candidate.asset = asset;
    await this.save();
  }

  async setNoResult(bookId, ttlMs = 7 * 24 * 60 * 60 * 1000) {
    const record = this.record(bookId);
    if (!record) return;
    record.noResultUntil = new Date(Date.now() + ttlMs).toISOString();
    await this.save();
  }

  async setAutomaticAsset(bookId, asset) {
    const record = this.record(bookId);
    if (!record) throw new Error('Book cover record is missing');
    record.automaticAsset = asset;
    record.noResultUntil = null;
    await this.save();
  }

  async setMode(bookId, mode, selectedAsset = null) {
    if (!['automatic', 'selected', 'none'].includes(mode)) throw new Error('Invalid cover mode');
    const record = this.record(bookId);
    if (!record) throw new Error('Book cover record is missing');
    record.mode = mode;
    record.selectedAsset = mode === 'selected' ? selectedAsset : null;
    await this.save();
  }
}
