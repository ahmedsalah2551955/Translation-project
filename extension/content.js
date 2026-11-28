(() => {
  const reader = globalThis.arabicReader;
  if (reader.connected) return;
  reader.connected = true;
  let session = null;

  class Session {
    constructor() {
      this.id = crypto.getRandomValues(new Uint32Array(4)).join('-');
      this.abort = new AbortController();
      this.detections = new Map();
      this.translations = new Map();
      this.near = new Set();
      this.far = new Set();
      this.working = 0;
      this.scanned = false;
      this.page = new reader.PageText(this.abort.signal, record => this.enqueue(record), () => {
        this.scanned = true;
        this.schedule();
      }, () => this.reprioritize());
      this.local = new reader.LocalPairs(this.abort.signal, lang => this.pairChanged(lang));
      this.cloud = new reader.CloudWork(this);
    }

    start() {
      this.page.start();
    }

    reprioritize() {
      if (this.scrollTimer) return;
      this.scrollTimer = setTimeout(() => {
        this.scrollTimer = null;
        const pending = [...this.near, ...this.far];
        this.near.clear();
        this.far.clear();
        for (const record of pending) if (this.page.records.has(record)) this.enqueue(record);
        this.cloud.reprioritize();
      }, 100);
    }

    enqueue(record) {
      record.state = 'queued';
      record.reason = null;
      (reader.inViewport(record.node) ? this.near : this.far).add(record);
      this.schedule();
    }

    schedule() {
      if (!this.timer && !this.abort.signal.aborted) this.timer = setTimeout(() => this.pump(), 0);
    }

    pump() {
      this.timer = null;
      while (this.working < 4) {
        const queue = this.near.size ? this.near : this.far;
        if (!queue.size || (queue === this.far && this.page.jobs.size)) break;
        const record = queue.values().next().value;
        queue.delete(record);
        if (!this.page.records.has(record)) continue;
        this.working++;
        record.state = 'working';
        this.process(record).catch(() => this.remaining(record, 'local-error')).finally(() => {
          this.working--;
          if (!this.abort.signal.aborted) {
            this.page.reconcile(record);
            this.schedule();
          }
        });
      }
    }

    async detect(sample) {
      sample = sample.slice(0, 1600);
      if (!sample) return null;
      if (!this.detections.has(sample)) {
        this.detections.set(sample, chrome.i18n.detectLanguage(sample).then(result => {
          const best = result.languages.reduce((a, b) => a.percentage > b.percentage ? a : b, { percentage: 0 });
          return result.isReliable && best.percentage >= 50 ? reader.language(best.language) : null;
        }).catch(() => null));
      }
      return this.detections.get(sample);
    }

    async identify(record) {
      const { sample, hint, shortLabel, surrounding } = this.page.context(record);
      const detected = await this.detect(sample);
      if (!this.page.current(record)) return 'und';
      if (detected && !shortLabel) return detected;
      return hint || await this.detect(surrounding()) || detected || 'und';
    }

    async process(record) {
      if (!this.page.reconcile(record)) return;
      record.language ??= await this.identify(record);
      if (!this.page.reconcile(record)) return;
      if (record.language.split('-')[0] === 'ar') {
        record.state = 'arabic';
        this.page.dirty(record.block);
        return;
      }
      if (record.language === 'und') return this.remaining(record, 'unknown');
      const pair = await this.local.get(record.language);
      if (!this.page.reconcile(record)) return;
      if (pair.state !== 'ready') return this.remaining(record, pair.state);
      const key = `${record.language}\n${record.text}`;
      if (!this.translations.has(key)) {
        this.translations.set(key, Promise.resolve(pair.handle.translate(record.text, { signal: this.abort.signal })).then(text => {
          if (typeof text !== 'string' || !text.trim()) throw new Error();
          return text;
        }).catch(error => { this.translations.delete(key); throw error; }));
      }
      this.page.apply(record, await this.translations.get(key));
    }

    remaining(record, reason) {
      if (!this.page.records.has(record)) return;
      record.state = 'original';
      record.reason = reason;
      this.cloud.offer(record);
    }

    pairChanged(lang) {
      for (const record of this.page.records) {
        if (record.language === lang && record.state === 'original') this.enqueue(record);
      }
    }

    status() {
      const counts = { translated: 0, arabic: 0, original: 0, pending: 0, fallback: 0 };
      const languages = new Set(), reasons = new Set();
      for (const record of this.page.records) {
        if (record.language) languages.add(record.language);
        if (record.reason) reasons.add(record.reason);
        if (reader.canSend(record)) counts.fallback++;
        if (Object.hasOwn(counts, record.state)) counts[record.state]++;
        else counts.pending++;
      }
      return { run: this.id, scanned: this.scanned, ...counts, languages: [...languages], reasons: [...reasons], packs: this.local.status(),
        allowed: this.cloud.allowed, declined: this.cloud.declined, error: this.cloud.error };
    }

    retry() {
      this.cloud.error = null;
      this.local.retry();
      for (const record of this.page.records) {
        if (record.state === 'original' && record.reason === 'local-error') this.enqueue(record);
        else this.cloud.offer(record);
      }
    }

    stop() {
      this.abort.abort();
      this.cloud.revoke();
      chrome.runtime.sendMessage({ scope: 'service', action: 'end', run: this.id }).catch(() => {});
      clearTimeout(this.timer);
      clearTimeout(this.scrollTimer);
      this.page.stop();
      this.local.stop();
      this.near.clear();
      this.far.clear();
      this.translations.clear();
      this.detections.clear();
    }
  }

  function restore() {
    const previous = session;
    session = null;
    previous?.stop();
  }

  addEventListener('pagehide', restore);
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.scope !== 'reader' || sender.id !== chrome.runtime.id) return;
    if (!reader.isHTML(document) || !/^https?:$/.test(location.protocol)) {
      respond({ blocked: true });
      return;
    }
    if (message.run && message.run !== session?.id) { respond({ stale: true }); return; }
    switch (message.action) {
      case 'start':
        if (!session) { session = new Session(); session.start(); }
        break;
      case 'restore': restore(); break;
      case 'allow': session?.cloud.grant(); break;
      case 'revoked': session?.cloud.revoke(); break;
      case 'decline': if (session && !session.cloud.allowed) session.cloud.declined = true; break;
      case 'retry': session?.retry(); break;
      case 'status': break;
      default: return;
    }
    respond(session?.status() || { run: null });
  });
})();
