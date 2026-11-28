(() => {
  const reader = globalThis.arabicReader;
  if (reader.CloudWork) return;
  const limit = 5000;
  const length = text => [...text].length;
  const canSend = record => record.state === 'original' && !['starting', 'downloading', 'checking'].includes(record.reason);

  // Keep every separator. Hard splits are by Unicode code point, never UTF-16 unit.
  function split(text) {
    if (length(text) <= limit) return [text];
    const pieces = [];
    let pending = '', used = 0;
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(text)) {
      const points = [...segment];
      if (used && used + points.length > limit) { pieces.push(pending); pending = ''; used = 0; }
      let i = 0;
      for (; i + limit <= points.length; i += limit) pieces.push(points.slice(i, i + limit).join(''));
      pending += points.slice(i).join('');
      used += points.length - i;
    }
    if (pending) pieces.push(pending);
    return pieces;
  }

  class CloudWork {
    constructor(session) {
      this.session = session;
      this.near = new Set();
      this.far = new Set();
      this.pieces = new WeakMap();
      this.cache = new Map();
      this.epoch = 0;
      this.allowed = false;
      this.declined = false;
      this.error = null;
    }

    grant() {
      this.allowed = true;
      this.declined = false;
      this.error = null;
      for (const record of this.session.page.records) this.offer(record);
    }

    revoke() {
      this.epoch++;
      this.allowed = false;
      this.error = null;
      this.near.clear();
      this.far.clear();
      this.cache.clear();
      this.pieces = new WeakMap();
      clearTimeout(this.timer);
      this.timer = null;
    }

    offer(record) {
      if (!this.allowed || !canSend(record) || !this.session.page.records.has(record)) return;
      const visible = reader.inViewport(record.node);
      (visible ? this.far : this.near).delete(record);
      (visible ? this.near : this.far).add(record);
      this.schedule();
    }

    reprioritize() {
      const pending = [...this.near, ...this.far];
      this.near.clear();
      this.far.clear();
      for (const record of pending) this.offer(record);
    }

    schedule() {
      if (this.allowed && !this.busy && !this.error && !this.timer && (this.near.size || this.far.size)) {
        this.timer = setTimeout(() => this.pump(), 20);
      }
    }

    applyCached(record, pieces, cache) {
      if (record.language === 'und') {
        const detected = new Set(pieces.map(p => cache.get(p.trim())?.detected).filter(Boolean));
        if (detected.size === 1) record.language = [...detected][0];
      }
      if (record.language === 'ar') {
        record.state = 'arabic';
        this.session.page.dirty(record.block);
      } else {
        const text = pieces.map(piece => piece.trim() ? reader.withWhitespace(piece, cache.get(piece.trim()).text.trim()) : piece).join('');
        this.session.page.apply(record, text);
      }
      record.reason = null;
    }

    batch() {
      const q = new Set();
      const pending = this.near.size ? this.near : this.far;
      let source = null, used = 0, count = 0;
      for (const record of pending) {
        if (!canSend(record)) { pending.delete(record); continue; }
        if (source && record.language !== source) continue;
        if (!this.session.page.reconcile(record)) { pending.delete(record); continue; }
        if (++count > 128) break;
        source = record.language;
        if (!this.cache.has(source)) this.cache.set(source, new Map());
        const cache = this.cache.get(source);
        if (!this.pieces.has(record)) this.pieces.set(record, split(record.text));
        const pieces = this.pieces.get(record);
        const missing = pieces.map(piece => piece.trim()).filter(text => text && !cache.has(text));
        if (!missing.length) {
          this.applyCached(record, pieces, cache);
          pending.delete(record);
          continue;
        }
        for (const text of missing) {
          if (q.has(text)) continue;
          const size = length(text);
          if (q.size === 128 || used + size > limit) return { q: [...q], source };
          q.add(text);
          used += size;
        }
      }
      return { q: [...q], source };
    }

    async pump() {
      this.timer = null;
      this.busy = true;
      const epoch = this.epoch;
      try {
        const { q, source } = this.batch();
        if (!q.length) return;
        const reply = await chrome.runtime.sendMessage({ scope: 'service', action: 'batch', run: this.session.id,
          q, ...(source === 'und' ? {} : { source }) });
        if (this.epoch !== epoch) return;
        if (reply?.error) {
          if (reply.error === 'permission') this.revoke();
          this.error = reply.error;
          return;
        }
        if (reply?.results?.length !== q.length || !reply.results.every(r => typeof r?.text === 'string' && r.text.trim())) {
          this.error = 'response'; return;
        }
        q.forEach((text, i) => this.cache.get(source).set(text, reply.results[i]));
      } catch { if (this.epoch === epoch) this.error = 'network'; }
      finally { this.busy = false; this.schedule(); }
    }
  }

  Object.assign(reader, { CloudWork, canSend });
})();
