import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const digest = (value) => createHash('sha256').update(value).digest('hex');
const git = (root, ...args) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const modules = ['dsh-agent-workbench', 'dsh-agent-manage', 'dsh-gea-plugin'];
const gate = (file) =>
  file.startsWith('.github/') || (file.startsWith('scripts/') && !file.endsWith('.test.mjs'));

export function sourceIdentity(root, env = process.env) {
  const repo = basename(root);
  if (git(root, 'status', '--porcelain', '--untracked-files=no')) return null;
  const plan = read(join(root, '.runtime/source-checks-plan.json'));
  if (
    !modules.includes(repo) ||
    env.GITHUB_REPOSITORY !== `CleverC2200/${repo}` ||
    !env.ImageOS ||
    !env.ImageVersion
  )
    return null;
  const heavy =
    plan.core !== false ||
    plan.sdk !== false ||
    plan.typecheck !== false ||
    plan.joint !== false ||
    plan.runtime !== false ||
    plan.browser !== false ||
    plan.build !== false;
  if (!heavy && !Array.isArray(plan.tools)) return null;
  const event = read(env.GITHUB_EVENT_PATH);
  const base = event.pull_request?.base?.sha || event.before;
  const head = event.pull_request?.head?.sha || event.after;
  if (!/^[a-f0-9]{40}$/.test(base || '') || git(root, 'rev-parse', 'HEAD') !== head) return null;
  const diffBase = git(root, 'merge-base', base, head);
  if (diffBase !== base || plan.diffBase !== base) return null;
  const files = git(root, 'diff', '--no-renames', '--name-only', base, head)
    .split('\n')
    .filter(Boolean)
    .sort();
  if (
    !files.length ||
    files.some((file) => gate(file) && !(heavy && file === 'scripts/quality-peer-baseline.json'))
  )
    return null;
  const peers = read(join(root, 'scripts/quality-peer-baseline.json'))
    .repositories.filter((entry) => entry.repo !== repo)
    .sort((a, b) => a.repo.localeCompare(b.repo));
  let execution;
  if (heavy) {
    if (
      plan.mode !== 'source-affected' ||
      plan.workingTree ||
      plan.repo !== repo ||
      plan.head !== head ||
      plan.base !== base ||
      !Array.isArray(plan.files) ||
      !plan.files.length ||
      plan.applicability !== 'source' ||
      !modules
        .filter((name) => name !== repo)
        .every((name) => peers.some((p) => p.repo === name && /^[a-f0-9]{40}$/.test(p.head))) ||
      peers.length !== 2 ||
      !/^[a-f0-9]{64}$/.test(plan.policySha256)
    )
      return null;
    const ids = repo === 'dsh-gea-plugin' ? JSON.parse(env.SOURCE_ORIGINAL_SHARDS) : ['single'];
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.length > 40 ||
      (ids.length === 1 ? ids[0] !== 'single' : ids.some((id, index) => id !== String(index + 1)))
    )
      return null;
    const gea = repo === 'dsh-gea-plugin' ? root : join(root, '../dsh-gea-plugin');
    const core = read(join(gea, 'scripts/ci-core-policy.json')).required;
    if (core?.length !== 1 || !/^[a-f0-9]{40}$/.test(core[0].head)) return null;
    if (env.GITHUB_EVENT_NAME === 'push' && git(root, 'rev-parse', head + '^1') !== base)
      return null;
    const selection = { ...plan };
    delete selection.head;
    execution = {
      selection: digest(JSON.stringify(selection)),
      core: core[0].head,
      workflow: git(root, 'rev-parse', 'HEAD:.github/workflows/source-quality.yml'),
      workers: ids.map((id) => (id === 'single' ? 'source-checks' : 'source-checks (' + id + ')')),
    };
  }
  const lockFiles = git(root, 'ls-files')
    .split('\n')
    .filter((file) =>
      /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc)$/.test(
        file,
      ),
    )
    .sort();
  const checks = Object.fromEntries(
    [
      'files',
      'required',
      'runtimeFiles',
      'browserFiles',
      'browserFixtures',
      'runtime',
      'browser',
      'build',
      'dependencies',
      'sdk',
      'upstreams',
      'tools',
      'core',
      'staticChecks',
      'typecheck',
      'joint',
      'fullSuite',
    ].map((key) => [key, plan[key]]),
  );
  const packageManager = read(join(root, 'package.json')).packageManager;
  if (!/^(?:npm|pnpm)@\d+\.\d+\.\d+$/.test(packageManager || '')) return null;
  return {
    schemaVersion: 1,
    repository: env.GITHUB_REPOSITORY,
    tree: git(root, 'rev-parse', 'HEAD^{tree}'),
    base,
    baseTree: git(root, 'rev-parse', `${base}^{tree}`),
    files,
    peers,
    locks: Object.fromEntries(
      lockFiles.map((file) => [file, digest(readFileSync(join(root, file)))]),
    ),
    toolchain: {
      node: process.versions.node,
      abi: process.versions.modules,
      packageManager,
      platform: process.platform,
      arch: process.arch,
      imageOS: env.ImageOS,
      imageVersion: env.ImageVersion,
    },
    checks: execution ? { execution } : checks,
  };
}

