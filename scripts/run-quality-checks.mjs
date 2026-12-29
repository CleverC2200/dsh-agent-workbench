export function runQualityChecks(checks) {
  return checks.map(({ name, execute }) => {
    try {
      execute();
      return { name, status: 'passed' };
    } catch (error) {
      return { name, status: 'failed', error: error.message };
    }
  });
}

export function browserTestArgs(files) {
  return ['--test', files.length > 1 ? '--test-concurrency=2' : '--test-concurrency=1', ...files];
}
