import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import puppeteer from 'puppeteer-core';

async function chromiumPath() {
  for (const candidate of ['/snap/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome']) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next executable.
    }
  }
  return null;
}

async function createFixture(filename) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
    <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
      <rootfiles><rootfile full-path="EPUB/book.opf" media-type="application/oebps-package+xml"/></rootfiles>
    </container>`);
  zip.file('EPUB/book.opf', `<?xml version="1.0" encoding="UTF-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:identifier id="id">standalone-test-book</dc:identifier>
        <dc:title>Standalone Test Book</dc:title>
        <dc:creator>Local Author</dc:creator>
        <dc:language>en</dc:language>
      </metadata>
      <manifest>
        <item id="cover" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/>
        <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
        <item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>
        <item id="two" href="two.xhtml" media-type="application/xhtml+xml"/>
      </manifest>
      <spine><itemref idref="one"/><itemref idref="two"/></spine>
    </package>`);
  zip.file('EPUB/cover.svg', `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="#8f412e"/><text x="30" y="100" fill="white" font-size="36">Standalone</text></svg>`);
  zip.file('EPUB/nav.xhtml', `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="one.xhtml">One</a></li><li><a href="two.xhtml">Two</a></li></ol></nav></body></html>`);
  const paragraphs = Array.from({ length: 180 }, (_, index) => `<p>Page filling paragraph ${index + 1}. Local and private EPUB reading.</p>`).join('');
  zip.file('EPUB/one.xhtml', `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter One</h1><p><a id="internal-link" href="two.xhtml">Chapter Two</a></p>${paragraphs}</body></html>`);
  zip.file('EPUB/two.xhtml', `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><h1>Chapter Two</h1><p>Internal navigation remained in the reader.</p></body></html>`);
  await writeFile(filename, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

async function dispatchTouch(page, startX, endX, y) {
  await page.$eval('#reader-gesture-layer', (target, values) => {
    const makeTouch = x => new Touch({ identifier: 7, target, clientX: x, clientY: values.y, pageX: x, pageY: values.y });
    const start = makeTouch(values.startX);
    target.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [start], changedTouches: [start] }));
    if (values.endX !== values.startX) {
      const move = makeTouch(values.endX);
      target.dispatchEvent(new TouchEvent('touchmove', { bubbles: true, cancelable: true, touches: [move], changedTouches: [move] }));
    }
    const end = makeTouch(values.endX);
    target.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], changedTouches: [end] }));
  }, { startX, endX, y });
}

test('standalone reader imports, reads, navigates and persists locally', { timeout: 60_000 }, async t => {
  const executablePath = await chromiumPath();
  if (!executablePath) return t.skip('Chromium is not installed');
  const temporary = await mkdtemp(path.join(process.cwd(), '.standalone-reader-test-'));
  const fixture = path.join(temporary, 'fixture.epub');
  await createFixture(fixture);
  const html = await readFile(new URL('../standalone-reader.html', import.meta.url));
  const server = createServer((request, response) => {
    response.setHeader('Cache-Control', 'public, max-age=31536000');
    if (request.url === '/standalone-reader.html') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(html);
    } else {
      response.statusCode = 404;
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    userDataDir: path.join(temporary, 'profile')
  });
  try {
    const page = await browser.newPage();
    await page.setRequestInterception(true);
    const jszip = await readFile(new URL('../public/vendor/jszip/jszip.min.js', import.meta.url));
    const epub = await readFile(new URL('../public/vendor/epubjs/epub.min.js', import.meta.url));
    page.on('request', request => {
      if (request.url().includes('/jszip@3.10.1/')) request.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: jszip });
      else if (request.url().includes('/epubjs@0.3.93/')) request.respond({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: epub });
      else request.continue();
    });
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/standalone-reader.html`, { waitUntil: 'networkidle0' });
    await page.click('#add-book-button');
    const chooserPromise = page.waitForFileChooser();
    await page.click('#choose-file-button');
    const chooser = await chooserPromise;
    await chooser.accept([fixture]);
    try {
      await page.waitForSelector('.book-card', { timeout: 12_000 });
    } catch (error) {
      const diagnostic = await page.evaluate(() => ({
        dialogStatus: document.querySelector('#dialog-status')?.textContent,
        warning: document.querySelector('#dependency-warning')?.textContent,
        hash: location.hash,
        file: document.querySelector('#file-input')?.files?.[0] && {
          name: document.querySelector('#file-input').files[0].name,
          size: document.querySelector('#file-input').files[0].size,
          type: document.querySelector('#file-input').files[0].type
        }
      }));
      throw new Error(`${error.message}\n${JSON.stringify({ diagnostic, errors })}`);
    }
    assert.equal(await page.$eval('.book-title', element => element.textContent), 'Standalone Test Book');
    if (await page.$eval('#reader-view', element => element.hidden)) await page.click('.book-open');
    await page.waitForSelector('#viewer iframe');
    await page.waitForFunction(() => document.querySelector('#reader-loading')?.hidden);
    const initialCfi = await page.evaluate(() => document.querySelector('#viewer iframe')?.contentDocument?.body?.textContent);
    assert.match(initialCfi, /Chapter One/);
    const contentFrame = await (await page.$('#viewer iframe')).contentFrame();
    const internalLinkBox = await (await contentFrame.$('#internal-link')).boundingBox();
    await dispatchTouch(page, internalLinkBox.x + internalLinkBox.width / 2, internalLinkBox.x + internalLinkBox.width / 2, internalLinkBox.y + internalLinkBox.height / 2);
    await page.waitForFunction(() => document.querySelector('#viewer iframe')?.contentDocument?.querySelector('h1')?.textContent === 'Chapter Two');
    await page.click('#contents-button');
    await new Promise(resolve => setTimeout(resolve, 250));
    await page.click('#contents-list button:first-child');
    await page.waitForFunction(() => document.querySelector('#viewer iframe')?.contentDocument?.querySelector('h1')?.textContent === 'Chapter One');
    const box = await (await page.$('#reader-gesture-layer')).boundingBox();
    await dispatchTouch(page, box.x + box.width - 12, box.x + box.width - 12, box.y + box.height / 2);
    await page.waitForFunction(() => document.querySelector('#location-label')?.textContent !== '0%');
    await new Promise(resolve => setTimeout(resolve, 700));
    const storedBeforeReload = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('shelf-reader-local');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return new Promise((resolve, reject) => {
        const request = db.transaction('progress').objectStore('progress').getAll();
        request.onsuccess = () => resolve(request.result[0]);
        request.onerror = () => reject(request.error);
      });
    });
    assert.ok(storedBeforeReload.cfi);
    await page.click('#contents-button');
    await new Promise(resolve => setTimeout(resolve, 250));
    await page.click('#contents-list button:nth-child(2)');
    await page.waitForFunction(() => document.querySelector('#viewer iframe')?.contentDocument?.querySelector('h1')?.textContent === 'Chapter Two');
    await page.click('#settings-button');
    await new Promise(resolve => setTimeout(resolve, 250));
    await page.click('[data-theme="dark"]');
    assert.equal(await page.$eval('#viewer iframe', frame => getComputedStyle(frame.contentDocument.body).backgroundColor), 'rgb(23, 23, 21)');
    for (let index = 0; index < 20; index += 1) await page.click('#increase-font');
    assert.equal(await page.$eval('#font-size-value', element => element.textContent), '250%');
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('.book-card');
    if (await page.$eval('#reader-view', element => element.hidden)) await page.click('.book-open');
    await page.waitForSelector('#viewer iframe');
    await page.waitForFunction(() => document.querySelector('#reader-loading')?.hidden);
    assert.notEqual(await page.$eval('#location-label', element => element.textContent), '0%');
    assert.equal(await page.$eval('#font-size-value', element => element.textContent), '250%');
    await page.setViewport({ width: 1280, height: 800, isMobile: false, hasTouch: false });
    await page.click('#contents-button');
    await new Promise(resolve => setTimeout(resolve, 250));
    await page.click('#contents-list button:first-child');
    await page.waitForFunction(() => document.querySelector('#viewer iframe')?.contentDocument?.querySelector('h1')?.textContent === 'Chapter One');
    const beforeDesktopTap = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('shelf-reader-local');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return new Promise((resolve, reject) => {
        const request = db.transaction('progress').objectStore('progress').getAll();
        request.onsuccess = () => resolve(request.result[0]?.cfi);
        request.onerror = () => reject(request.error);
      });
    });
    const iframe = await page.$('#viewer iframe');
    const iframeBox = await iframe.boundingBox();
    await page.mouse.click(iframeBox.x + iframeBox.width - 20, iframeBox.y + iframeBox.height / 2);
    await page.waitForFunction(async value => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('shelf-reader-local');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const cfi = await new Promise((resolve, reject) => {
        const request = db.transaction('progress').objectStore('progress').getAll();
        request.onsuccess = () => resolve(request.result[0]?.cfi);
        request.onerror = () => reject(request.error);
      });
      return Boolean(cfi && cfi !== value);
    }, {}, beforeDesktopTap);
    assert.deepEqual(errors, []);

    await page.goto(new URL('../standalone-reader.html', import.meta.url).href, { waitUntil: 'networkidle0' });
    assert.equal(await page.$eval('#dependency-warning', element => element.hidden), true);
    await page.click('#add-book-button');
    const localChooserPromise = page.waitForFileChooser();
    await page.click('#choose-file-button');
    const localChooser = await localChooserPromise;
    await localChooser.accept([fixture]);
    await page.waitForSelector('#viewer iframe');
    await page.waitForFunction(() => document.querySelector('#reader-loading')?.hidden);
    assert.equal(await page.$eval('#reader-title', element => element.textContent), 'Standalone Test Book');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    await rm(temporary, { recursive: true, force: true });
  }
});