function checkedAttempt(jobs, run, execution) {
  const workers = execution.workers;
  const names = ['source-plan', 'dependency-review', 'candidate-quality', ...workers];
  if (workers.length > 1) names.push('dependency-policy');
  const success = (steps, name) =>
    steps?.filter((step) => step.name === name).length === 1 &&
    steps.find((step) => step.name === name).conclusion === 'success';
  if (
    !names.every((name) => success(jobs, name)) ||
    jobs.filter((job) => job.name.startsWith('source-checks')).length !== workers.length
  )
    return;
  const selected = names.map((name) => jobs.find((job) => job.name === name));
  if (
    !selected.every(
      (job) =>
        job.run_id === run.id &&
        Number.isSafeInteger(job.run_attempt) &&
        job.run_attempt >= 1 &&
        job.run_attempt <= run.run_attempt &&
        job.status === 'completed',
    )
  )
    return;
  const final = selected[2];
  if (
    !success(final.steps, 'Require successful applicable checks') ||
    (workers.length > 1 && !success(final.steps, 'Require complete source-check execution')) ||
    selected.some((job) => job.run_attempt > final.run_attempt)
  )
    return;
  const checks = selected.slice(3, 3 + workers.length);
  if (
    !checks.every(
      (job) =>
        success(job.steps, 'Run affected behavior and real TypeScript checks') &&
        success(job.steps, 'Check applicable repository source'),
    ) ||
    !success(checks[0].steps, 'Store reusable tool-check receipt')
  )
    return;
  return checks[0].run_attempt;
}

