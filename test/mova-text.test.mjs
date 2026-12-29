import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { getMovaFault } from '../dist/mova-faults.js';
import { getLogLanguage, setLogLanguage, text } from '../dist/mova-text.js';

test('Protokollsprache folgt der Plugin-Einstellung', () => {
  assert.equal(getLogLanguage({}), 'de');
  assert.equal(getLogLanguage({ language: 'de', region: 'us', country: 'CA' }), 'de');
  assert.equal(getLogLanguage({ region: 'us', country: 'CA' }), 'en');
  assert.equal(getLogLanguage({ language: 'en' }), 'en');
  assert.equal(getLogLanguage({ language: 'fr' }), 'en');
  assert.equal(getLogLanguage({ language: 'xx' }), 'en');
});

test('Texte und Störungen erscheinen in der gewählten Sprache', t => {
  t.after(() => setLogLanguage('de'));
  const label = () => getMovaFault({ state: 4, errorCode: 12 }, false, true).label;

  assert.equal(text('Hallo', 'Hello'), 'Hallo');
  assert.equal(label(), 'Bürste blockiert');
  setLogLanguage('en');
  assert.equal(text('Hallo', 'Hello'), 'Hello');
  assert.equal(label(), 'Brush blocked');
});

test('keine Protokollmeldung ist nur auf Deutsch vorhanden', async () => {
  const folder = new URL('../src/', import.meta.url);

  for (const file of await readdir(folder)) {
    const source = await readFile(new URL(file, folder), 'utf8');

    assert.doesNotMatch(
      source,
      /(?:log\.(?:info|warn|error|debug)|new Error|execute|ConstraintError)\(\s*['`][^'`]*(?:[äöüß„]|\b(?:MOVA-|Matter-|nicht|wird)\b)/iu,
      file,
    );
  }
});
