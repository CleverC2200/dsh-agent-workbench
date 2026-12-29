import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  readFileSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
  globSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

const run = (args, environment = {}) => {
  const env = { ...process.env };
  for (const name of [
    'QUALITY_SCOPE_ALLOWED',
    'QUALITY_SCOPE_RESULT',
    'QUALITY_GATE_RESULT',
    'QUALITY_DEPENDENCY_REVIEW_REQUIRED',
    'QUALITY_DEPENDENCY_REVIEW_RESULT',
    'QUALITY_CANDIDATE',
    'QUALITY_EXPECTED_SHA',
    'CI',
  ])
    delete env[name];
  return spawnSync(process.execPath, ['scripts/run-quality-ci.mjs', ...args], {
    encoding: 'utf8',
    env: { ...env, ...environment },
  });
};
test('retired input writer cannot create a candidate from historical peer constants', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'workbench-retired-ci-input-'));
  try {
    const result = run(['--phase', 'input', '--root', fixture, '--sha', 'a'.repeat(40)]);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stderr, /CANDIDATE_FINAL_GROUP_REQUIRED/);
    assert.deepEqual(readdirSync(fixture), []);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
test('event scope and final public CLI refuse skipped, cancelled, failed or missing gates', () => {
  assert.equal(run(['--phase', 'scope'], { QUALITY_SCOPE_ALLOWED: 'true' }).status, 0);
  for (const scope of ['', 'false'])
    assert.equal(run(['--phase', 'scope'], { QUALITY_SCOPE_ALLOWED: scope }).status, 1);
  const good = { QUALITY_SCOPE_RESULT: 'success', QUALITY_GATE_RESULT: 'success' };
  assert.equal(run(['--phase', 'final'], good).status, 0);
  for (const key of Object.keys(good)) {
    for (const result of ['', 'skipped', 'cancelled', 'failure'])
      assert.equal(run(['--phase', 'final'], { ...good, [key]: result }).status, 1);
  }
});

