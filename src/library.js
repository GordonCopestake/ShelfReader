import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { inspectEpub } from './epub-metadata.js';

const MAX_SCAN_CONCURRENCY = 8;
const fingerprintCache = new Map();
const inspectionCache = new Map();

// Once the cover store owns the image, keep only lightweight catalog metadata.
export function releaseEmbeddedCovers(books) {
  for (const book of books) {
    const cached = inspectionCache.get(book.absolutePath);
    if (cached?.fingerprint === book.fingerprint && cached.catalog.embeddedCover) {
      cached.catalog = { ...cached.catalog, embeddedCover: null };
    }
  }
}

export function bookId(relativePath) {
  return createHash('sha256').update(relativePath).digest('hex').slice(0, 24);
}

export function bookFingerprint(contents) {
  return createHash('sha256').update(contents).digest('hex').slice(0, 24);
}

async function hashFile(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex').slice(0, 24);
}

function fingerprintMetadata(info) {
  return [info.size, info.mtimeMs, info.ctimeMs, info.ino].join(':');
}

async function fingerprintFile(filename, info, filesystem) {
  const metadata = fingerprintMetadata(info);
  const cached = fingerprintCache.get(filename);
  if (cached?.metadata === metadata) return cached.fingerprint;
  const fingerprint = await filesystem.fingerprint(filename);
  fingerprintCache.set(filename, { metadata, fingerprint });
  return fingerprint;
}

async function inspectFile(filename, fingerprint, filesystem) {
  const cached = inspectionCache.get(filename);
  if (cached?.fingerprint === fingerprint) return cached.catalog;
  let catalog = {};
  try {
    catalog = await filesystem.inspect(filename);
  } catch {
    // A malformed EPUB remains visible and usable through the reader's normal error handling.
  }
  inspectionCache.set(filename, { fingerprint, catalog });
  return catalog;
}

export function titleFromFilename(filename) {
  return path.basename(filename, path.extname(filename))
    .replace(/[._]+/g, ' ')
    .replace(/\s+-\s+/g, ' — ')
    .replace(/\s+/g, ' ')
    .trim() || 'Untitled';
}

export function bookStatus(progress) {
  if (progress?.completed) return 'read';
  return (progress?.percentage ?? 0) > 0 ? 'reading' : 'unread';
}

export function sortLibraryBooks(books) {
  const rank = { reading: 0, unread: 1, read: 2 };
  return [...books].sort((a, b) => {
    const statusDifference = (rank[a.status] ?? 3) - (rank[b.status] ?? 3);
    if (statusDifference) return statusDifference;
    const dateA = a.status === 'unread' ? a.modifiedAt : a.lastOpenedAt ?? a.updatedAt ?? a.modifiedAt;
    const dateB = b.status === 'unread' ? b.modifiedAt : b.lastOpenedAt ?? b.updatedAt ?? b.modifiedAt;
    const dateDifference = Date.parse(dateB) - Date.parse(dateA);
    if (Number.isFinite(dateDifference) && dateDifference) return dateDifference;
    return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  });
}

async function walk(root, output, filesystem) {
  const directories = [root];
  const epubFiles = [];
  while (directories.length) {
    const directory = directories.pop();
    let entries;
    try {
      entries = await filesystem.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT' && directory !== root) continue;
      throw error;
    }
    for (const entry of entries) {
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        directories.push(absolute);
      } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.epub') {
        epubFiles.push({ absolute, filename: entry.name });
      }
    }
  }

  let nextFile = 0;
  async function inspectFiles() {
    while (nextFile < epubFiles.length) {
      const { absolute, filename } = epubFiles[nextFile];
      nextFile += 1;
      const relativePath = path.relative(root, absolute);
      let info;
      try {
        info = await filesystem.stat(absolute);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      let fingerprint;
      try {
        fingerprint = await fingerprintFile(absolute, info, filesystem);
      } catch (error) {
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      const catalog = await inspectFile(absolute, fingerprint, filesystem);
      output.push({
        id: bookId(relativePath),
        title: catalog.title || titleFromFilename(filename),
        creators: Array.isArray(catalog.creators) ? catalog.creators : [],
        identifiers: Array.isArray(catalog.identifiers) ? catalog.identifiers : [],
        language: catalog.language || null,
        embeddedCover: catalog.embeddedCover || null,
        filename,
        relativePath,
        absolutePath: absolute,
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
        fingerprint
      });
    }
  }
  const workers = Array.from(
    { length: Math.min(MAX_SCAN_CONCURRENCY, epubFiles.length) },
    () => inspectFiles()
  );
  await Promise.all(workers);
}

export async function scanLibrary(root, filesystem = { readdir, stat, fingerprint: hashFile, inspect: inspectEpub }) {
  const books = [];
  try {
    await walk(root, books, filesystem);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    books.length = 0;
  }
  const present = new Set(books.map((book) => book.absolutePath));
  const prefix = path.join(root, path.sep);
  for (const filename of fingerprintCache.keys()) {
    if (filename.startsWith(prefix) && !present.has(filename)) {
      fingerprintCache.delete(filename);
      inspectionCache.delete(filename);
    }
  }
  return books.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
}
