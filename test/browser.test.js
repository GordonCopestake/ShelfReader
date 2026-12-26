import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';
import puppeteer from 'puppeteer-core';

const COVER_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlY4AAAAASUVORK5CYII=', 'base64');

async function chromiumPath() {
  const candidates = [process.env.CHROMIUM_PATH, '/snap/bin/chromium', '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean);
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next known browser path.
    }
  }
  return null;
}

async function createFixture(filename) {
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
    <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
      <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
    </container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
        <dc:identifier id="book-id">shelf-reader-browser-test</dc:identifier>
        <dc:title>Browser Test Book</dc:title>
        <dc:language>en</dc:language>
      </metadata>
      <manifest>
        <item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>
        <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
        <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
        <item id="second" href="second.xhtml" media-type="application/xhtml+xml"/>
      </manifest>
      <spine><itemref idref="chapter"/><itemref idref="second"/></spine>
    </package>`);
  zip.file('OEBPS/cover.png', COVER_PNG);
  zip.file('OEBPS/nav.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
      <head><title>Contents</title></head>
      <body><nav epub:type="toc"><ol>
        <li><a href="chapter.xhtml">Chapter One</a></li>
        <li><a href="second.xhtml">Chapter Two</a></li>
      </ol></nav></body>
    </html>`);
  const paragraphs = Array.from({ length: 240 }, (_, index) => `<p>Paragraph ${index + 1}. This deterministic text fills several rendered pages for navigation testing.</p>`).join('');
  zip.file('OEBPS/chapter.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml">
      <head><title>Chapter</title><style>p { color: #000; font-size: 16px; }</style></head>
      <body><h1>Interaction Test</h1><p><a id="chapter-link" href="second.xhtml">Open chapter two</a></p>${paragraphs}</body>
    </html>`);
  zip.file('OEBPS/second.xhtml', `<?xml version="1.0" encoding="UTF-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml">
      <head><title>Second Chapter</title></head>
      <body><h1>Second Chapter</h1><p>The internal EPUB link stayed inside the reader.</p></body>
    </html>`);
  await writeFile(filename, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

async function waitForProgress(baseUrl, bookId, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/api/books/${bookId}/progress`);
    const progress = (await response.json()).progress;
    if (predicate(progress)) return progress;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Timed out waiting for reading progress');
}

async function dispatchGestureLayerTouch(page, { startX, endX, y }) {
  await page.$eval('#reader-gesture-layer', (target, { startX: fromX, endX: toX, y: clientY }) => {
    const touch = (x) => new Touch({ identifier: 2, target, clientX: x, clientY, pageX: x, pageY: clientY });
    const start = touch(fromX);
    target.dispatchEvent(new TouchEvent('touchstart', {
      bubbles: true,
      cancelable: true,
      touches: [start],
      targetTouches: [start],
      changedTouches: [start]
    }));
    if (toX !== fromX) {
      const moved = touch(toX);
      target.dispatchEvent(new TouchEvent('touchmove', {
        bubbles: true,
        cancelable: true,
        touches: [moved],
        targetTouches: [moved],
        changedTouches: [moved]
      }));
    }
    const end = touch(toX);
    target.dispatchEvent(new TouchEvent('touchend', {
      bubbles: true,
      cancelable: true,
      touches: [],
      targetTouches: [],
      changedTouches: [end]
    }));
  }, { startX, endX, y });
}

