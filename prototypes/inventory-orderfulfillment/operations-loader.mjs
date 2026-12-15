export function createOperationsLoader({ cache, read, changed, status, unchanged }) {
  let generation = 0,
    view = 0,
    running = 0;
  const flights = new Map(),
    queue = [];
  const stale = () => Error('授权或会话已变化');
  function pump() {
    while (running < 2 && queue.length) {
      const job = queue.shift();
      running++;
      Promise.resolve()
        .then(async () => {
          if (job.generation !== generation) throw stale();
          try {
            return await read(job.name);
          } catch (error) {
            if (job.generation !== generation) throw stale();
            if (!/GEA_SQL_UNAVAILABLE/.test(String(error.code ?? '') + ' ' + String(error.message)))
              throw error;
            return read(job.name);
          }
        })
        .then((result) => {
          if (job.generation !== generation) throw stale();
          const previous = cache.get(job.name);
          cache.set(job.name, result);
          if (!unchanged?.(job.name, previous, result)) changed(job.name);
          job.resolve(result);
        })
        .catch(job.reject)
        .finally(() => {
          running--;
          if (flights.get(job.name) === job) flights.delete(job.name);
          pump();
        });
    }
  }
  function request(name, refresh, priority) {
    if (flights.has(name)) return flights.get(name).promise;
    if (!refresh && cache.has(name)) return Promise.resolve(cache.get(name));
    const job = { name, generation, priority };
    job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
    flights.set(name, job);
    queue.push(job);
    queue.sort((a, b) => b.priority - a.priority);
    pump();
    return job.promise;
  }
  return {
    async load(names, { refresh = [] } = {}) {
      const current = generation,
        selected = ++view,
        failures = [];
      const wanted = new Set(['plan.base', ...names]);
      for (const job of queue) if (wanted.has(job.name)) job.priority = selected;
      queue.sort((a, b) => b.priority - a.priority);
      status('读取中…');
      const collect = async (name) => {
        try {
          await request(name, refresh.includes(name), selected);
        } catch (error) {
          if (current === generation && refresh.includes(name) && cache.has(name)) {
            cache.delete(name);
            changed(name);
          }
          failures.push(name + '：' + String(error.message).slice(0, 80));
        }
      };
      await Promise.all([...wanted].map(collect));
      if (current !== generation || selected !== view) return;
      status(failures.length ? '部分数据未读取：' + failures.join('；') : '已读取当前用户授权数据');
    },
    reset() {
      generation++;
      view++;
      flights.clear();
      for (const job of queue.splice(0)) job.reject(stale());
    },
  };
}
