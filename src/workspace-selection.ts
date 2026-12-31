import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client';

import type { SessionId } from '@deepseek-ai/dsh-session/types';

export function pageWorkspace(
  ctx: Pick<Context, 'sessions' | 'workspaces'>,
  source: SessionId,
  path: string,
) {
  const owner = (id: SessionId) => {
    const list = ctx.workspaces.list.getSnapshot();
    const sessions = ctx.sessions.list.getSnapshot();
    if (
      list.phase !== 'ready' ||
      sessions.phase !== 'ready' ||
      !sessions.ids.includes(id) ||
      sessions.byId[id]?.cwd !== path ||
      list.archivedSessionIds.includes(id)
    )
      throw Error('PAGE_SESSION_WORKSPACE_MISMATCH');
    const members = list.items.filter((item) => item.sessionIds.includes(id));
    const workspace = members[0];
    if (!workspace || members.length !== 1 || workspace.path !== path)
      throw Error('PAGE_SESSION_WORKSPACE_MISMATCH');
    return workspace.workspaceId;
  };
  const workspaceId = owner(source);
  return {
    workspaceId,
    path,
    verify(id?: SessionId) {
      if (owner(source) !== workspaceId || (id && owner(id) !== workspaceId))
        throw Error('PAGE_SESSION_WORKSPACE_MISMATCH');
    },
  };
}

export async function conversationWorkspace(
  ctx: Pick<Context, 'sessions' | 'workspaces'>,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (
    ctx.workspaces.list.getSnapshot().phase !== 'ready' ||
    ctx.sessions.list.getSnapshot().phase !== 'ready'
  )
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        stopWorkspaces();
        stopSessions();
        signal.removeEventListener('abort', abort);
        if (error) reject(error);
        else resolve();
      };
      const abort = () => finish(signal.reason);
      const check = () => {
        const workspaces = ctx.workspaces.list.getSnapshot();
        const sessions = ctx.sessions.list.getSnapshot();
        if (workspaces.state === 'error') finish(Error('WORKBENCH_WORKSPACE_UNAVAILABLE'));
        else if (workspaces.phase === 'ready' && sessions.phase === 'ready') finish();
      };
      const stopWorkspaces = ctx.workspaces.list.subscribe(check);
      const stopSessions = ctx.sessions.list.subscribe(check);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      else check();
    });
  signal.throwIfAborted();
  const workspaces = ctx.workspaces.list.getSnapshot();
  const sessions = ctx.sessions.list.getSnapshot();
  const current = Object.values(sessions.byId).find((row) => (row.retainedBy.mainView ?? 0) > 0);
  let target = workspaces.items.find(
    (item) => current !== undefined && item.sessionIds.includes(current.id),
  );
  if (target) return target;
  let latest = Number.NEGATIVE_INFINITY;
  for (const workspace of workspaces.items) {
    const activity = workspace.sessionIds.reduce(
      (time, id) => Math.max(time, sessions.byId[id]?.updatedAt ?? Number.NEGATIVE_INFINITY),
      Number.NEGATIVE_INFINITY,
    );
    const time = activity === Number.NEGATIVE_INFINITY ? Date.parse(workspace.createdAt) : activity;
    if (target === undefined || time > latest) {
      target = workspace;
      latest = time;
    }
  }
  return target;
}
