import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  access,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('a cold plugin build produces complete pages and only reuses verified HTML', async (t) => {
  const source = process.cwd();
  await mkdir('.runtime', { recursive: true });
  const fixture = await mkdtemp(resolve('.runtime/plugin-resource-build-'));
  const workbench = join(fixture, 'jobs/dsh-agent-workbench');
  await mkdir(join(fixture, 'jobs'));
  execFileSync('git', ['worktree', 'add', '--detach', workbench, 'HEAD'], {
    stdio: 'pipe',
  });
  t.after(async () => {
    execFileSync('git', ['worktree', 'remove', '--force', workbench], {
      stdio: 'pipe',
    });
    await rm(fixture, { recursive: true, force: true });
  });
  for (const file of ['build.mjs', 'build-inventory.mjs', 'build-output.mjs'])
    await cp(join(source, 'scripts', file), join(workbench, 'scripts', file));
  await cp(join(source, 'package.json'), join(workbench, 'package.json'));
  const manage = await realpath(
    resolve(process.env.WORKBENCH_TEST_MANAGE_ROOT ?? '../dsh-agent-manage'),
  );
  await symlink(manage, join(fixture, 'jobs/dsh-agent-manage'), 'dir');
  await symlink(await realpath('../dsh-gea-plugin'), join(fixture, 'jobs/dsh-gea-plugin'), 'dir');
  await symlink(
    await realpath('../../official-latest-standard'),
    join(fixture, 'official-latest-standard'),
    'dir',
  );
  for (const cwd of [workbench, join(workbench, 'business/inventory-apsplan/source')])
    execFileSync('npm', ['ci', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund'], {
      cwd,
      stdio: 'pipe',
    });
  const page = (id) => join(workbench, 'lib/business/inventory-' + id + '/index.html');
  const pages = new Map();
  for (const id of ['fc', 'aqkc']) await assert.rejects(access(page(id)), { code: 'ENOENT' });
  const obsoleteType = join(workbench, 'lib/types/removed-module.d.ts');
  const obsoleteSkill = join(workbench, 'lib/business/inventory-fc/skills/removed-skill.md');
  for (const script of ['build:plugin', 'build:core']) {
    await mkdir(join(workbench, 'lib/types'), { recursive: true });
    await mkdir(join(workbench, 'lib/business/inventory-fc/skills'), { recursive: true });
    if (pages.size) await writeFile(page('aqkc'), 'corrupted');
    await writeFile(obsoleteType, 'export declare const retired: true;\n');
    await writeFile(obsoleteSkill, 'retired Skill\n');
    const log = execFileSync('npm', ['run', script], {
      cwd: workbench,
      stdio: 'pipe',
      env: { ...process.env, APS_BUILD_MODE: 'mock' },
    });
    await assert.rejects(access(obsoleteType), { code: 'ENOENT' });
    await assert.rejects(access(obsoleteSkill), { code: 'ENOENT' });
    assert.equal(log.toString().includes('Reused verified inventory-fc page'), pages.size > 0);
    assert.doesNotMatch(log.toString(), /Reused verified inventory-aqkc/);
    for (const id of ['fc', 'aqkc']) {
      const html = await readFile(page(id));
      if (pages.has(id)) assert.deepEqual(html, pages.get(id));
      else pages.set(id, html);
      for (const file of ['sql.config.json', 'plugin.json', 'page.json'])
        assert.deepEqual(
          await readFile(join(workbench, 'lib/business/inventory-' + id, file)),
          await readFile(join(workbench, 'business/inventory-' + id, file)),
        );
      for (const file of ['capability.json', 'prompt.json', 'mcp.json', `skills/${id}/SKILL.md`])
        assert.deepEqual(
          digest(await readFile(join(workbench, `lib/business/inventory-${id}`, file))),
          digest(await readFile(join(manage, `business-resources/inventory-${id}`, file))),
          `${id}/${file}: plugin target must assemble the current owning Manage source bytes`,
        );
    }
  }
});