async function findSource(identity, context, request, artifactText) {
  if (!identity || context.eventName !== 'push' || context.ref !== 'refs/heads/main')
    return { hit: false, reason: 'ineligible' };
  const prefix = `/repos/${identity.repository}`;
  const prs = await request(`${prefix}/commits/${context.sha}/pulls?per_page=10`);
  const pr = prs.find(
    (entry) =>
      entry.merged_at &&
      entry.merge_commit_sha === context.sha &&
      entry.base.ref === 'main' &&
      entry.base.repo.full_name === identity.repository &&
      entry.head.repo?.full_name === identity.repository,
  );
  if (!pr) return { hit: false, reason: 'merged-pr-missing' };
  const commit = await request(`${prefix}/git/commits/${pr.head.sha}`);
  if (commit.tree.sha !== identity.tree) return { hit: false, reason: 'tree-mismatch' };
  const workflow = await request(`${prefix}/actions/workflows/source-quality.yml`);
  const { workflow_runs: runs } = await request(
    `${prefix}/actions/workflows/source-quality.yml/runs?event=pull_request&head_sha=${pr.head.sha}&per_page=1`,
  );
  const run = runs[0];
  if (
    !run ||
    run.workflow_id !== workflow.id ||
    run.event !== 'pull_request' ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    run.head_sha !== pr.head.sha ||
    run.head_branch !== pr.head.ref ||
    run.head_repository?.full_name !== identity.repository ||
    run.path !== '.github/workflows/source-quality.yml' ||
    context.now - Date.parse(run.updated_at) < 0 ||
    context.now - Date.parse(run.updated_at) > 24 * 60 * 60 * 1000 ||
    !Number.isFinite(Date.parse(run.updated_at))
  )
    return { hit: false, reason: 'successful-current-run-missing' };
  const execution = identity.checks.execution;
  const latest = execution
    ? 'jobs?filter=latest&per_page=100'
    : 'attempts/' + run.run_attempt + '/jobs?per_page=100';
  const { jobs, total_count } = await request(prefix + '/actions/runs/' + run.id + '/' + latest);
  let producer = run.run_attempt;
  if (execution) {
    if (
      !Number.isSafeInteger(run.id) ||
      !Number.isSafeInteger(run.run_attempt) ||
      run.run_attempt < 1 ||
      total_count !== jobs.length ||
      run.repository?.full_name !== identity.repository ||
      !Number.isSafeInteger(pr.number) ||
      !Array.isArray(run.pull_requests) ||
      (run.pull_requests.length > 0 &&
        !run.pull_requests.some(
          (entry) =>
            entry.number === pr.number &&
            entry.head.sha === pr.head.sha &&
            entry.base.ref === 'main',
        )) ||
      new Set(jobs.map((job) => job.id)).size !== jobs.length ||
      jobs.some((job) => !Number.isSafeInteger(job.id) || job.head_sha !== pr.head.sha)
    )
      return { hit: false, reason: 'source-run-mismatch' };
    producer = checkedAttempt(jobs, run, execution);
    if (!producer) return { hit: false, reason: 'required-job-missing' };
    if (run.run_attempt > 1 && execution.workers.length > 1) {
      if (run.run_attempt > 5 || identity.repository !== 'CleverC2200/dsh-gea-plugin')
        return { hit: false, reason: 'retry-history-unavailable' };
      const { hostedProducerAttempt, readHostedProducerJobs } = await import(
        pathToFileURL(join(context.root, 'scripts/quality-hosted-run.mjs'))
      );
      const expected = {
        repository: identity.repository,
        runId: run.id,
        runAttempt: run.run_attempt,
        headSha: pr.head.sha,
      };
      const snapshot = {
        schemaVersion: 1,
        expected,
        jobFilter: 'latest',
        run,
        jobs,
        pagination: { complete: true, totalCount: total_count, pageCount: 1, perPage: 100 },
        producerJobs: await readHostedProducerJobs(request, expected),
      };
      const attempts = execution.workers.map((name) => hostedProducerAttempt(snapshot, name));
      producer = attempts[0];
    }
  } else {
    const required = ['source-plan', 'source-checks', 'dependency-review', 'candidate-quality'];
    if (
      required.some(
        (name) => !jobs.some((job) => job.name === name && job.conclusion === 'success'),
      )
    )
      return { hit: false, reason: 'required-job-missing' };
  }
  const { artifacts } = await request(`${prefix}/actions/runs/${run.id}/artifacts?per_page=100`);
  const matches = artifacts.filter((entry) => entry.name === `source-result-${producer}`);
  const artifact = matches[0];
  if (
    matches.length !== 1 ||
    (execution &&
      (artifact.expired !== false ||
        !Number.isSafeInteger(artifact.id) ||
        artifact.workflow_run?.id !== run.id ||
        artifact.workflow_run.head_sha !== pr.head.sha ||
        !Number.isSafeInteger(artifact.size_in_bytes) ||
        artifact.size_in_bytes < 1)) ||
    artifact.expired ||
    artifact.size_in_bytes > 65536 ||
    !/^sha256:[a-f0-9]{64}$/.test(artifact.digest || '')
  )
    return { hit: false, reason: 'receipt-missing' };
  const receipt = JSON.parse(await artifactText(artifact));
  if (
    receipt.schemaVersion !== 1 ||
    receipt.runId !== run.id ||
    receipt.attempt !== producer ||
    receipt.pr !== pr.number ||
    receipt.head !== pr.head.sha ||
    receipt.status !== 'success' ||
    JSON.stringify(receipt.identity) !== JSON.stringify(identity)
  )
    return { hit: false, reason: 'receipt-input-mismatch' };
  return {
    hit: true,
    reason: 'matching-pr-result',
    runId: run.id,
    attempt: run.run_attempt,
    pr: pr.number,
    artifactId: artifact.id,
  };
}

