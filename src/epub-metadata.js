import path from 'node:path';
import yauzl from 'yauzl';
import { XMLParser } from 'fast-xml-parser';

const MAX_ENTRIES = 20_000;
const MAX_XML_BYTES = 1024 * 1024;
const MAX_COVER_BYTES = 12 * 1024 * 1024;

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  processEntities: false,
  trimValues: true
});

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function textValue(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object' && typeof value['#text'] === 'string') return value['#text'].trim();
  return '';
}

function safeZipPath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.startsWith('/')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(value.split('#', 1)[0].split('?', 1)[0]);
  } catch {
    return null;
  }
  const normalized = path.posix.normalize(decoded);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) return null;
  return normalized;
}

function openZip(filename) {
  return new Promise((resolve, reject) => {
    yauzl.open(filename, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (error, zipfile) => {
      if (error) reject(error);
      else resolve(zipfile);
    });
  });
}

function listEntries(zipfile) {
  return new Promise((resolve, reject) => {
    const entries = new Map();
    let count = 0;
    const fail = (error) => reject(error);
    zipfile.once('error', fail);
    zipfile.on('entry', (entry) => {
      count += 1;
      if (count > MAX_ENTRIES) {
        reject(new Error('EPUB contains too many files'));
        return;
      }
      const name = safeZipPath(entry.fileName);
      if (name && !entry.fileName.endsWith('/') && !entries.has(name)) entries.set(name, entry);
      zipfile.readEntry();
    });
    zipfile.once('end', () => {
      zipfile.removeListener('error', fail);
      resolve(entries);
    });
    zipfile.readEntry();
  });
}

function readEntry(zipfile, entry, maximumBytes) {
  if (!entry) throw new Error('Required EPUB file is missing');
  if (entry.uncompressedSize > maximumBytes) throw new Error('EPUB resource is too large');
  return new Promise((resolve, reject) => {
    zipfile.openReadStream(entry, (error, stream) => {
      if (error) return reject(error);
      const chunks = [];
      let length = 0;
      stream.on('data', (chunk) => {
        length += chunk.length;
        if (length > maximumBytes) stream.destroy(new Error('EPUB resource is too large'));
        else chunks.push(chunk);
      });
      stream.once('error', reject);
      stream.once('end', () => resolve(Buffer.concat(chunks)));
    });
  });
}

function resolvePackagePath(packagePath, href) {
  if (typeof href !== 'string' || !href || href.includes('\\') || href.startsWith('/')) return null;
  let decoded;
  try {
    decoded = decodeURIComponent(href.split('#', 1)[0].split('?', 1)[0]);
  } catch {
    return null;
  }
  return safeZipPath(path.posix.join(path.posix.dirname(packagePath), decoded));
}

function coverManifestItem(packageDocument) {
  const manifestItems = asArray(packageDocument?.manifest?.item);
  const epub3Cover = manifestItems.find((item) => String(item?.['@_properties'] || '').split(/\s+/).includes('cover-image'));
  if (epub3Cover) return epub3Cover;

  const coverMeta = asArray(packageDocument?.metadata?.meta).find((item) => (
    String(item?.['@_name'] || '').toLowerCase() === 'cover' && item?.['@_content']
  ));
  if (coverMeta) {
    const epub2Cover = manifestItems.find((item) => item?.['@_id'] === coverMeta['@_content']);
    if (epub2Cover) return epub2Cover;
  }

  return manifestItems.find((item) => {
    const mediaType = String(item?.['@_media-type'] || '').toLowerCase();
    const hint = `${item?.['@_id'] || ''} ${item?.['@_href'] || ''}`.toLowerCase();
    return mediaType.startsWith('image/') && /(^|[^a-z])cover([^a-z]|$)/.test(hint);
  });
}

export async function inspectEpub(filename) {
  const zipfile = await openZip(filename);
  try {
    const entries = await listEntries(zipfile);
    const containerEntry = entries.get('META-INF/container.xml');
    const containerXml = (await readEntry(zipfile, containerEntry, MAX_XML_BYTES)).toString('utf8');
    const container = parser.parse(containerXml)?.container;
    const rootfile = asArray(container?.rootfiles?.rootfile).find((item) => item?.['@_full-path']);
    const packagePath = safeZipPath(rootfile?.['@_full-path']);
    if (!packagePath) throw new Error('EPUB package path is invalid');

    const packageXml = (await readEntry(zipfile, entries.get(packagePath), MAX_XML_BYTES)).toString('utf8');
    const packageDocument = parser.parse(packageXml)?.package;
    if (!packageDocument) throw new Error('EPUB package metadata is invalid');
    const metadata = packageDocument.metadata || {};
    const title = asArray(metadata.title).map(textValue).find(Boolean) || null;
    const creators = asArray(metadata.creator).map(textValue).filter(Boolean);
    const identifiers = asArray(metadata.identifier).map(textValue).filter(Boolean);
    const languages = asArray(metadata.language).map(textValue).filter(Boolean);
    const coverItem = coverManifestItem(packageDocument);
    const coverPath = resolvePackagePath(packagePath, coverItem?.['@_href']);
    let embeddedCover = null;
    if (coverPath && entries.has(coverPath)) {
      embeddedCover = {
        bytes: await readEntry(zipfile, entries.get(coverPath), MAX_COVER_BYTES),
        mediaType: String(coverItem?.['@_media-type'] || '').toLowerCase(),
        entryName: coverPath
      };
    }

    return {
      title,
      creators,
      identifiers,
      language: languages[0] || null,
      embeddedCover
    };
  } finally {
    zipfile.close();
  }
}
