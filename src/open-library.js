const SEARCH_URL = 'https://openlibrary.org/search.json';
const COVERS_ORIGIN = 'https://covers.openlibrary.org';
const MAX_SEARCH_BYTES = 2 * 1024 * 1024;
const MAX_COVER_BYTES = 12 * 1024 * 1024;
const MAX_COVER_REDIRECTS = 4;

function normalize(value) {
  return String(value || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function isbnFromIdentifiers(identifiers = []) {
  return identifiers
    .map((value) => String(value).replace(/[^0-9X]/gi, '').toUpperCase())
    .find((value) => /^(?:\d{9}[\dX]|\d{13})$/.test(value)) || null;
}

export function scoreOpenLibraryResult(book, result, isbn = isbnFromIdentifiers(book.identifiers)) {
  if (isbn && (result.isbn || []).map((value) => String(value).replace(/[^0-9X]/gi, '').toUpperCase()).includes(isbn)) return 100;
  const expectedTitle = normalize(book.title);
  const actualTitle = normalize(result.title);
  let score = expectedTitle && expectedTitle === actualTitle ? 60 : 0;
  if (!score && expectedTitle && (actualTitle.includes(expectedTitle) || expectedTitle.includes(actualTitle))) score = 35;
  const expectedAuthor = normalize(book.creators?.[0]);
  const authors = (result.author_name || []).map(normalize);
  if (expectedAuthor && authors.some((author) => author === expectedAuthor)) score += 35;
  else if (expectedAuthor) {
    const surname = expectedAuthor.split(' ').at(-1);
    if (surname && authors.some((author) => author.split(' ').includes(surname))) score += 20;
  }
  return score;
}

async function limitedBody(response, maximumBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maximumBytes) throw new Error('Remote response is too large');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maximumBytes) throw new Error('Remote response is too large');
  return bytes;
}

export class OpenLibraryProvider {
  constructor({ fetchImpl = fetch, contact = '', minimumIntervalMs = 1000 } = {}) {
    this.fetch = fetchImpl;
    this.minimumIntervalMs = minimumIntervalMs;
    this.lastRequestAt = 0;
    this.queue = Promise.resolve();
    const suffix = contact ? `; ${contact}` : '';
    this.userAgent = `ShelfReader/1.0 (+https://github.com/GordonCopestake/ShelfReader${suffix})`;
  }

  scheduled(operation) {
    const run = this.queue.then(async () => {
      const wait = Math.max(0, this.lastRequestAt + this.minimumIntervalMs - Date.now());
      if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
      this.lastRequestAt = Date.now();
      return operation();
    });
    this.queue = run.catch(() => {});
    return run;
  }

  async search(book, query = '') {
    const url = new URL(SEARCH_URL);
    const isbn = query ? null : isbnFromIdentifiers(book.identifiers);
    if (query) url.searchParams.set('q', query);
    else if (isbn) url.searchParams.set('isbn', isbn);
    else {
      url.searchParams.set('title', book.title);
      if (book.creators?.[0]) url.searchParams.set('author', book.creators[0]);
    }
    url.searchParams.set('fields', 'key,title,author_name,cover_i,isbn,first_publish_year');
    url.searchParams.set('limit', '12');

    const response = await this.scheduled(() => this.fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': this.userAgent },
      signal: AbortSignal.timeout(7000)
    }));
    if (!response.ok) throw new Error(`Open Library search failed (${response.status})`);
    const payload = JSON.parse((await limitedBody(response, MAX_SEARCH_BYTES)).toString('utf8'));
    const seen = new Set();
    return (Array.isArray(payload.docs) ? payload.docs : [])
      .filter((result) => Number.isSafeInteger(result.cover_i) && result.cover_i > 0)
      .map((result) => ({
        id: String(result.cover_i),
        coverId: result.cover_i,
        title: String(result.title || book.title),
        authors: Array.isArray(result.author_name) ? result.author_name.map(String).slice(0, 3) : [],
        year: Number.isSafeInteger(result.first_publish_year) ? result.first_publish_year : null,
        score: scoreOpenLibraryResult(book, result, isbn),
        sourceUrl: result.key ? `https://openlibrary.org${result.key}` : 'https://openlibrary.org/'
      }))
      .filter((candidate) => !seen.has(candidate.id) && seen.add(candidate.id))
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
  }

  async download(candidateId, size = 'L') {
    if (!/^\d{1,12}$/.test(String(candidateId))) throw new Error('Invalid Open Library cover identifier');
    const url = new URL(`/b/id/${candidateId}-${size}.jpg`, COVERS_ORIGIN);
    url.searchParams.set('default', 'false');
    const response = await this.scheduled(() => this.fetchCover(url));
    if (!response.ok) throw new Error(`Open Library cover download failed (${response.status})`);
    const mediaType = String(response.headers.get('content-type') || '').split(';', 1)[0].toLowerCase();
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mediaType)) {
      throw new Error('Open Library returned an unsupported cover type');
    }
    return limitedBody(response, MAX_COVER_BYTES);
  }

  async fetchCover(initialUrl) {
    let url = initialUrl;
    for (let redirects = 0; redirects <= MAX_COVER_REDIRECTS; redirects += 1) {
      const response = await this.fetch(url, {
        headers: { Accept: 'image/jpeg,image/png,image/webp', 'User-Agent': this.userAgent },
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000)
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) return response;
      if (redirects === MAX_COVER_REDIRECTS) throw new Error('Open Library cover redirected too many times');
      const location = response.headers.get('location');
      if (!location) throw new Error('Open Library cover redirect is missing a destination');
      const destination = new URL(location, url);
      const trustedHost = destination.hostname === 'covers.openlibrary.org'
        || destination.hostname === 'archive.org'
        || destination.hostname.endsWith('.archive.org');
      if (destination.protocol !== 'https:' || !trustedHost) {
        throw new Error('Open Library cover redirected to an untrusted host');
      }
      url = destination;
    }
    throw new Error('Open Library cover redirected too many times');
  }
}
