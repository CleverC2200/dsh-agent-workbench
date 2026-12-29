import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { reviewPlan } from './review-check.mjs';
const fixtures = {
  'scripts/long.test.mjs': { dependencies: false },
  'scripts/review-check.test.mjs': { dependencies: false },
  'tests/integration.test.mjs': { dependencies: true },
};
const plan = (...files) =>
  reviewPlan(files, Object.keys(fixtures).concat('tests/unknown.browser.mjs'), fixtures);
test('review only runs selected, explicitly standalone tests and preserves deferred work', () => {
  const result = plan('docs/intro.md');
  assert.deepEqual(result.fast, ['scripts/review-check.test.mjs']);
  assert.deepEqual(result.deferred, [
    'scripts/long.test.mjs',
    'tests/integration.test.mjs',
    'tests/unknown.browser.mjs',
  ]);
  assert.deepEqual(reviewPlan([], [], fixtures).fast, []);
});
test('review checks cannot replace the main candidate', () => {
  const source = readFileSync(
    new URL('../.github/workflows/source-quality.yml', import.meta.url),
    'utf8',
  );
  assert.match(source, /branches-ignore: \[review\]/);
  assert.match(source, /^  candidate-quality:/m);
});

test('source preflight is read-only and targets review only', () => {
  const source = readFileSync(new URL('../.github/workflows/review.yml', import.meta.url), 'utf8');
  assert.match(source, /branches: \[review\]/);
  assert.match(source, /contents: read/);
  assert.doesNotMatch(source, /write|candidate-quality/);
});
