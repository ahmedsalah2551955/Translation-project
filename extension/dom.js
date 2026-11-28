(() => {
  const reader = globalThis.arabicReader ??= {};
  if (reader.PageText) return;

  const attributes = ['alt', 'title', 'aria-label'];
  const excluded = 'head,script,style,noscript,template,code,pre,kbd,samp,option,optgroup,datalist,canvas,video,audio,object,embed,svg,math,[hidden],[inert],[aria-hidden="true" i],[translate="no" i],.notranslate,[contenteditable]:not([contenteditable="false" i])';
  const prose = 'p,h1,h2,h3,h4,h5,h6,li,dt,dd,blockquote,figcaption,caption,th,td,div,summary,address';
  const blocks = `${prose},body,main,article,section,nav,aside,header,footer,form,button,label,legend`;
  const fields = 'input,select,textarea,output';
  const html = 'http://www.w3.org/1999/xhtml';
  const bareURL = /^(?:[a-z][\w+.-]*:\/\/|(?:mailto|tel|data|blob|about):|\.{0,2}\/|www\.)\S+$|^(?:[\p{L}\d-]+\.)+[\p{L}]{2,}(?::\d+)?(?:[/?#]\S*)?$/iu;

  function isHTML(doc) {
    return doc && ['text/html', 'application/xhtml+xml'].includes(doc.contentType);
  }

  function elementOf(node) {
    return node.nodeType === 1 ? node : node.parentElement || node.getRootNode().host;
  }

  function parent(el) {
    return el.assignedSlot || el.parentElement || el.getRootNode().host;
  }

  function attached(node) {
    if (!node?.isConnected) return false;
    let doc = node.ownerDocument || node;
    while (doc !== document) {
      const frame = doc.defaultView?.frameElement;
      if (!frame?.isConnected || frame.contentDocument !== doc) return false;
      doc = frame.ownerDocument;
    }
    return true;
  }

  function hasBox(el, node) {
    const style = el.ownerDocument.defaultView.getComputedStyle(el);
    if (node.nodeType === 3 && ['pre', 'pre-wrap', 'break-spaces'].includes(style.whiteSpace)) return false;
    if (style.display === 'contents') {
      if (style.visibility !== 'visible' || !node.parentNode) return false;
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(node);
      if (!range.getClientRects().length) return false;
      for (let p = el; p; p = parent(p)) {
        const css = p.ownerDocument.defaultView.getComputedStyle(p);
        if (css.opacity === '0' || css.contentVisibility === 'hidden') return false;
      }
      return true;
    }
    return el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  }

  function eligible(node) {
    if (!attached(node)) return false;
    let el = elementOf(node);
    if (!el || el.namespaceURI !== html || (node.nodeType === 3 && el.closest(fields))) return false;
    if (node.nodeType === 3) {
      // A visible parent does not imply that e.g. its unslotted light-DOM text is rendered.
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      if (![...range.getClientRects()].some(rect => rect.width && rect.height)) return false;
    }
    while (el) {
      if (el.ownerDocument.designMode === 'on' || el.isContentEditable || !hasBox(el, node)) return false;
      for (let p = el; p; p = parent(p)) {
        if (p.matches(excluded)) return false;
      }
      el = el.ownerDocument.defaultView.frameElement;
      node = el;
    }
    return true;
  }

  function inViewport(node) {
    let el = elementOf(node);
    while (el) {
      const rect = el.getBoundingClientRect();
      const view = el.ownerDocument.defaultView;
      if (!view || rect.bottom < 0 || rect.right < 0 || rect.top >= view.innerHeight || rect.left >= view.innerWidth) return false;
      el = view.frameElement;
    }
    return true;
  }

  function nearest(el, selector) {
    for (; el; el = parent(el)) if (el.matches(selector)) return el;
    return null;
  }

  function read(node, attr) {
    return attr ? node.getAttribute(attr) : node.data;
  }

  function write(node, attr, value) {
    if (attr) node.setAttribute(attr, value);
    else node.data = value;
  }

  function withWhitespace(source, text) {
    const leading = source.slice(0, source.length - source.trimStart().length);
    const trailing = source.slice(source.trimEnd().length);
    return leading + text + trailing;
  }

  // A bounded scan can pause between nodes, including in very large sibling lists.
  function* walk(root, reject = el => el.matches(excluded)) {
    if (root.nodeType === 1 && reject(root)) return;
    const walker = (root.ownerDocument || root).createTreeWalker(root,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node =>
        node.nodeType === 1 && reject(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    yield root;
    while (walker.nextNode()) yield walker.currentNode;
  }

  function language(tag) {
    if (!tag) return null;
    try {
      const locale = new Intl.Locale(tag.trim());
      const script = locale.script || (locale.language === 'zh' && locale.region ? locale.maximize().script : null);
      return locale.language === 'und' ? null : [locale.language, script].filter(Boolean).join('-');
    } catch { return null; }
  }

  class PageText {
    constructor(signal, onRecord, onIdle, onScroll) {
      this.signal = signal;
      this.onRecord = onRecord;
      this.onIdle = onIdle;
      this.onScroll = onScroll;
      this.records = new Set();
      this.index = new WeakMap();
      this.marks = new Map();
      this.directionWrites = new WeakMap();
      this.dirtyBlocks = new Set();
      this.roots = new Map();
      this.jobs = new Map();
    }

    start() {
      this.watch(document); // Observe before collecting even the first node.
      // Attaching a shadow root and CSS-only visibility changes need not emit a mutation.
      this.sweepTimer = setInterval(() => {
        if (!this.jobs.size) {
          for (const root of this.roots.keys()) this.scan(root);
          this.prune();
        }
      }, 3500);
    }

    watch(root) {
      if (this.roots.has(root)) return;
      const observer = new MutationObserver(changes => this.mutations(changes));
      observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true,
        attributeFilter: [...attributes, 'hidden', 'class', 'style', 'aria-hidden', 'inert', 'open', 'contenteditable', 'translate', 'lang', 'dir', 'slot', 'type'] });
      const events = new AbortController();
      this.roots.set(root, () => { observer.disconnect(); events.abort(); });
      const options = { capture: true, signal: events.signal };
      root.addEventListener('scroll', this.onScroll, options);
      root.defaultView?.addEventListener('resize', this.onScroll, options);
      root.addEventListener('load', e => {
        if (e.target.matches?.('iframe,frame,link[rel="stylesheet"]')) {
          this.scan(e.target.matches('link') ? root : e.target);
          this.prune();
        }
      }, options);
      root.addEventListener('toggle', e => this.scan(e.target), options);
      root.addEventListener('slotchange', () => this.scan(root.host || root), options);
      this.scan(root);
    }

    mutations(changes) {
      for (const change of changes) {
        const { target, attributeName } = change;
        if (change.type === 'childList') {
          for (const node of change.addedNodes) this.scan(node);
          if (change.removedNodes.length) this.prune();
          this.dirty(nearest(elementOf(target), blocks));
        } else if (change.type === 'characterData' || attributes.includes(attributeName)) {
          const record = this.index.get(target)?.get(attributeName);
          if (record?.last != null && read(target, attributeName) === record.last) continue;
          this.capture(target, attributeName);
        } else {
          const own = this.directionWrites.get(target);
          if (own?.has(attributeName) && own.get(attributeName) === target.getAttribute(attributeName)) continue;
          own?.delete(attributeName);
          this.scan(target);
          this.prune();
        }
      }
    }

    scan(node) {
      if (![1, 3, 9, 11].includes(node.nodeType) || this.signal.aborted) return;
      if (!this.jobs.has(node)) this.jobs.set(node, walk(node));
      this.schedule();
    }

    prune() {
      this.garbage ??= this.records.values();
      for (const [root, disconnect] of this.roots) {
        if (!attached(root)) {
          disconnect();
          this.roots.delete(root);
          this.jobs.delete(root);
        }
      }
      this.schedule();
    }

    schedule() {
      if (!this.timer && !this.signal.aborted) this.timer = setTimeout(() => this.step(), 0);
    }

    step() {
      this.timer = null;
      const end = performance.now() + 8;
      for (let i = 0; i < 160 && performance.now() < end; i++) {
        if (this.dirtyBlocks.size) {
          const block = this.dirtyBlocks.values().next().value;
          this.dirtyBlocks.delete(block);
          this.updateDirection(block);
        } else if (this.jobs.size) {
          const [root, job] = this.jobs.entries().next().value;
          const next = job.next();
          if (next.done || !attached(root)) this.jobs.delete(root);
          else this.visit(next.value);
        } else if (this.garbage) {
          const { value: record, done } = this.garbage.next();
          if (done) this.garbage = null;
          else if (!eligible(record.node)) this.forget(record);
        } else {
          this.onIdle();
          return;
        }
      }
      this.schedule();
    }

    visit(node) {
      if (node.nodeType === 3) return this.capture(node, null);
      if (node.nodeType !== 1) return;
      if (node.shadowRoot) this.watch(node.shadowRoot);
      if (node.matches('iframe,frame') && isHTML(node.contentDocument)) this.watch(node.contentDocument);
      for (const attr of attributes) if (node.hasAttribute(attr)) this.capture(node, attr);
    }

    capture(node, attr) {
      const previous = this.index.get(node)?.get(attr);
      let source = read(node, attr);
      if (!source?.trim() || bareURL.test(source.trim()) || !eligible(node)) {
        if (previous) this.forget(previous);
        return;
      }
      const block = attr ? null : nearest(elementOf(node), blocks);
      const hint = this.hint(elementOf(node));
      if (previous) {
        if (source === (previous.last ?? previous.source) && previous.block === block && previous.hint === hint) return;
        this.forget(previous);
        source = read(node, attr);
      }
      const record = { node, attr, block, hint, source, text: source.trim(), last: null, language: null, state: 'queued' };
      if (!this.index.has(node)) this.index.set(node, new Map());
      this.index.get(node).set(attr, record);
      this.records.add(record);
      if (this.marks.has(block)) this.dirty(block);
      this.onRecord(record);
    }

    current(record) {
      const { node, attr } = record;
      if (!this.records.has(record) || read(node, attr) !== (record.last ?? record.source) || !eligible(node)) return false;
      const el = elementOf(node);
      return this.hint(el) === record.hint && (attr !== null || nearest(el, blocks) === record.block);
    }

    reconcile(record) {
      if (this.current(record)) return true;
      if (this.records.has(record)) {
        this.forget(record);
        this.capture(record.node, record.attr);
      }
      return false;
    }

    forget(record) {
      if (record.last !== null && read(record.node, record.attr) === record.last) write(record.node, record.attr, record.source);
      this.records.delete(record);
      this.index.get(record.node)?.delete(record.attr);
      this.dirty(record.block);
    }

    apply(record, translation) {
      if (!translation?.trim() || !this.reconcile(record)) return false;
      let text = translation.trim();
      const { node, attr, source, block } = record;
      if (!attr && (!block?.matches(prose) || node.parentElement !== block || block.childNodes.length > 1)) {
        text = `\u2067${text}\u2069`; // RTL isolate; no wrapper, reparenting or HTML parsing.
      }
      record.last = withWhitespace(source, text);
      record.state = 'translated';
      write(node, attr, record.last);
      this.dirty(block);
      return true;
    }

    dirty(block) {
      if (block?.matches(prose) && !this.signal.aborted) {
        this.dirtyBlocks.add(block);
        this.schedule();
      }
    }

    setDirection(el, name, value) {
      if (el.getAttribute(name) === value) return;
      if (!this.directionWrites.has(el)) this.directionWrites.set(el, new Map());
      this.directionWrites.get(el).set(name, value);
      if (value === null) el.removeAttribute(name);
      else el.setAttribute(name, value);
    }

    unmark(el) {
      for (const [attr, mark] of this.marks.get(el) || []) {
        if (el.getAttribute(attr) === mark.last) this.setDirection(el, attr, mark.original);
      }
      this.marks.delete(el);
    }

    updateDirection(block) {
      // Limit inheritance to simple prose. Never turn a layout or a control RTL.
      let translated = false;
      if (attached(block) && !block.shadowRoot && !block.querySelector(`${blocks},${fields},table,ul,ol,iframe,${excluded}`)) {
        const display = block.ownerDocument.defaultView.getComputedStyle(block).display;
        if (!/flex|grid|table/.test(display) || ['table-cell', 'table-caption'].includes(display)) translated = this.hasArabicProse(block);
      }
      if (!translated) return this.unmark(block);
      if (this.marks.has(block)) return;
      const marks = new Map();
      this.marks.set(block, marks);
      for (const [attr, last] of [['dir', 'rtl'], ['lang', 'ar']]) {
        marks.set(attr, { original: block.getAttribute(attr), last });
        this.setDirection(block, attr, last);
      }
    }

    hasArabicProse(block) {
      const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
      let translated = false;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.nodeType === 1) {
          if (node.shadowRoot || /flex|grid|table/.test(block.ownerDocument.defaultView.getComputedStyle(node).display)) return false;
          continue;
        }
        if (!node.data.trim()) continue;
        const record = this.index.get(node)?.get(null);
        if (record?.state === 'translated' && node.data === record.last) translated = true;
        else if (record?.state !== 'arabic' || node.data !== record.source) return false;
      }
      return translated;
    }

    authorLang(el) {
      const mark = this.marks.get(el)?.get('lang');
      const tag = el.getAttribute('lang');
      return language(mark && tag === mark.last ? mark.original : tag);
    }

    hint(el) {
      for (let p = el; p; p = parent(p)) {
        const lang = this.authorLang(p);
        if (lang) return lang;
      }
      return null;
    }

    context(record) {
      const el = elementOf(record.node);
      let passage = el;
      while (parent(passage) && !passage.matches(blocks) && !this.authorLang(passage)) passage = parent(passage);
      const sample = record.attr ? record.text : this.sample(passage, true) || record.text;
      return { hint: record.hint, sample, shortLabel: record.text.length < 24 && (record.attr || el.closest('label,button,a')),
        surrounding: () => {
          const outer = nearest(parent(passage), blocks);
          const nearby = [passage, passage.previousElementSibling, passage.nextElementSibling, outer];
          return nearby.filter(Boolean).map(node => this.sample(node, node === outer)).join(' ').slice(0, 1600);
        } };
    }

    sample(root, singleBlock) {
      const parts = [];
      let length = 0, visited = 0;
      for (const node of walk(root, el => el.matches(excluded) || el.matches(fields) ||
        (singleBlock && el !== root && (el.matches(blocks) || this.authorLang(el))))) {
        if (++visited > 160) break;
        if (node.nodeType !== 3 || !node.data.trim() || !eligible(node)) continue;
        const record = this.index.get(node)?.get(null);
        const text = record?.last === node.data ? record.text : node.data.trim();
        if (bareURL.test(text)) continue;
        parts.push(text.slice(0, 1600 - length));
        length += text.length + 1;
        if (length >= 1600) break;
      }
      return parts.join(' ');
    }

    stop() {
      clearInterval(this.sweepTimer);
      clearTimeout(this.timer);
      for (const disconnect of this.roots.values()) disconnect();
      for (const record of this.records) this.forget(record);
      for (const el of this.marks.keys()) this.unmark(el);
      this.jobs.clear();
      this.roots.clear();
      this.dirtyBlocks.clear();
    }
  }

  Object.assign(reader, { PageText, language, inViewport, isHTML, withWhitespace });
})();
