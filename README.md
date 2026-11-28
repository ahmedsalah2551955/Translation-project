# ترجمة الصفحة إلى العربية · Arabic page translator

A Manifest V3 extension for desktop Chrome and Edge. Translate the page you are reading into Arabic, keep reading as new content appears, and restore the original without reloading. The browser’s on-device translator is the first choice. Google Cloud Translation is optional and off by default.

## Load the extension

1. Open `chrome://extensions` in Chrome or `edge://extensions` in Edge.
2. Turn on **Developer mode**, choose **Load unpacked**, and select the **`extension/`** directory (the one containing `manifest.json`). No build or npm install is needed.
3. Open an HTTP(S) webpage. Open **ترجمة الصفحة إلى العربية** from the extensions menu, or pin it to the toolbar.

## Read and restore

- Choose **ترجمة إلى العربية** to start. Opening the popup alone only connects to the tab; it does not scan or submit page text. Visible passages take priority. The status shows the detected language (or **لغات متعددة**), translation counts, and why text remains in its original language.
- If a language pack is needed, use the Arabic **تنزيل حزمة …** button **inside the page**. This gives the browser the real click it may require to install the pair. Pack progress appears separately from passage counts. An installed, available pair can work offline.
- Close the popup and keep reading. New and edited text is checked while the session is active. Reopen the popup to see progress. Links, buttons and form drafts stay in place.
- Choose **عرض النص الأصلي** at any time to stop, restore the original text and end cloud consent. Later replies cannot overwrite the page. If the website edited a passage, its latest source is preserved. A full navigation starts fresh; other tabs have independent sessions.

Use **Tab** to reach either control and **Enter** or **Space** to activate it. The Arabic popup uses a polite live status region; translation does not move the page’s keyboard focus.

## Optional Google fallback

1. In your own Google Cloud project, enable **billing** and the **Cloud Translation API**. Create an API key and restrict its API access to **Cloud Translation API**. Google receives submitted passages and **may bill your project**.
2. Open **الإعدادات** from the popup. Select **تفعيل الترجمة الاحتياطية**, enter the key, choose **حفظ الإعدادات**, and grant access to `https://translation.googleapis.com/*`. Re-enter the key after restarting the browser.
3. On a page with remaining text, choose **السماح لهذا المستند** to authorize Google for **this document and its new content**. Choose **المتابعة دون Google** to keep reading the original passages. A missing pack, unsupported language, or failed local translation never grants consent.
4. If a request fails, the popup distinguishes key/project problems, quota limits and connection errors. Correct the problem and choose **إعادة محاولة المقاطع المتبقية**. Completed translations remain in place. Saving a different key requires fresh document consent.
5. To disable Google, uncheck the setting and save, or choose **مسح المفتاح وتعطيل الخدمة**. Both clear the key and all active grants. You can still restore passages already translated.

**What leaves the browser:** the service worker posts eligible text (`q`), target `ar`, format `text`, and the source language if known to Google’s fixed Basic v2 endpoint. The API key travels in an authentication header. Requests omit cookies and referrers and do not include page URLs, markup or form entries. Batches contain at most 128 strings and 5,000 Unicode code points. Oversized runs are split, preferably between sentences, and reassembled only after their results have been checked.

**What is stored:** source text, translation caches and restoration records live in the document session. The key and document grants use extension-only `chrome.storage.session`, so suspending the service worker does not lose them. The extension does not log page text or keys or use sync storage.

## Coverage

| Translated | Left alone |
| --- | --- |
| Rendered HTML text, including links, buttons, labels, table cells, and author-supplied `alt`, `title` and `aria-label` | Form values and select options, editable or hidden regions, code, preformatted text, bare URLs, `translate="no"` and `.notranslate` |
| Top document, reachable open shadow roots and readable same-origin frames | Browser/store pages, built-in PDF viewers, cross-origin or inaccessible frames, closed shadow roots and text drawn in images, canvas or video |

Detection uses eligible text from each passage. Short labels and uncertain results can use the author’s language tag or nearby text. Arabic passages are skipped individually; Persian and Urdu are not treated as Arabic based on their script. If `Translator` or a source–Arabic pair is unavailable, the popup reports the remaining originals. Language support depends on the browser, device, document context and installed packs.

Inline links and emphasis are translated as separate text runs. This preserves the original elements and their event handlers, at the cost of some sentence-level fluency. Reading direction is local to translated prose; the page root, tables and controls are not reversed.

## Verification

The 11 repeatable checks use fresh browser profiles, a local HTTP server, real extension messaging and a temporary copy with deterministic translators, a simulated permission dialog and simulated Google responses. They cover exact restoration, mixed languages, viewport priority, live DOM edits, pack activation, access boundaries, cloud errors, and consent across navigation and worker restarts. No credentials or billable calls are needed. Test code is outside `extension/`.

```sh
npm ci
npx playwright-core install chromium
npm test
```

To use a particular desktop browser, set `CHROME_BIN` to its executable (for example, `CHROME_BIN=/usr/bin/microsoft-edge npm test`). `node tests/smoke.mjs` loads the **unaltered** unpacked extension and requests a real French–Arabic pack on a local article. It reports whether the pair translated, and repeats the round trip offline if installation succeeds. `PACK_WAIT_MS` sets the download wait (default: 120,000 ms).

**Browsers exercised on Linux:** Google Chrome for Testing **159.0.8154.6** and Microsoft Edge **155.0.4283.62**. Both offered the real French–Arabic pack. After the in-page click, neither browser reported download progress or finished within five minutes; Restore worked while the request was pending. Installed-pack translation and offline restoration passed with the deterministic provider. The absent-API path passed on both browsers. A live Google billing test was not run because no authorized key was supplied.

For a live Google smoke check with your own authorized project, use a short, non-sensitive page with one unsupported passage. Confirm it stays original until you grant document consent, then check the translated passage and Restore. The full acceptance scenarios are in [`plan.md`](plan.md).
