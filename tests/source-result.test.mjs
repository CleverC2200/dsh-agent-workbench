import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sourceIdentity, reusableSource, readSourceArchive } from '../scripts/source-result.mjs';

const repository = 'CleverC2200/dsh-agent-workbench';
function producer() {
  const identity = {
    repository,
    tree: 'tree',
    locks: { lock: 'digest' },
    checks: { files: ['test'] },
    toolchain: { node: '24' },
  };
  const context = {
    eventName: 'push',
    ref: 'refs/heads/main',
    sha: 'merge',
    now: Date.parse('2026-10-22T02:00:00Z'),
  };
  const pr = {
    number: 1,
    merged_at: 'now',
    merge_commit_sha: 'merge',
    base: { ref: 'main', repo: { full_name: repository } },
    head: { sha: 'head', ref: 'branch', repo: { full_name: repository } },
  };
  const run = {
    id: 12,
    workflow_id: 7,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    head_sha: 'head',
    head_branch: 'branch',
    head_repository: { full_name: repository },
    path: '.github/workflows/source-quality.yml',
    updated_at: '2026-10-22T01:00:00Z',
    run_attempt: 2,
  };
  const jobs = ['source-plan', 'source-checks', 'dependency-review', 'candidate-quality'].map(
    (name) => ({ name, conclusion: 'success' }),
  );
  const artifact = {
    id: 23,
    name: 'source-result-2',
    expired: false,
    size_in_bytes: 1024,
    digest: 'sha256:' + 'a'.repeat(64),
  };
  const receipt = {
    schemaVersion: 1,
    runId: 12,
    attempt: 2,
    pr: 1,
    head: 'head',
    status: 'success',
    identity: structuredClone(identity),
  };
  const state = {
    prs: [pr],
    commit: { tree: { sha: 'tree' } },
    workflow: { id: 7 },
    runs: [run],
    jobs,
    artifacts: [artifact],
  };
  const calls = [];
  const request = async (path) => {
    calls.push(path);
    if (path.endsWith('/pulls?per_page=10')) return state.prs;
    if (path.includes('/git/commits/')) return state.commit;
    if (path.endsWith('/workflows/source-quality.yml')) return state.workflow;
    if (path.includes('/runs?event=')) return { workflow_runs: state.runs };
    if (path.includes('/attempts/')) return { jobs: state.jobs };
    if (path.includes('/artifacts?')) return { artifacts: state.artifacts };
    throw Error(path);
  };
  return {
    identity,
    context,
    state,
    receipt,
    calls,
    check: () => reusableSource(identity, context, request, async () => JSON.stringify(receipt)),
  };
}

test('matching merged PR uses its latest successful attempt and all required jobs', async () => {
  const f = producer();
  assert.deepEqual(await f.check(), {
    hit: true,
    reason: 'matching-pr-result',
    runId: 12,
    attempt: 2,
    pr: 1,
    artifactId: 23,
  });
  assert.ok(f.calls.some((path) => path.includes('/attempts/2/jobs')));
});

test('different inputs, untrusted origins and incomplete evidence never authorize reuse', async () => {
  const changes = [
    (f) => {
      f.context.eventName = 'pull_request';
    },
    (f) => {
      f.context.ref = 'refs/heads/other';
    },
    (f) => {
      f.state.prs[0].merged_at = null;
    },
    (f) => {
      f.state.prs[0].merge_commit_sha = 'old';
    },
    (f) => {
      f.state.prs[0].head.repo.full_name = 'foreign/repo';
    },
    (f) => {
      f.state.prs[0].base.ref = 'other';
    },
    (f) => {
      f.state.commit.tree.sha = 'other';
    },
    (f) => {
      f.state.runs[0].conclusion = 'failure';
    },
    (f) => {
      f.state.runs[0].status = 'in_progress';
    },
    (f) => {
      f.state.runs[0].workflow_id = 9;
    },
    (f) => {
      f.state.runs[0].head_sha = 'old';
    },
    (f) => {
      f.state.runs[0].head_repository.full_name = 'fork/repo';
    },
    (f) => {
      f.state.runs[0].path = '.github/workflows/other.yml';
    },
    (f) => {
      f.state.runs[0].updated_at = '2026-10-20T00:00:00Z';
    },
    (f) => {
      f.state.runs[0].updated_at = '2026-10-23T00:00:00Z';
    },
    (f) => {
      f.state.runs[0].updated_at = 'invalid';
    },
    (f) => {
      f.state.jobs[1].conclusion = 'skipped';
    },
    (f) => {
      f.state.jobs.pop();
    },
    (f) => {
      f.state.artifacts = [];
    },
    (f) => {
      f.state.artifacts[0].expired = true;
    },
    (f) => {
      f.state.artifacts[0].digest = null;
    },
    (f) => {
      f.state.artifacts[0].size_in_bytes = 100000;
    },
    (f) => {
      f.state.artifacts.push(f.state.artifacts[0]);
    },
    (f) => {
      f.receipt.attempt = 1;
    },
    (f) => {
      f.receipt.runId = 11;
    },
    (f) => {
      f.receipt.pr = 2;
    },
    (f) => {
      f.receipt.head = 'old';
    },
    (f) => {
      f.receipt.status = 'failure';
    },
    (f) => {
      f.receipt.identity.locks.lock = 'other';
    },
    (f) => {
      f.receipt.identity.checks.files.push('other');
    },
    (f) => {
      f.receipt.identity.toolchain.node = 'other';
    },
  ];
  for (const change of changes) {
    const f = producer();
    change(f);
    assert.equal((await f.check()).hit, false, change.toString());
  }
});

