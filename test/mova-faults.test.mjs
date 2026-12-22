import assert from 'node:assert/strict';
import test from 'node:test';

import { getMovaFault, MATTER_ERROR } from '../dist/mova-faults.js';

test('meldet keinen Fehler, wenn MOVA keinen liefert', () => {
  assert.equal(getMovaFault({ state: 13, errorCode: 0 }, false, true), undefined);
  assert.equal(getMovaFault({ state: 13 }, false, true), undefined);
});

test('übersetzt eindeutige MOVA-Codes in Matter-Fehler', () => {
  for (const [errorCode, expected] of [
    [80, MATTER_ERROR.stuck],
    [12, MATTER_ERROR.brushJammed],
    [15, MATTER_ERROR.wheelsJammed],
    [121, MATTER_ERROR.dustBinFull],
    [105, MATTER_ERROR.waterTankMissing],
    [107, MATTER_ERROR.waterTankEmpty],
    [106, MATTER_ERROR.dirtyWaterTankFull],
    [1000, MATTER_ERROR.dockNotFound],
  ]) {
    assert.equal(
      getMovaFault({ state: 4, errorCode }, false, true)?.matterError,
      expected,
    );
  }
});

test('ein unbekannter Code zählt nur, wenn der Roboter wirklich mit Fehler steht', () => {
  assert.equal(getMovaFault({ state: 13, errorCode: 122 }, false, true), undefined);
  assert.deepEqual(getMovaFault({ state: 4, errorCode: 122 }, false, true), {
    matterError: MATTER_ERROR.unableToComplete,
    label: 'MOVA-Fehler 122',
  });
});

test('Warnungen unterbrechen weder eine laufende Reinigung noch reines Saugen', () => {
  assert.equal(getMovaFault({ state: 1, errorCode: 121 }, true, false), undefined);
  assert.equal(getMovaFault({ state: 13, errorCode: 105 }, false, false), undefined);
  assert.equal(
    getMovaFault({ state: 13, errorCode: 105 }, false, true)?.matterError,
    MATTER_ERROR.waterTankMissing,
  );
  assert.equal(getMovaFault({ state: 6, errorCode: 20 }, false, true), undefined);
});