test('real EPUB pages support interaction, preferences, and furthest-position recovery', { timeout: 45_000 }, async (t) => {
  const executablePath = await chromiumPath();
  if (!executablePath) {
    if (process.env.REQUIRE_BROWSER_TESTS === '1') assert.fail('Chromium is required for stabilization tests');
    return t.skip('Chromium is not installed');
  }

  const root = await mkdtemp(path.join(tmpdir(), 'shelf-browser-'));
  const booksDirectory = path.join(root, 'books');
  const dataDirectory = path.join(root, 'data');
  await mkdir(booksDirectory);
  await createFixture(path.join(booksDirectory, 'Browser_Test.epub'));
  const timestamp = new Date('2026-01-01T00:00:00Z');
  const filename = path.join(booksDirectory, 'Browser_Test.epub');
  await utimes(filename, timestamp, timestamp);
  process.env.COVER_LOOKUP = 'off';
  process.env.BOOKS_DIR = booksDirectory;
  process.env.DATA_DIR = dataDirectory;
  const { app } = await import(`../src/server.js?browser=${Date.now()}`);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    userDataDir: path.join(root, 'chromium')
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    const escapedNavigationRequests = [];
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.url().includes('/OEBPS/')) escapedNavigationRequests.push(request.url());
    });
    await page.goto(baseUrl, { waitUntil: 'networkidle0' });
    const original = (await (await fetch(`${baseUrl}/api/books`)).json()).books[0];
    const bookId = original.id;
    await page.waitForFunction(() => document.querySelector('.book-cover-image')?.naturalWidth > 0);
    await page.click('.book-menu-button');
    await page.click('[data-cover-action="remove"]');
    await page.waitForFunction(() => document.querySelector('.book-cover-image')?.hidden && !document.querySelector('.book-initials')?.hidden);
    assert.equal(await page.evaluate(() => location.hash), '');
    await page.click('.book-menu-button');
    await page.click('[data-cover-action="automatic"]');
    await page.waitForFunction(() => document.querySelector('.book-cover-image')?.naturalWidth > 0 && !document.querySelector('.book-cover-image')?.hidden);
    await page.click('.book-open');
    await page.waitForSelector('#viewer iframe');
    await page.waitForFunction(() => document.querySelector('#reader-loading')?.classList.contains('hidden'));
    const first = await waitForProgress(baseUrl, bookId, (progress) => Boolean(progress?.cfi));

    const frameBox = await (await page.$('#viewer')).boundingBox();
    let contentFrame = await (await page.$('#viewer iframe')).contentFrame();
    const chapterLink = await contentFrame.$('#chapter-link');
    const chapterLinkBox = await chapterLink.boundingBox();
    await chapterLink.evaluate((link) => { link.onclick = null; });
    await dispatchGestureLayerTouch(page, {
      startX: chapterLinkBox.x + (chapterLinkBox.width / 2),
      endX: chapterLinkBox.x + (chapterLinkBox.width / 2),
      y: chapterLinkBox.y + (chapterLinkBox.height / 2)
    });
    await page.waitForFunction(() => document.querySelector('#viewer iframe')?.contentDocument?.querySelector('h1')?.textContent === 'Second Chapter');
    assert.equal(escapedNavigationRequests.length, 0);
    assert.equal(page.frames().length, 2);

    await page.click('#contents-button');
    await page.waitForFunction(() => document.querySelector('#contents-panel')?.classList.contains('open'));
    await new Promise((resolve) => setTimeout(resolve, 250));
    await page.click('#contents-list button:first-child');
    await page.waitForFunction(() => document.querySelector('#viewer iframe')?.contentDocument?.querySelector('h1')?.textContent === 'Interaction Test');
    contentFrame = await (await page.$('#viewer iframe')).contentFrame();
    await contentFrame.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y) ?? document.body;
      target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y }));
    }, { x: frameBox.width - 16, y: frameBox.height / 2 });
    const afterClick = await waitForProgress(baseUrl, bookId, (progress) => progress?.cfi && progress.cfi !== first.cfi);

    await dispatchGestureLayerTouch(page, {
      startX: frameBox.x + frameBox.width - 8,
      endX: frameBox.x + frameBox.width - 8,
      y: frameBox.y + (frameBox.height / 2)
    });
    const afterTap = await waitForProgress(baseUrl, bookId, (progress) => progress?.cfi && progress.cfi !== afterClick.cfi);

    await dispatchGestureLayerTouch(page, {
      startX: frameBox.x + frameBox.width - 35,
      endX: frameBox.x + 45,
      y: frameBox.y + (frameBox.height / 2)
    });
    const afterSwipe = await waitForProgress(baseUrl, bookId, (progress) => progress?.cfi && progress.cfi !== afterTap.cfi);

    await page.click('#settings-button');
    await page.waitForFunction(() => document.querySelector('#settings-panel')?.classList.contains('open'));
    await new Promise((resolve) => setTimeout(resolve, 250));
    await page.click('[data-theme="dark"]');
    const darkColors = await contentFrame.evaluate(() => ({
      background: getComputedStyle(document.body).backgroundColor,
      text: getComputedStyle(document.querySelector('p')).color
    }));
    assert.deepEqual(darkColors, { background: 'rgb(34, 33, 31)', text: 'rgb(231, 224, 212)' });
    await page.click('[data-theme="paper"]');
    const paperColors = await contentFrame.evaluate(() => ({
      background: getComputedStyle(document.body).backgroundColor,
      text: getComputedStyle(document.querySelector('p')).color
    }));
    assert.deepEqual(paperColors, { background: 'rgb(251, 248, 241)', text: 'rgb(37, 35, 31)' });
    for (let index = 0; index < 20; index += 1) await page.click('#increase-font-size');
    assert.equal(await page.$eval('#font-size-value', (element) => element.value || element.textContent), '250%');
    await page.click('#close-settings');

    const furthestBeforeRewind = await waitForProgress(baseUrl, bookId, (progress) => (
      progress?.furthestCfi
      && progress.furthestPercentage >= afterSwipe.percentage - 0.1
    ));
    await page.click('#contents-button');
    await page.waitForFunction(() => document.querySelector('#contents-panel')?.classList.contains('open'));
    await new Promise((resolve) => setTimeout(resolve, 250));
    await page.click('#contents-list button:first-child');
    const rewound = await waitForProgress(baseUrl, bookId, (progress) => (
      progress?.cfi
      && progress.cfi !== afterSwipe.cfi
      && progress.furthestCfi === furthestBeforeRewind.furthestCfi
      && progress.percentage < progress.furthestPercentage
    ));
    assert.equal(rewound.furthestCfi, furthestBeforeRewind.furthestCfi);

    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('#viewer iframe');
    await page.waitForFunction(() => document.querySelector('#reader-loading')?.classList.contains('hidden'));
    await page.waitForFunction(() => !document.querySelector('#furthest-prompt')?.hidden);
    assert.match(await page.$eval('#furthest-prompt-message', (element) => element.textContent), /previously reached \d+%/);
    await page.click('#jump-to-furthest');
    const restored = await waitForProgress(baseUrl, bookId, (progress) => (
      progress?.cfi
      && progress.cfi !== rewound.cfi
      && progress.percentage >= progress.furthestPercentage - 0.2
    ));
    assert.equal(restored.furthestCfi, furthestBeforeRewind.furthestCfi);
    assert.equal(await page.$eval('#furthest-prompt', (element) => element.hidden), true);

    await page.click('#back-button');
    await page.waitForSelector('.book-open', { visible: true });
    await writeFile(filename, 'damaged EPUB');
    await utimes(filename, timestamp, timestamp);
    const replacement = (await (await fetch(`${baseUrl}/api/books?refresh=1`)).json()).books[0];
    assert.equal(replacement.modifiedAt, original.modifiedAt);
    assert.notEqual(replacement.fingerprint, original.fingerprint);
    await page.reload({ waitUntil: 'networkidle0' });
    const download = page.waitForRequest((request) => request.url().includes('/file?v='), { timeout: 5000 });
    await page.click('.book-open');
    assert.equal(new URL((await download).url()).searchParams.get('v'), replacement.fingerprint);
    await page.waitForFunction(() => document.querySelector('#reader-spinner').hidden, { timeout: 5000 });
    assert.match(await page.$eval('#reader-loading-message', (el) => el.textContent), /Unable to open this EPUB/);
    await page.click('#back-button');
    await page.waitForSelector('.book-open', { visible: true });
  } finally {
    await browser.close();
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