test('Manage reuses results only after the current required jobs succeed', async () => {
  const f = producer();
  f.identity.repository = 'CleverC2200/dsh-agent-manage';
  f.state.prs[0].base.repo.full_name = f.identity.repository;
  f.state.prs[0].head.repo.full_name = f.identity.repository;
  f.state.runs[0].head_repository.full_name = f.identity.repository;
  f.receipt.identity = structuredClone(f.identity);
  assert.equal((await f.check()).hit, true);
  f.state.jobs.find((job) => job.name === 'source-checks').conclusion = 'failure';
  assert.deepEqual(await f.check(), { hit: false, reason: 'required-job-missing' });
});

test('tree identity tolerates squash commit metadata but binds base, peers, locks, image and check set', (t) => {
  const parent = mkdtempSync(join(tmpdir(), 'source-result-identity-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, 'dsh-agent-workbench');
  mkdirSync(join(root, 'scripts'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  const put = (file, value) =>
    writeFileSync(join(root, file), typeof value === 'string' ? value : JSON.stringify(value));
  git('init', '-q');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@invalid');
  put('.gitignore', '.runtime/\n');
  put('package.json', { packageManager: 'npm@11.11.0' });
  put('package-lock.json', '{}');
  put('scripts/quality-peer-baseline.json', {
    repositories: [
      { repo: 'dsh-agent-manage', head: 'a'.repeat(40) },
      { repo: 'dsh-gea-plugin', head: 'b'.repeat(40) },
    ],
  });
  put('case.test.mjs', 'before');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  put('case.test.mjs', 'after');
  git('add', '.');
  git('commit', '-qm', 'PR');
  let head = git('rev-parse', 'HEAD');
  mkdirSync(join(root, '.runtime'));
  const plan = {
    diffBase: base,
    files: ['case.test.mjs'],
    tools: ['oxlint'],
    core: false,
    sdk: false,
    typecheck: false,
    joint: false,
    runtime: false,
    browser: false,
    build: false,
  };
  put('.runtime/source-checks-plan.json', plan);
  const eventPath = join(parent, 'event.json');
  const env = {
    GITHUB_REPOSITORY: repository,
    GITHUB_EVENT_PATH: eventPath,
    ImageOS: 'ubuntu24',
    ImageVersion: 'v1',
  };
  const event = () => writeFileSync(eventPath, JSON.stringify({ before: base, after: head }));
  event();
  const identity = sourceIdentity(root, env);
  assert.ok(identity);
  git('commit', '--amend', '-qm', 'squash');
  head = git('rev-parse', 'HEAD');
  event();
  assert.deepEqual(sourceIdentity(root, env), identity);
  assert.notDeepEqual(sourceIdentity(root, { ...env, ImageVersion: 'v2' }), identity);
  put('.runtime/source-checks-plan.json', { ...plan, files: ['other.test.mjs'] });
  assert.notDeepEqual(sourceIdentity(root, env), identity);
  put('.runtime/source-checks-plan.json', { ...plan, sdk: true });
  assert.equal(sourceIdentity(root, env), null);
  put('.runtime/source-checks-plan.json', plan);
  put('scripts/gate.mjs', 'changed');
  git('add', '.');
  git('commit', '-qm', 'gate');
  head = git('rev-parse', 'HEAD');
  event();
  assert.equal(sourceIdentity(root, env), null);
});

test('API and malformed receipt failures return to the original checks', async () => {
  const f = producer();
  assert.equal(
    (
      await reusableSource(
        f.identity,
        f.context,
        async () => {
          throw Error('HTTP_403');
        },
        () => '',
      )
    ).hit,
    false,
  );
  const run = producer();
  run.receipt.identity = null;
  assert.equal((await run.check()).hit, false);
});

test('receipt archive accepts only the digest-bound bounded JSON member', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'source-result-archive-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'source-result.json'),
    archive = join(directory, 'result.zip');
  writeFileSync(file, '{"status":"success"}');
  execFileSync('zip', ['-q', '-j', archive, file]);
  const bytes = readFileSync(archive);
  const digest = (value) => 'sha256:' + createHash('sha256').update(value).digest('hex');
  assert.equal(readSourceArchive(bytes, digest(bytes)), '{"status":"success"}');
  assert.throws(() => readSourceArchive(bytes, 'sha256:' + '0'.repeat(64)), /ARCHIVE_REJECTED/);
  const extra = join(directory, 'other.json');
  writeFileSync(extra, '{}');
  execFileSync('zip', ['-q', '-j', archive, extra]);
  const invalid = readFileSync(archive);
  assert.throws(() => readSourceArchive(invalid, digest(invalid)), /ARCHIVE_CONTENTS/);
});

function executedCandidate(size) {
  const f = producer();
  const workers = Array.from({ length: size }, (_, i) =>
    size === 1 ? 'source-checks' : 'source-checks (' + (i + 1) + ')',
  );
  const run = f.state.runs[0];
  run.run_attempt = 1;
  run.pull_requests = [];
  run.repository = { full_name: repository };
  const identity = f.identity;
  identity.checks = {
    execution: { workers, core: 'core', selection: 'selection', workflow: 'workflow' },
  };
  const step = (name) => ({ name, conclusion: 'success' });
  const names = [
    'source-plan',
    'dependency-review',
    'candidate-quality',
    ...workers,
    ...(size > 1 ? ['dependency-policy'] : []),
  ];
  const jobs = names.map((name, i) => ({
    name,
    id: i + 1,
    run_id: 12,
    run_attempt: 1,
    head_sha: 'head',
    status: 'completed',
    conclusion: 'success',
    steps:
      name === 'candidate-quality'
        ? ['Require successful applicable checks', 'Require complete source-check execution'].map(
            step,
          )
        : [
            'Check applicable repository source',
            'Run affected behavior and real TypeScript checks',
            'Store reusable tool-check receipt',
          ].map(step),
  }));
  f.state.jobs = jobs;
  const artifact = f.state.artifacts[0];
  artifact.name = 'source-result-1';
  artifact.workflow_run = { id: 12, head_sha: 'head' };
  f.receipt.attempt = 1;
  f.receipt.identity = structuredClone(identity);
  const request = async (path) => {
    if (path.includes('/jobs?filter=latest')) return { jobs, total_count: jobs.length };
    if (path.endsWith('/pulls?per_page=10')) return f.state.prs;
    if (path.includes('/git/commits/')) return f.state.commit;
    if (path.endsWith('/workflows/source-quality.yml')) return f.state.workflow;
    if (path.includes('/runs?event=')) return { workflow_runs: f.state.runs };
    if (path.includes('/artifacts?')) return { artifacts: f.state.artifacts };
    throw Error(path);
  };
  return {
    ...f,
    check: () =>
      reusableSource(identity, f.context, request, async () => JSON.stringify(f.receipt)),
  };
}

test('only successful formal execution with all exact workers can authorize a heavy result', async () => {
  for (const size of [1, 40]) {
    assert.equal((await executedCandidate(size).check()).hit, true);
    for (const mutate of [
      (f) => f.state.jobs.splice(3, 1),
      (f) => f.state.jobs.push(f.state.jobs[3]),
      (f) => (f.state.jobs[3].steps[1].conclusion = 'skipped'),
      (f) => (f.state.jobs[3].steps[2].conclusion = 'skipped'),
      (f) => (f.state.jobs[2].steps[0].conclusion = 'skipped'),
      (f) => (f.state.jobs[1].conclusion = 'cancelled'),
      (f) => (f.state.jobs[3].head_sha = 'other'),
      (f) => (f.state.artifacts[0].workflow_run.id = 777),
      (f) => (f.state.artifacts[0].workflow_run.head_sha = 'other'),
      (f) => (f.state.runs[0].repository.full_name = 'foreign'),
      (f) => (f.receipt.identity.checks.execution.core = 'other'),
      (f) => (f.receipt.identity.checks.execution.selection = 'other'),
      (f) => (f.receipt.identity.checks.execution.workflow = 'other'),
      (f) => f.receipt.identity.checks.execution.workers.pop(),
      (f) => (f.receipt.identity.tree = 'other'),
    ]) {
      const f = executedCandidate(size);
      mutate(f);
      assert.equal((await f.check()).hit, false, mutate.toString());
    }
  }
  const f = executedCandidate(40);
  f.state.jobs[2].steps[1].conclusion = 'skipped';
  assert.equal((await f.check()).hit, false);
  const g = executedCandidate(40);
  g.state.jobs.at(-1).conclusion = 'failure';
  assert.equal((await g.check()).hit, false);
});
