# Arabic webpage translator: implementation plan

Build a Manifest V3 extension for desktop Chrome and Edge. A reader can translate the current page into Arabic (`ar`), follow new content as it appears, and restore the original without reloading or losing form entries. Use the browser’s on-device translator first. Google Cloud Translation is an optional fallback for text the browser cannot translate.

## 1. What the reader sees

1. Open the toolbar popup and select **ترجمة إلى العربية** (Translate to Arabic). This starts translation in the active tab. Opening the popup alone does not process or send page text.
2. Show the detected language, or “multiple languages” on a mixed page. Report language-pack downloads separately from translation progress. Translate the visible portion first so the reader can start reading before the entire page is ready.
3. Keep translating newly loaded text while the reader scrolls, even after the popup closes. Reopening it shows the current tab’s progress, including any passages left in their original language.
4. Make **عرض النص الأصلي** (Show original text) available as soon as work starts. It cancels pending work, restores translated content, and stops translating new text. A full navigation starts fresh; other tabs are independent.

Use Arabic labels, `lang="ar"`, and `dir="rtl"` in the extension UI. Both actions must work by keyboard. Announce progress through a polite status region without moving focus on the page.

## 2. Which content is translated

| Include | Leave untouched |
| --- | --- |
| Rendered HTML text: headings, paragraphs, list items, table cells, links, button text, and form labels. Include author-provided `alt`, `title`, and `aria-label` on eligible rendered elements. | Form values, `<select>` options (their text can be the submitted value), editable regions, code and preformatted text, bare URLs, scripts, styles, hidden content, and regions marked `translate="no"` or `.notranslate`. |
| The top-level HTTP(S) document, reachable open shadow roots, and same-origin frame documents the extension can read. | Browser settings and store pages, built-in PDF viewers, inaccessible frames, closed shadow roots, and text drawn in images, canvas, or video. OCR is outside this release. |

Language coverage depends on the installed browser, the source–Arabic pair, and whether the reader authorizes Google. Distinguish a blocked page, a page with no eligible text, and an unsupported language in the popup; each calls for a different explanation.

## 3. Detect the language and choose the translator

Detect language **per passage**. Use `chrome.i18n.detectLanguage()` on eligible text from a paragraph or similar block. For a short label or unreliable result, use the nearest valid author-provided `lang`, then a reliably detected surrounding language. Treat `und` as unknown. Skip passages identified as Arabic, but continue checking the rest of the page. Persian and Urdu also use Arabic script; script alone is not a language test.

| Condition | Action |
| --- | --- |
| The browser exposes `Translator` and `Translator.availability({sourceLanguage, targetLanguage: 'ar'})` returns `available` | Call `Translator.create()` with that same pair in the tab’s document context. Reuse the instance and call `translate(text)` for each text run in that language. |
| The availability check reports `downloadable` or `downloading` | Offer a download or show progress for the existing download. If user activation is required, pass the pair to `create()` from a real click in the page where the translator runs. Closing the popup must not cancel the download. |
| The API or pair is unavailable, the download fails, or the source is unknown | Keep that passage in its original language. Offer Google for the remaining passages if configured; a local failure never authorizes a cloud request. |

**Cloud fallback.** The reader needs a Google Cloud project with billing and the Cloud Translation API enabled. In extension Settings, they turn on the fallback, enter their own API key restricted to that API, and grant access to `https://translation.googleapis.com/*`. Explain that Google receives the submitted passages and may bill their project. Before the first request, ask permission to translate the remaining text **for this document**, including new content added during the session. Restore, full navigation, or disabling the fallback ends that consent.

The extension service worker sends `POST https://translation.googleapis.com/language/translate/v2` with `q`, `target: "ar"`, and `format: "text"`. Group by source language; omit `source` when unknown so Google can detect it. Limit each batch to 128 strings and 5,000 Unicode code points total. Split oversized strings on sentence boundaries where possible. Match responses to inputs in order and verify the result count before changing the page. On a rejected key, exhausted quota, or network failure, keep completed translations and offer a retry for unfinished passages only.

## 4. Change the page without breaking it

