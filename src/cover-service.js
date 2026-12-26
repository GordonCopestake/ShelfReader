export class CoverService {
  constructor({ store, provider, lookupEnabled = true }) {
    this.store = store;
    this.provider = provider;
    this.lookupEnabled = lookupEnabled;
    this.resolutions = new Map();
    this.downloads = new Map();
  }

  async syncLibrary(books) {
    await this.store.syncBooks(books);
  }

  publicCover(book) {
    const cover = this.store.cover(book.id, this.lookupEnabled);
    return {
      mode: cover.mode,
      status: cover.status,
      source: cover.source,
      url: cover.asset ? `/api/covers/${cover.asset}` : null
    };
  }

  async candidates(book, query = '', force = false) {
    let candidates = !query && !force ? this.store.cachedCandidates(book.id) : null;
    if (!candidates) {
      if (!this.lookupEnabled) return this.withEmbedded(book, []);
      candidates = await this.provider.search(book, query);
      await this.store.setCandidates(book.id, candidates);
    }
    if (!this.lookupEnabled) {
      candidates = candidates.filter((candidate) => candidate.asset && this.store.asset(candidate.asset));
    }
    return this.withEmbedded(book, candidates);
  }

  withEmbedded(book, candidates) {
    const embeddedAsset = this.store.record(book.id)?.embeddedAsset;
    const embedded = embeddedAsset ? [{
      id: 'embedded',
      title: 'Cover from EPUB',
      authors: book.creators || [],
      year: null,
      score: 101,
      sourceUrl: null,
      imageUrl: `/api/covers/${embeddedAsset}`
    }] : [];
    return [...embedded, ...candidates.map((candidate) => ({
      ...candidate,
      imageUrl: `/api/books/${book.id}/cover/candidates/${candidate.id}/image`
    }))];
  }

  async resolve(book) {
    const current = this.publicCover(book);
    if (current.status !== 'unresolved') return current;
    if (this.resolutions.has(book.id)) return this.resolutions.get(book.id);
    const operation = this.resolveUncached(book).finally(() => this.resolutions.delete(book.id));
    this.resolutions.set(book.id, operation);
    return operation;
  }

  async resolveUncached(book) {
    const candidates = await this.candidates(book);
    const online = candidates.filter((candidate) => candidate.id !== 'embedded');
    const threshold = book.creators?.length ? 75 : 60;
    const best = online.find((candidate) => candidate.score >= threshold);
    if (!best) {
      await this.store.setNoResult(book.id);
      return this.publicCover(book);
    }
    const asset = await this.candidateAsset(book, best.id);
    await this.store.setAutomaticAsset(book.id, asset.hash);
    return this.publicCover(book);
  }

  async candidateAsset(book, candidateId) {
    const candidate = this.store.record(book.id)?.candidates?.find((item) => item.id === String(candidateId));
    if (!candidate) throw new Error('Cover candidate is no longer available');
    if (candidate.asset) {
      const cached = this.store.asset(candidate.asset);
      if (cached) return cached;
    }
    if (!this.lookupEnabled) throw new Error('Cover candidate is no longer available');
    const key = `${book.id}:${candidateId}`;
    if (this.downloads.has(key)) return this.downloads.get(key);
    const operation = (async () => {
      const bytes = await this.provider.download(candidateId);
      const hash = await this.store.importImage(bytes, { name: 'open-library', id: String(candidateId) });
      await this.store.setCandidateAsset(book.id, candidateId, hash);
      return this.store.asset(hash);
    })().finally(() => this.downloads.delete(key));
    this.downloads.set(key, operation);
    return operation;
  }

  async select(book, candidateId) {
    if (candidateId === 'embedded') {
      if (!this.store.record(book.id)?.embeddedAsset) throw new Error('This EPUB has no embedded cover');
      await this.store.setMode(book.id, 'automatic');
      return this.publicCover(book);
    }
    const asset = await this.candidateAsset(book, candidateId);
    await this.store.setMode(book.id, 'selected', asset.hash);
    return this.publicCover(book);
  }

  async remove(book) {
    await this.store.setMode(book.id, 'none');
    return this.publicCover(book);
  }

  async restoreAutomatic(book) {
    await this.store.setMode(book.id, 'automatic');
    return this.publicCover(book);
  }
}
