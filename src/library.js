import { createHash } from 'node:crypto';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';

export function bookId(relativePath) {
  return createHash('sha256').update(relativePath).digest('hex').slice(0, 24);
}

export function titleFromFilename(filename) {
  return path.basename(filename, path.extname(filename))
    .replace(/[._]+/g, ' ')
    .replace(/\s+-\s+/g, ' — ')
    .replace(/\s+/g, ' ')
    .trim();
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

async function walk(directory, root, output) {
  const entries = await readdir(directory, { withFileTypes: true });
  await Promise.all(entries.map(async (entry) => {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(absolute, root, output);
    } else if (entry.isFile() && path.extname(entry.name).toLowerCase() === '.epub') {
      const relativePath = path.relative(root, absolute);
      const info = await stat(absolute);
      output.push({
        id: bookId(relativePath),
        title: titleFromFilename(entry.name),
        filename: entry.name,
        relativePath,
        absolutePath: absolute,
        size: info.size,
        modifiedAt: info.mtime.toISOString()
      });
    }
  }));
}

export async function scanLibrary(root) {
  const books = [];
  try {
    await walk(root, root, books);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return books.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
}
