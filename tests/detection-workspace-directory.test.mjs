import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const module = new URL('../src/detection-backend.mjs', import.meta.url);
const install = `
  const { installDetection } = await import(process.argv[1]);
  const dispose = [];
  const ctx = {
    connection: { fetch: { register: () => () => {} } },
    effect(setup) { dispose.push(setup()); },
  };
  await installDetection(ctx);
  for (const cleanup of dispose.reverse()) await cleanup();
`;

test('GEA warning startup uses each workspace home and preserves explicit warning configuration', async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), 'gea-warning-root-'));
  t.after(() => rm(fixture, { recursive: true, force: true }));
  const officialHome = join(fixture, 'official');
  const production = join(fixture, 'Synear GEA', 'DSH');
  const testing = join(fixture, 'Synear GEA Test', 'DSH');
  const explicit = join(fixture, 'configured-warning-directory');
  for (const [workspace, override, expected] of [
    [production, '', join(production, 'warning')],
    [testing, '', join(testing, 'warning')],
    [production, explicit, explicit],
  ]) {
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '-e', install, module.href],
      {
        encoding: 'utf8',
        env: {
          HOME: officialHome,
          USERPROFILE: officialHome,
          DSH_HOME: workspace,
          GEA_WARNING_HOME: override,
        },
      },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.ok((await stat(expected)).isDirectory());
    await assert.rejects(stat(join(officialHome, '.dsh')), { code: 'ENOENT' });
  }
});
