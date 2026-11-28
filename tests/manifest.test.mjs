import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const manifest = JSON.parse(await readFile('extension/manifest.json', 'utf8'));

test('one manifest serves Chrome, Edge and Firefox', () => {
  assert.equal(manifest.manifest_version, 3);
  // Chrome and Edge start the service worker. Firefox ignores it and loads the same file as an event page.
  assert.deepEqual(manifest.background, { service_worker: 'background.js', scripts: ['engine/models.js', 'engine/host.js', 'background.js'] });
  const gecko = manifest.browser_specific_settings.gecko;
  assert.match(gecko.id, /^[\w.-]+@[\w.-]+$/);
  // documentId on messages and injection results needs Firefox 153.
  assert.ok(parseInt(gecko.strict_min_version) >= 153);
  assert.deepEqual(gecko.data_collection_permissions.required, ['none']);
  assert.equal(manifest.minimum_chrome_version, '106');
});

test('Google stays an optional host permission and nothing broader is requested', () => {
  assert.deepEqual(manifest.optional_host_permissions, ['https://translation.googleapis.com/*']);
  assert.equal(manifest.host_permissions, undefined);
  assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'offscreen', 'scripting', 'storage']);
});
