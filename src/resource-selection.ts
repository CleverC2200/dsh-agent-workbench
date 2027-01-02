import type { Context } from '@deepseek-ai/cordis';
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type {} from '@deepseek-ai/dsh-api-session-controller/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types';
import type {} from '@deepseek-ai/dsh-api-remotes/client';
import { withReadyPageSession } from './page-session-core.ts';
import type { NativeAgentSession } from './workbench.ts';
import { conversationWorkspace, pageWorkspace } from './workspace-selection.ts';
export async function openNativeAgentSession(
  host: Pick<NativeResourceSelection, 'open'>,
  session: NativeAgentSession,
  signal: AbortSignal,
  beforeOpen?: () => void,
): Promise<void> {
  signal.throwIfAborted();
  await host.open(
    session.sessionId,
    undefined,
    signal,
    (projection) => {
      if (projection.preset !== session.preset) throw Error('PAGE_SESSION_PRESET_UNAVAILABLE');
      if (projection.cwd !== session.cwd) throw Error('PAGE_SESSION_RECOVERY_MISMATCH');
      beforeOpen?.();
    },
    session.draft,
  );
}

type ResourceWorkspace = { workspaceId: string; path: string; verify?(id?: SessionId): void };

export interface NativeResourceSelection {
  fetch: typeof fetch;
  pickDirectory?(): Promise<string | null>;
  workspaceCwd?(signal: AbortSignal): string | undefined | Promise<string | undefined>;
  workspace(path: string, source?: SessionId): Promise<ResourceWorkspace>;
  create(options: { workspaceId: string; agentPreset?: string }): Promise<string>;
  question?(sessionId: SessionId, signal: AbortSignal): Promise<string | undefined>;
  open(
    sessionId: string,
    skill: string | undefined,
    signal: AbortSignal,
    beforeOpen?: (session: {
      sessionId: SessionId;
      preset: string | null;
      cwd?: string;
    }) => void | Promise<void>,
    draft?: string,
  ): Promise<void>;
}
export interface ResourceSummary {
  id: string;
  label: string;
  description?: string;
  kind: 'prompt' | 'skill';
  installed: boolean;
  enabled: boolean;
  provider: string;
  skills?: string[];
  missingSkills?: string[];
  error?: string;
  interpreters?: readonly string[];
}
export async function resourceWorkspace(
  host: Pick<NativeResourceSelection, 'fetch' | 'pickDirectory' | 'workspaceCwd'>,
  signal: AbortSignal,
  cwd?: string,
): Promise<string> {
  signal.throwIfAborted();
  if (cwd?.trim()) return cwd;
  const configResponse = await host.fetch('/api/agent-workbench/config', {
    signal,
    cache: 'no-store',
  });
  if (!configResponse.ok)
    throw Object.assign(Error('WORKBENCH_WORKSPACE_UNAVAILABLE'), {
      status: configResponse.status,
    });
  const config = (await configResponse.json()) as { cwd?: unknown };
  if (typeof config.cwd === 'string' && config.cwd.trim()) return config.cwd;
  signal.throwIfAborted();
  const knownCwd = await host.workspaceCwd?.(signal);
  signal.throwIfAborted();
  if (knownCwd) return knownCwd;
  const selected = await host.pickDirectory?.();
  signal.throwIfAborted();
  if (!selected) throw Error('WORKBENCH_WORKSPACE_REQUIRED');
  return selected;
}
export async function selectResource(
  host: NativeResourceSelection,
  id: string,
  signal: AbortSignal,
  currentWorkspace?: string | ResourceWorkspace,
  beforeOpen?: (selection: {
    sessionId: SessionId;
    preset: string;
    cwd?: string;
    interpreters?: readonly string[];
  }) => void | Promise<void>,
  draft?: string,
): Promise<{ sessionId: string; preset: string }> {
  const workspace = typeof currentWorkspace === 'object' ? currentWorkspace : undefined;
  const cwd =
    workspace?.path ??
    (await resourceWorkspace(
      host,
      signal,
      typeof currentWorkspace === 'string' ? currentWorkspace : undefined,
    ));
  signal.throwIfAborted();
  const response = await host.fetch('/api/agent-manage/resources/select', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, cwd }),
    signal,
  });
  const resource = (await response.json()) as {
    preset?: unknown;
    skill?: unknown;
    interpreters?: readonly string[];
    error?: string;
  };
  if (!response.ok || typeof resource.preset !== 'string')
    throw Object.assign(Error(resource.error ?? 'RESOURCE_SELECTION_FAILED'), {
      status: response.status,
    });
  signal.throwIfAborted();
  if (!id.startsWith('skill:') && resource.preset !== id)
    throw Error('PAGE_AGENT_PRESET_NOT_ALLOWED');
  const { workspaceId, path } = workspace ?? (await host.workspace(cwd));
  signal.throwIfAborted();
  workspace?.verify?.();
  const sessionId = await host.create({ workspaceId, agentPreset: resource.preset });
  signal.throwIfAborted();
  await host.open(
    sessionId,
    typeof resource.skill === 'string' ? resource.skill : undefined,
    signal,
    async (projection) => {
      if (typeof projection.preset !== 'string' || projection.preset !== resource.preset)
        throw Error('PAGE_SESSION_PRESET_UNAVAILABLE');
      if (projection.sessionId !== sessionId || projection.cwd !== path)
        throw Error('PAGE_SESSION_RECOVERY_MISMATCH');
      workspace?.verify?.(projection.sessionId);
      await beforeOpen?.({
        sessionId: projection.sessionId,
        preset: projection.preset,
        ...(projection.cwd === undefined ? {} : { cwd: projection.cwd }),
        ...(resource.interpreters ? { interpreters: resource.interpreters } : {}),
      });
    },
    draft,
  );
  return { sessionId, preset: resource.preset };
}