- **Collect and apply.** Walk eligible text nodes and record each node’s exact text. Translate the nonblank portion and reattach its original leading and trailing whitespace. Modify `Text.data` or the individual allowed attribute; never replace a paragraph or the page with translated HTML. For a sentence split by a link or emphasis, translate the text runs separately so the original elements, click handlers, and link targets survive. This trades some sentence-level fluency for reliable interaction and restoration.
- **Set reading direction locally.** Apply `lang="ar"` and `dir="rtl"` to translated prose blocks. Isolate translated inline runs in mixed-direction passages where needed. Do not flip the document root, table columns, grids, or form controls. Record the original attributes, distinguishing an absent attribute from an empty one.
- **Handle live updates.** Start a `MutationObserver` before the first scan. Queue added, changed, or newly revealed content in small batches; observe accessible frame documents and open shadow roots separately. Prioritize visible blocks. Cache by source text and language pair within the session. Ignore the extension’s own writes so they cannot cause a translation loop.
- **Handle races and restore.** Give each run an ID. Apply a result only if the run is still active, the node is still eligible, and its source matches what was submitted. If the site changes a translated price or headline, treat the new value as the original for the next translation. On Restore, stop observers, invalidate outstanding results, and undo only values still matching the extension’s last write. Remove extension-added direction markup and release translation handles and cached text.

## 5. Extension files and permissions

| Planned file | Responsibility |
| --- | --- |
| `extension/manifest.json` | Declare the popup, options page, and service worker. Request `activeTab`, `scripting`, and `storage`; declare the Google endpoint as an optional host permission. |
| `extension/popup.html` and `extension/popup.js` | Present the two actions, status, and document-specific cloud consent. Inject or reconnect to the active tab’s controller without starting duplicate sessions. |
| `extension/content.js` | Own the per-document queue, on-device translators, source records, DOM updates, and restoration. This state outlives the popup. |
| `extension/background.js` | Validate cloud requests against the sender’s tab, document, and consent; make requests only to the fixed Google endpoint. Keep the API key out of page and content-script messages. |
| `extension/options.html` and `extension/options.js` | Enable or disable the fallback, request its host permission, and enter or clear the key. Use trusted-context `chrome.storage.session` for the key and active grants so they survive service-worker suspension. Explain that the key must be re-entered after a browser restart. |
| `README.md` | Explain how to load `extension/` unpacked from `chrome://extensions` or `edge://extensions`, use both controls, configure optional billing and credentials, and recognize coverage limits. |

Keep the translation cache and restoration records in document memory only. Do not log text or keys, sync them between devices, or attach the page URL, HTML, cookies, or form data to Google requests.

## 6. Build order and acceptance checks

1. **Prove the round trip.** Connect the popup to a content script and use a deterministic test translator to exercise Translate and Restore before adding a real provider.
2. **Add on-device translation.** Verify detection, language-pair availability, first-use downloads, and RTL rendering in desktop Chrome and Edge. Record the browser versions used and the behavior when the native API is absent.
3. **Add live content and cloud fallback.** Exercise delayed responses, navigation, consent, and API errors. Use a simulated Google response for repeatable checks without a billable key.
4. **Verify the unpacked release.** Follow the README from a clean browser profile and run the cases below. Smoke-test a real language pack and, with an authorized key, one Google request.

| Test case | Pass condition |
| --- | --- |
| French article with a link inside a sentence, a list, and a form containing a draft | Arabic reads right-to-left. The link still works, the draft and focus survive, and Restore returns the exact source text, whitespace, and attributes. |
| A loaded article with the required language pack already installed; disconnect before selecting Translate | On-device translation and Restore both work offline. No Google request is attempted. |
| An English page containing Arabic, Japanese, and Persian passages | Each passage is assessed separately. Existing Arabic is unchanged; Persian is not skipped as Arabic. An unsupported passage stays readable and is reported. |
| Infinite scroll and a site that edits a headline while its translation is pending | New text translates after the popup closes. The stale result cannot overwrite the edited headline; Restore retains the site’s latest version. |
| Restore during a slow request, then translate again; open the same page in a second tab | Late replies from the first run are ignored. Each tab’s actions affect only that tab. A full navigation inherits no cloud consent. |
| Missing language pack, declined cloud permission, invalid key, or exhausted quota | The popup identifies the reason. The extension sends no page text without consent. A permitted cloud request contains only eligible text and translation parameters alongside authentication. |
| A browser settings page, an Arabic-only page, and an image-only page with no alternative text or labels | Each produces the appropriate blocked, already-Arabic, or no-text status, without a cloud request. |

API references: [Chrome Translator API](https://developer.chrome.com/docs/ai/translator-api) · [Chrome language detection](https://developer.chrome.com/docs/extensions/reference/api/i18n#method-detectLanguage) · [Cloud Translation Basic v2](https://cloud.google.com/translate/docs/reference/rest/v2/translate) · [Cloud Translation request limits](https://cloud.google.com/translate/quotas).
