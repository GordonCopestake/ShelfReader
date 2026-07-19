import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import { inspectEpub } from '../src/epub-metadata.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY4AAAAASUVORK5CYII=', 'base64');

async function writeFixture(filename, version) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`);
  const coverMetadata = version === 2 ? '<meta name="cover" content="cover-art"/>' : '';
  const coverProperty = version === 3 ? ' properties="cover-image"' : '';
  zip.file('OPS/book.opf', `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="${version}.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Metadata Title</dc:title><dc:creator>Example Author</dc:creator><dc:identifier>9780000000002</dc:identifier><dc:language>en</dc:language>${coverMetadata}</metadata><manifest><item id="cover-art" href="images/cover.png" media-type="image/png"${coverProperty}/></manifest><spine/></package>`);
  zip.file('OPS/images/cover.png', PNG);
  await writeFile(filename, await zip.generateAsync({ type: 'nodebuffer' }));
}

for (const version of [2, 3]) {
  test(`inspectEpub extracts EPUB ${version} metadata and its embedded cover`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'shelf-epub-metadata-'));
    try {
      const filename = path.join(root, `book-${version}.epub`);
      await writeFixture(filename, version);
      const result = await inspectEpub(filename);
      assert.equal(result.title, 'Metadata Title');
      assert.deepEqual(result.creators, ['Example Author']);
      assert.deepEqual(result.identifiers, ['9780000000002']);
      assert.equal(result.language, 'en');
      assert.equal(result.embeddedCover.mediaType, 'image/png');
      assert.deepEqual(result.embeddedCover.bytes, PNG);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('inspectEpub rejects files that are not EPUB containers', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'shelf-epub-invalid-'));
  try {
    const filename = path.join(root, 'invalid.epub');
    await writeFile(filename, 'not a zip');
    await assert.rejects(inspectEpub(filename));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