export async function reusableSource(...args) {
  try {
    return await findSource(...args);
  } catch (error) {
    return { hit: false, reason: `unavailable: ${error.message}` };
  }
}

async function api(path, binary = false) {
  const response = await fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${process.env.GH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error(`SOURCE_RESULT_HTTP_${response.status}`);
  return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
}

export function readSourceArchive(bytes, expectedDigest) {
  if (bytes.length > 65536 || `sha256:${digest(bytes)}` !== expectedDigest)
    throw Error('SOURCE_RESULT_ARCHIVE_REJECTED');
  const directory = mkdtempSync(join(tmpdir(), 'source-result-'));
  try {
    const archive = join(directory, 'receipt.zip');
    writeFileSync(archive, bytes);
    const options = { encoding: 'utf8', maxBuffer: 65536, timeout: 10000 };
    if (execFileSync('unzip', ['-Z1', archive], options).trim() !== 'source-result.json')
      throw Error('SOURCE_RESULT_ARCHIVE_CONTENTS');
    return execFileSync('unzip', ['-p', archive, 'source-result.json'], options);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function downloadReceipt(repository, artifact) {
  return readSourceArchive(
    await api(`/repos/${repository}/actions/artifacts/${artifact.id}/zip`, true),
    artifact.digest,
  );
}

async function main() {
  const root = process.cwd();
  const phase = process.argv[process.argv.indexOf('--phase') + 1];
  if (!['lookup', 'record'].includes(phase)) throw Error('SOURCE_RESULT_PHASE_REQUIRED');
  let decision = { hit: false, reason: 'ineligible' };
  try {
    const identity = sourceIdentity(root);
    const event = read(process.env.GITHUB_EVENT_PATH);
    if (phase === 'record') {
      if (
        identity &&
        process.env.GITHUB_EVENT_NAME === 'pull_request' &&
        event.pull_request.head.repo.full_name === identity.repository &&
        event.pull_request.base.repo.full_name === identity.repository &&
        event.pull_request.base.ref === 'main'
      ) {
        const [manager, version] = identity.toolchain.packageManager.split('@');
        const actual = execFileSync(
          manager === 'npm' ? 'npm' : 'corepack',
          manager === 'npm' ? ['--version'] : ['pnpm', '--version'],
          { encoding: 'utf8' },
        ).trim();
        if (actual !== version) throw Error('SOURCE_RESULT_MANAGER_MISMATCH');
        writeFileSync(
          join(root, '.runtime/source-result.json'),
          JSON.stringify({
            schemaVersion: 1,
            status: 'success',
            identity,
            runId: Number(process.env.GITHUB_RUN_ID),
            attempt: Number(process.env.GITHUB_RUN_ATTEMPT),
            pr: event.pull_request.number,
            head: event.pull_request.head.sha,
          }) + '\n',
        );
        if (process.env.GITHUB_OUTPUT)
          appendFileSync(process.env.GITHUB_OUTPUT, 'published=true\n');
      }
      return;
    }
    decision = await reusableSource(
      process.env.GEA_SOURCE_CHECK_SHARD ? null : identity,
      {
        root,
        eventName: process.env.GITHUB_EVENT_NAME,
        ref: process.env.GITHUB_REF,
        sha: process.env.GITHUB_SHA,
        now: Date.now(),
      },
      api,
      (artifact) => downloadReceipt(identity.repository, artifact),
    );
  } catch (error) {
    decision = { hit: false, reason: `unavailable: ${error.message}` };
  }
  writeFileSync(join(root, '.runtime/source-result-reuse.json'), JSON.stringify(decision) + '\n');
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `hit=${decision.hit}\n`);
  }
  console.log(JSON.stringify(decision));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  await main();