test('scope and final aggregation run from a cold self-only checkout without peer materials', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'workbench-scope-'));
  try {
    mkdirSync(join(fixture, 'scripts'));
    for (const file of ['run-quality-ci.mjs', 'candidate-input.mjs', 'run-quality-checks.mjs'])
      copyFileSync(join('scripts', file), join(fixture, 'scripts', file));
    const call = (phase, env) =>
      spawnSync(process.execPath, ['scripts/run-quality-ci.mjs', '--phase', phase], {
        cwd: fixture,
        encoding: 'utf8',
        env: { ...process.env, ...env },
      });
    const scope = call('scope', { QUALITY_SCOPE_ALLOWED: 'true' });
    assert.equal(scope.status, 0, scope.stderr);
    const final = call('final', {
      QUALITY_SCOPE_RESULT: 'success',
      QUALITY_GATE_RESULT: 'failure',
    });
    assert.equal(final.status, 1);
    assert.match(final.stderr, /QUALITY_REQUIRED/);
    assert.doesNotMatch(final.stderr, /ENOENT/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
test('frozen admission requires input hash and binds the actual event before preparation', () => {
  assert.match(run([]).stderr, /CANDIDATE_FINAL_GROUP_REQUIRED/);
  assert.match(run(['--final-group-sha256', 'a'.repeat(64)]).stderr, /CANDIDATE_INPUT_REQUIRED/);
  const fixture = mkdtempSync(join(tmpdir(), 'workbench-ci-'));
  try {
    const manifest = {
      core: '5badb15009ae1756c3afe0ae0cef1faafc290ccc',
      repositories: ['dsh-agent-workbench', 'dsh-agent-manage', 'dsh-gea-plugin'].map((repo) => {
        const path = join(fixture, repo);
        mkdirSync(path);
        return {
          repo,
          path: repo === 'dsh-agent-workbench' ? process.cwd() : path,
          head: 'a'.repeat(40),
        };
      }),
    };
    const file = join(fixture, 'candidate-input.json');
    writeFileSync(file, JSON.stringify(manifest));
    const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
    const args = ['--input', file, '--final-group-sha256', sha256];
    assert.match(run(args, { CI: 'true' }).stderr, /CANDIDATE_EVENT_REQUIRED/);
    assert.match(
      run(args, { CI: 'true', QUALITY_EXPECTED_SHA: 'b'.repeat(40) }).stderr,
      /CANDIDATE_EVENT_MISMATCH/,
    );
    for (const hash of ['', 'main', 'A'.repeat(64), 'a'.repeat(64) + '\n']) {
      const result = run(['--input', file, '--final-group-sha256', hash]);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /CANDIDATE_FINAL_GROUP_REQUIRED/);
    }
    const changedHash = run(['--input', file, '--final-group-sha256', '0'.repeat(64)]);
    assert.equal(changedHash.status, 1);
    assert.match(changedHash.stderr, /CANDIDATE_INPUT_HASH/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
test('hosted workflow uses actual event, full history, read-only peers and same public commands', () => {
  const workflow = readFileSync('.github/workflows/quality.yml', 'utf8');
  assert.doesNotMatch(workflow, /self-hosted|pull_request_target/);
  assert.match(workflow, /permissions:\n  contents: read/);
  assert.match(
    workflow,
    /QUALITY_EXPECTED_SHA: \$\{\{ github.event.pull_request.head.sha \|\| github.sha \}\}/,
  );
  assert.match(workflow, /ref: \$\{\{ github.event.pull_request.head.sha \|\| github.sha \}\}/);
  const [historyStages] = workflow.split('\n  dependency-review:');
  const finalStage = workflow.split('\n  candidate-quality:')[1];
  const checkouts = historyStages
    .split('\n      - ')
    .filter((step) => step.startsWith('uses: actions/checkout@v7'));
  for (const checkout of checkouts.filter(
    (step) => !step.includes('repository: CleverC2200/deepseek-harness'),
  ))
    assert.match(checkout, /fetch-depth: 0/);
  const sdkSource = checkouts.find((step) => step.includes('ref: ${{ matrix.core }}'));
  assert.ok(sdkSource);
  assert.match(
    sdkSource,
    /fetch-depth: \$\{\{ needs\.candidate-scope\.outputs\.applicability == 'docs' && 1 \|\| 0 \}\}/,
  );
  assert.match(finalStage, /fetch-depth: 1/);
  assert.equal(
    (workflow.match(/persist-credentials: false/g) ?? []).length,
    (workflow.match(/uses: actions\/checkout@v7/g) ?? []).length,
  );
  assert.match(workflow, /dsh-gea-plugin\/scripts\/ci-core-policy\.mjs/);
  assert.match(workflow, /ciCores\(["']required["']\)/);
  assert.doesNotMatch(workflow, /ciCores\(["']compatibility["']\)/);
  const compatibility = readFileSync('.github/workflows/compatibility.yml', 'utf8');
  assert.match(compatibility, /^name: candidate-compatibility$/m);
  assert.match(compatibility, /ciCores\(["']compatibility["']\)/);
  assert.doesNotMatch(compatibility, /^ {2}(push|pull_request):/m);
  assert.match(workflow, /fromJSON\(needs\.candidate-scope\.outputs\.cores\)/);
  assert.match(workflow, /npm run quality:ci -- --input "\$QUALITY_CANDIDATE"/);
  assert.match(workflow, /--prepare --reuse-prepared --with-flock/);
  assert.doesNotMatch(workflow, /PLUGIN_SPLIT_.*_HISTORY_SOURCE/);
  assert.match(workflow, /if: always\(\)/);
  assert.match(workflow, /needs: \[candidate-scope, gates, dependency-review\]/);
  assert.match(workflow, /run: node scripts\/run-quality-ci.mjs --phase final/);
  assert.match(workflow, /PLUGIN_SPLIT_READ_TOKEN/);
  const scripts = JSON.parse(readFileSync('package.json')).scripts;
  assert.doesNotMatch(scripts['quality:fast'], /candidate:verify|run-quality-ci/);
  assert.equal(scripts['quality:ci'], 'node scripts/run-quality-ci.mjs');
  assert.ok(scripts['test:browser']);
});

test('only the joint workflow can schedule an opt-in weekly regression', () => {
  const workflows = ['quality', 'compatibility', 'source-quality'].map(
    (name) => '.github/workflows/' + name + '.yml',
  );
  const scheduled = workflows.filter((path) => /^  schedule:/m.test(readFileSync(path, 'utf8')));
  assert.deepEqual(scheduled, ['.github/workflows/quality.yml']);
  const workflow = readFileSync(scheduled[0], 'utf8');
  assert.deepEqual(
    [...workflow.matchAll(/- cron: (.*)/g)].map((match) => match[1]),
    ["'17 19 * * 6'"],
  );
  const enabled = "github.event_name != 'schedule' || vars.WORKBENCH_WEEKLY_REGRESSION == 'true'";
  assert.ok(workflow.includes('candidate-scope:\n    if: ' + enabled));
  assert.ok(workflow.includes('if: always() && (' + enabled + ')'));
  assert.doesNotMatch(workflow, /^  (?:push|pull_request):/m);
  assert.ok(
    workflow.includes(
      "github.event_name == 'workflow_dispatch' && github.run_id || github.event.pull_request.number || github.ref",
    ),
  );
});

test('candidate execution cannot use an ambient input without an explicit --input', () => {
  const result = run(['--final-group-sha256', 'a'.repeat(64)], {
    QUALITY_CANDIDATE: '/ambient/candidate-input.json',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CANDIDATE_INPUT_REQUIRED/);
});

test('hosted events and local execution share the admitted frozen group contract', () => {
  const workflow = readFileSync('.github/workflows/quality.yml', 'utf8');
  assert.match(
    workflow,
    /run: node scripts\/read-hosted-peer-input.mjs --repo dsh-agent-workbench/,
  );
  for (const [repo, output] of [
    ['dsh-agent-manage', 'manage-sha'],
    ['dsh-gea-plugin', 'gea-sha'],
  ]) {
    const refs = [
      ...workflow.matchAll(new RegExp('repository: CleverC2200/' + repo + '\\s+ref: (.*)', 'g')),
    ].map((match) => match[1]);
    assert.ok(refs.length > 0, repo + ' must be checked out');
    assert.ok(
      refs.every(
        (ref) =>
          ref === '${{ needs.candidate-scope.outputs.' + output + ' }}' ||
          ref === '${{ steps.group.outputs.' + output + ' }}',
      ),
    );
    assert.ok(refs.every((ref) => !ref.includes('||')));
  }
  assert.match(
    workflow,
    /QUALITY_SOURCE_KIND: \$\{\{ needs.candidate-scope.outputs.source-kind \}\}/,
  );
  assert.match(
    workflow,
    /QUALITY_BASELINE_ID: \$\{\{ needs.candidate-scope.outputs.baseline-id \}\}/,
  );
  assert.match(workflow, /--final-group-sha256 "\$INPUT_SHA256"/);
  assert.doesNotMatch(workflow, /--phase input/);
});

test('standalone full commands retain their union while CI runs required and affected tests', () => {
  const scripts = JSON.parse(readFileSync('package.json')).scripts;
  const files = (command) => {
    assert.equal(typeof command, 'string');
    return command
      .split(/\s+/)
      .filter((arg) => arg.endsWith('.mjs'))
      .flatMap((pattern) => globSync(pattern));
  };
  const before = ['test:final-group', 'test', 'test:quality', 'test:aps', 'test:browser'].flatMap(
    (name) => files(scripts[name]),
  );
  const after = ['test:final-group', 'test:ci', 'test:browser'].flatMap((name) =>
    files(scripts[name]),
  );
  assert.deepEqual([...new Set(after)].sort(), [...new Set(before)].sort());
  assert.equal(after.length, new Set(after).size, 'each test file runs once');
  const policy = JSON.parse(readFileSync('scripts/ci-test-policy.json'));
  const pool = new Set(policy.tests.flatMap((pattern) => globSync(pattern)));
  assert.deepEqual(
    after.filter((file) => !pool.has(file)),
    [],
    'weekly pool covers standalone suites',
  );
  assert.ok(after.includes('scripts/run-quality-checks.test.mjs'));
  assert.ok(after.some((file) => file.startsWith('business/inventory-apsplan/source/tests/data/')));
  assert.ok(after.some((file) => file.endsWith('.browser.mjs')));
  const ci = readFileSync('scripts/run-quality-ci.mjs', 'utf8');
  assert.match(ci, /name: 'fast'/);
  assert.doesNotMatch(ci, /run\('npm', \['run', 'test:ci'\]\)/);
  assert.match(ci, /name: 'required-and-affected'/);
  assert.match(ci, /selectCiTests/);
  assert.doesNotMatch(ci, /run\('npm', \[(?:'test'|'run', 'test:aps'|'run', 'test:quality')\]\)/);
});

test('fast CLI keeps development tests and performs only checks when CI owns the test union', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'workbench-fast-'));
  try {
    mkdirSync(join(fixture, 'scripts'));
    for (const file of ['run-quality-fast.mjs', 'run-quality-checks.mjs'])
      copyFileSync(join('scripts', file), join(fixture, 'scripts', file));
    writeFileSync(
      join(fixture, 'record.mjs'),
      `
      import { appendFileSync } from 'node:fs';
      appendFileSync('calls.jsonl', JSON.stringify(process.argv[2]) + '\\n');
    `,
    );
    const commands = [
      'check:knowledge',
      'check:comments',
      'lint',
      'format:check',
      'typecheck:official',
      'test:quality',
    ];
    const registeredCommands = [...commands, 'check:official-input'];
    writeFileSync(
      join(fixture, 'package.json'),
      JSON.stringify({
        private: true,
        scripts: Object.fromEntries(
          registeredCommands.map((name) => [name, 'node record.mjs ' + name]),
        ),
      }),
    );
    const call = (...args) => {
      writeFileSync(join(fixture, 'calls.jsonl'), '');
      const result = spawnSync(process.execPath, ['scripts/run-quality-fast.mjs', ...args], {
        cwd: fixture,
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const observed = readFileSync(join(fixture, 'calls.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map(JSON.parse);
      const receipt = JSON.parse(readFileSync(join(fixture, '.runtime/quality-fast.json'), 'utf8'));
      assert.deepEqual(
        receipt.map((entry) => entry.name),
        observed,
      );
      assert.ok(receipt.every((entry) => entry.status === 'passed'));
      return observed;
    };
    assert.deepEqual(call(), commands);
    assert.deepEqual(call('--checks-only'), commands.slice(0, -1));
    assert.deepEqual(call('--checks-only', '--declarations-in-build'), [
      ...commands.slice(0, -2),
      'check:official-input',
    ]);
    assert.deepEqual(call('--checks-only', '--knowledge-verified'), commands.slice(1, -1));
    assert.deepEqual(call('--checks-only', '--knowledge-verified', '--declarations-in-build'), [
      ...commands.slice(1, -2),
      'check:official-input',
    ]);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('candidate fast checks reject stale identity before a declaration build can repair it', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'workbench-fast-stamp-'));
  try {
    mkdirSync(join(fixture, 'scripts'));
    mkdirSync(join(fixture, 'src'));
    for (const file of [
      'run-quality-fast.mjs',
      'run-quality-checks.mjs',
      'generate-plugin-package-version.mjs',
    ])
      copyFileSync(join('scripts', file), join(fixture, 'scripts', file));
    const manifest = JSON.parse(readFileSync('package.json'));
    writeFileSync(
      join(fixture, 'package.json'),
      JSON.stringify({
        name: '@fixture/workbench',
        version: '1.2.3',
        scripts: {
          'check:knowledge': 'node -e "" --',
          'check:comments': 'node -e ""',
          lint: 'node -e ""',
          'format:check': 'node -e ""',
          'check:official-input': manifest.scripts['check:official-input'],
        },
      }),
    );
    writeFileSync(
      join(fixture, 'scripts/verify-official-input.mjs'),
      "throw Error('official verification reached');",
    );
    writeFileSync(join(fixture, 'src/plugin-package-version.ts'), 'stale stamp');
    const invoke = (file, args) =>
      spawnSync(process.execPath, [file, ...args], { cwd: fixture, encoding: 'utf8' });
    const rejected = invoke('scripts/run-quality-fast.mjs', [
      '--checks-only',
      '--declarations-in-build',
    ]);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stdout + rejected.stderr, /PLUGIN_PACKAGE_VERSION_STALE/);
    assert.equal(
      readFileSync(join(fixture, 'src/plugin-package-version.ts'), 'utf8'),
      'stale stamp',
    );
    assert.equal(invoke('scripts/generate-plugin-package-version.mjs', []).status, 0);
    const official = invoke('scripts/run-quality-fast.mjs', [
      '--checks-only',
      '--declarations-in-build',
    ]);
    assert.notEqual(official.status, 0);
    assert.match(official.stdout + official.stderr, /official verification reached/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('final aggregation requires dependency review only for its explicit applicable plan', () => {
  const good = { QUALITY_SCOPE_RESULT: 'success', QUALITY_GATE_RESULT: 'success' };
  for (const outcome of ['', 'skipped', 'cancelled', 'failure']) {
    assert.equal(
      run(['--phase', 'final'], {
        ...good,
        QUALITY_DEPENDENCY_REVIEW_REQUIRED: 'true',
        QUALITY_DEPENDENCY_REVIEW_RESULT: outcome,
      }).status,
      1,
    );
    assert.equal(
      run(['--phase', 'final'], {
        ...good,
        QUALITY_DEPENDENCY_REVIEW_REQUIRED: 'false',
        QUALITY_DEPENDENCY_REVIEW_RESULT: outcome,
      }).status,
      0,
    );
  }
  assert.equal(
    run(['--phase', 'final'], {
      ...good,
      QUALITY_DEPENDENCY_REVIEW_REQUIRED: 'true',
      QUALITY_DEPENDENCY_REVIEW_RESULT: 'success',
    }).status,
    0,
  );
  assert.equal(
    run(['--phase', 'final'], { ...good, QUALITY_DEPENDENCY_REVIEW_REQUIRED: '' }).status,
    1,
  );
});

test('monthly export dispatch is opt-in and tied to the verified source group', () => {
  const workflow = readFileSync('.github/workflows/quality.yml', 'utf8');
  const inputs = workflow.split('\npermissions:')[0].split(/\n      (?=\S)/);
  const option = inputs.find((block) => block.startsWith('sales_export:\n'));
  assert.ok(option);
  assert.match(option, /^        type: boolean$/m);
  assert.match(option, /^        default: false$/m);
  const scope = workflow.split('\n  candidate-scope:\n')[1].split('\n  gates:\n')[0];
  const steps = scope.split('\n      - ');
  const binding = steps.findIndex((step) => step.includes('\n        id: group\n'));
  assert.ok(binding > 0);
  assert.equal(
    steps[binding + 1],
    [
      'name: Sales export ${{ steps.group.outputs.group-id }}',
      "        if: inputs.sales_export && github.ref == 'refs/heads/main' && github.run_attempt == 1",
      '        run: node --check tests/helpers/monthly-export-checks.mjs',
    ].join('\n'),
  );
});

test('browser jobs keep the full file list and propagate a parallel worker failure', async (t) => {
  const { browserTestArgs } = await import('../scripts/run-quality-checks.mjs');
  const root = mkdtempSync(join(tmpdir(), 'browser-ci-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const files = ['a', 'b', 'c', 'd'].map((id) => id + '.browser.mjs');
  for (const file of files)
    writeFileSync(
      join(root, file),
      "import { writeFileSync } from 'node:fs'; writeFileSync('" +
        file +
        ".ran', '1');" +
        (file === files[1] ? "throw Error('EXPECTED_WORKER_FAILURE')" : ''),
    );
  assert.deepEqual(browserTestArgs(files), ['--test', '--test-concurrency=2', ...files]);
  assert.deepEqual(browserTestArgs(files.slice(0, 1)), [
    '--test',
    '--test-concurrency=1',
    files[0],
  ]);
  const result = spawnSync(process.execPath, browserTestArgs(files), {
    env: { ...process.env, NODE_TEST_CONTEXT: undefined },
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stdout + result.stderr, /EXPECTED_WORKER_FAILURE/);
  for (const file of files) assert.equal(readFileSync(join(root, file + '.ran'), 'utf8'), '1');
});