export function mountNativeResourceSelection(
  ctx: Context,
  ready: (host: NativeResourceSelection | undefined) => void,
  pickDirectory?: () => Promise<string | null>,
): ReturnType<Context['inject']> {
  let active: NativeResourceSelection | undefined;
  return ctx.inject(
    ['sessions', 'workspaces', 'remote', 'remote.session', 'conversation', 'uiWorkspace'],
    (scope) => {
      const host: NativeResourceSelection = {
        fetch: (...args) => fetch(...args),
        pickDirectory: pickDirectory ?? (() => scope.uiWorkspace.pickDirectory()),
        workspaceCwd: async (signal) => (await conversationWorkspace(scope, signal))?.path,
        workspace: async (path, source) => {
          if (source) return pageWorkspace(scope, source, path);
          const list = scope.workspaces.list.getSnapshot();
          if (list.phase !== 'ready') throw Error('WORKBENCH_WORKSPACE_UNAVAILABLE');
          const matching = list.items.filter((item) => item.path === path);
          if (matching.length > 1) throw Error('PAGE_SESSION_WORKSPACE_MISMATCH');
          return matching[0] ?? scope.workspaces.create({ path });
        },
        create: async (options) => {
          const workspaceId = options.workspaceId as WorkspaceId;
          const { agentPreset } = options;
          if (agentPreset === undefined) return scope.sessions.create({ workspaceId });
          const result = await scope.remote.session.create({ workspaceId, agentPreset });
          if (!result.ok) throw Error(result.error.message);
          const { sessionId } = result.value;
          if (result.value.agentPreset !== agentPreset)
            throw Error('PAGE_SESSION_PRESET_UNAVAILABLE');
          if (!scope.sessions.list.getSnapshot().byId[sessionId]?.cwd)
            await scope.sessions.refresh();
          return sessionId;
        },
        question: async (id, signal) => {
          const reference = scope.sessions.retain(id, { source: 'agentResourceSelection', signal });
          try {
            await reference.ready;
            signal.throwIfAborted();
            const entry = reference.binding.eventSource
              .getSnapshot()
              .entries.findLast(
                (entry) =>
                  entry.type === 'event' &&
                  entry.event.type === 'user/message' &&
                  entry.event.data.source.kind === 'user',
              );
            if (entry?.type !== 'event' || entry.event.type !== 'user/message') return undefined;
            return (
              entry.event.data.content
                .filter((part) => part.type === 'text')
                .map((part) => (part.type === 'text' ? part.text : ''))
                .join('\n') || undefined
            );
          } finally {
            reference.release();
          }
        },
        open: async (id, skill, signal, beforeOpen, draft) => {
          await withReadyPageSession(
            scope,
            id as SessionId,
            signal,
            async ({ reference, projection }) => {
              if (skill || draft) {
                const input = scope.conversation.input.for(reference.binding.ctx);
                const state = input.state.getSnapshot();
                if (
                  state.draft ||
                  reference.binding.ctx.bail(reference.binding.ctx, 'slash/input-insert-text', {
                    text: `${skill ? `/${skill} ` : ''}${draft ?? ''}`,
                    span: { start: 0, end: 0, draftRev: state.draftRev },
                  }) !== true
                )
                  throw Error('RESOURCE_DRAFT_CHANGED');
              }
              signal.throwIfAborted();
              await beforeOpen?.(projection);
              signal.throwIfAborted();
              scope.uiWorkspace.openSession(id as SessionId);
            },
          );
        },
      };
      active = host;
      ready(host);
      scope.effect(() => () => {
        if (active === host) {
          active = undefined;
          ready(undefined);
        }
      });
    },
  );
}
