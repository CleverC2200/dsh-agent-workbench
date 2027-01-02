import test from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '../../../official-latest-standard/vendor/cordis/lib/index.js';
import { HostConnectionService } from '../../../official-latest-standard/packages/client/connection/lib/index.js';
import { installDetection } from '../src/detection-backend.mjs';

test('warning list reads storage and identity on the official in-process connection', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const conn = new HostConnectionService(ctx, []);
  const seen = [];
  for (const [path, method, body] of [
    [
      '/api/gea-proof/warning/storage',
      'POST',
      { ok: true, value: { revision: '1', tasks: [], runs: [], events: [] } },
    ],
    [
      '/api/gea-html/identity',
      'GET',
      {
        status: {
          authenticated: true,
          environment: 'test',
          user: { id: 'fixture', username: 'tester' },
        },
      },
    ],
    ['/api/gea-proof/warning/scheduler', 'POST', { ok: true, value: { paused: true } }],
  ])
    ctx.effect(() =>
      conn.fetch.register({
        path,
        methods: [method],
        requestBody: 'buffered',
        fetch: async (req) => {
          seen.push(path);
          if (path.endsWith('storage')) assert.equal((await req.json()).operation, 'load');
          return Response.json(body);
        },
      }),
    );
  const { api } = await installDetection(ctx);
  const result = await api({ op: 'list' });
  assert.deepEqual(result.events, []);
  assert.deepEqual(await api({ op: 'recheck-warning-access' }), { paused: true });
  assert.ok(seen.includes('/api/gea-proof/warning/scheduler'));
  assert.ok(seen.includes('/api/gea-proof/warning/storage'));
  assert.ok(seen.includes('/api/gea-html/identity'));
});
