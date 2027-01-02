import { warningOwnerDirectory } from './warning-recipient-routing.mjs';

export function createWhitelistStore(ctx) {
  let revision, directoryId;
  const invoke = async (body, signal) => {
    const response = await ctx.connection.createSharedFetchHandler('/api').fetch(
      new Request('http://host/api/gea-proof/warning/storage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      }),
      ctx.connection.browserPeer,
    );
    const result = await response.json();
    if (!response.ok || result.ok !== true) {
      const error = result.error;
      const details = error?.details;
      const reason = details?.failure?.reasonCode || details?.upstreamCode;
      const requestId = details?.requestId || details?.traceId;
      const message = (error?.message || '').replace(/^GEA_HTTP_200\s*[：:]?\s*/, '');
      const diagnostic = [
        /^[A-Z][A-Z_0-9]{2,60}$/.test(reason ?? '') ? reason : '',
        /^[A-Za-z0-9-]{8,100}$/.test(requestId ?? '') ? '请求编号 ' + requestId : '',
      ].filter(Boolean);
      throw Object.assign(Error([message || '预警白名单接口不可用', ...diagnostic].join(' · ')), {
        code: error?.code || 'WARNING_STORAGE_FAILED',
      });
    }
    return result.value;
  };
  return {
    authority: invoke,
    scopes: (kind) => invoke({ operation: 'scope-directory', kind }),
    ownerDirectory: {
      async load() {
        const value = await invoke({ operation: 'directory-load' });
        directoryId = value.directoryId;
        return value.revision === 0 && value.owners.length === 0
          ? { ...value, owners: warningOwnerDirectory() }
          : value;
      },
      save: (revision, owners, expectedDirectoryId = directoryId) => {
        if (!expectedDirectoryId) throw Error('请先读取责任人配置');
        return invoke({
          operation: 'directory-save',
          directoryId: expectedDirectoryId,
          revision,
          owners,
        });
      },
    },
    async load() {
      const value = await invoke({ operation: 'load' });
      revision = value.revision;
      return { tasks: value.tasks, runs: value.runs, events: value.events };
    },
    async save(state) {
      if (!revision) throw Error('请先从白名单接口读取预警记录');
      const result = await invoke({ operation: 'save', state, expectedRevision: revision });
      if (result.saved !== true || typeof result.revision !== 'string')
        throw Error('预警保存回执不完整');
      revision = result.revision;
    },
    async close() {},
  };
}
