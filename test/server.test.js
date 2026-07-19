import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY4AAAAASUVORK5CYII=', 'base64');

async function createBook(filename) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  zip.file('book.opf', '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>API Book</dc:title><dc:creator>API Author</dc:creator></metadata><manifest><item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/></manifest><spine/></package>');
  zip.file('cover.png', PNG);
  await writeFile(filename, await zip.generateAsync({ type: 'nodebuffer' }));
}

test('API middleware returns JSON client errors without falling through to the SPA', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-server-'));
  process.env.DATA_DIR = path.join(root, 'data');
  process.env.BOOKS_DIR = path.join(root, 'books');
  await mkdir(process.env.BOOKS_DIR);
  await createBook(path.join(process.env.BOOKS_DIR, 'Book.epub'));
  const { app, createLibraryLoader } = await import('../src/server.js');
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const { port } = server.address();

  try {
    const malformed = await fetch(`http://127.0.0.1:${port}/api/books/not-a-book/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{'
    });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: 'Request body must contain valid JSON' });

    const missing = await fetch(`http://127.0.0.1:${port}/api/not-real`);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'API endpoint not found' });

    const escapedEpubLink = await fetch(`http://127.0.0.1:${port}/OEBPS/chapter.html`);
    assert.equal(escapedEpubLink.status, 404);
    assert.equal(await escapedEpubLink.text(), 'Not found');

    const appRoute = await fetch(`http://127.0.0.1:${port}/reader`);
    assert.equal(appRoute.status, 200);
    assert.match(await appRoute.text(), /<title>Shelf Reader<\/title>/);

    const libraryResponse = await fetch(`http://127.0.0.1:${port}/api/books`);
    const { books } = await libraryResponse.json();
    const [book] = books;
    assert.equal(book.title, 'API Book');
    assert.deepEqual(book.creators, ['API Author']);
    assert.equal(book.cover.source, 'embedded');
    const coverResponse = await fetch(`http://127.0.0.1:${port}${book.cover.url}`);
    assert.equal(coverResponse.status, 200);
    assert.equal(coverResponse.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await coverResponse.arrayBuffer()), PNG);
    const removeCover = await fetch(`http://127.0.0.1:${port}/api/books/${book.id}/cover`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'none' })
    });
    assert.equal((await removeCover.json()).cover.status, 'none');
    const restoreCover = await fetch(`http://127.0.0.1:${port}/api/books/${book.id}/cover`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'automatic' })
    });
    assert.equal((await restoreCover.json()).cover.source, 'embedded');
    assert.match(book.fingerprint, /^[a-f0-9]{24}$/);
    const staleSave = await fetch(`http://127.0.0.1:${port}/api/books/${book.id}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 90, bookFingerprint: 'outdated-version', baseVersion: 0 })
    });
    assert.equal(staleSave.status, 409);
    assert.deepEqual(await staleSave.json(), {
      error: 'The EPUB changed while it was open',
      progress: null
    });
    const currentSave = await fetch(`http://127.0.0.1:${port}/api/books/${book.id}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 25, bookFingerprint: book.fingerprint, baseVersion: 0 })
    });
    const currentProgress = (await currentSave.json()).progress;
    assert.equal(currentProgress.percentage, 25);
    assert.equal(currentProgress.positionVersion, 1);
    const conflictingSave = await fetch(`http://127.0.0.1:${port}/api/books/${book.id}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        percentage: 10,
        clientId: 'another-device',
        revision: 1,
        bookFingerprint: book.fingerprint,
        baseVersion: 0
      })
    });
    assert.equal(conflictingSave.status, 409);
    assert.equal((await conflictingSave.json()).progress.percentage, 25);

    let scans = 0;
    let finishScan;
    const loader = createLibraryLoader(() => {
      scans += 1;
      return new Promise((resolve) => { finishScan = resolve; });
    });
    const firstLoad = loader(true);
    const secondLoad = loader(true);
    assert.equal(scans, 1);
    finishScan([{ id: 'book' }]);
    assert.deepEqual(await firstLoad, [{ id: 'book' }]);
    assert.deepEqual(await secondLoad, [{ id: 'book' }]);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
