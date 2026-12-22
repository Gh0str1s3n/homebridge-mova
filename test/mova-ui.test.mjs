import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const page = await readFile(
  new URL('../homebridge-ui/public/index.html', import.meta.url),
  'utf8',
);

function keysOf(language) {
  const block = page.match(new RegExp(`\\n      ${language}: \\{\\n([\\s\\S]*?)\\n      \\},`))[1];
  return [...block.matchAll(/^ {8}(\w+): '.+',$/gm)].map(match => match[1]);
}

test('Einstellungsseite hat jeden Text auf Deutsch und Englisch', () => {
  const german = keysOf('de');
  const used = [
    ...page.matchAll(/data-t="(\w+)"/g),
    ...page.matchAll(/\bt\('(\w+)'/g),
  ].map(match => match[1]);

  assert.ok(german.length > 50);
  assert.deepEqual(keysOf('en'), german);
  assert.deepEqual([...new Set(used)].sort(), [...german].sort());
});
