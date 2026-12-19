/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'bun:test';
import { MawLabHeartbeat } from './mawLabHeartbeat.js';

function fakeClient(tools: string[]) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  return {
    calls,
    async listToolNames() {
      return tools;
    },
    async callNamedTool(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      return { ok: true };
    },
  };
}

const base = {
  sessionId: 's1',
  workspace: '/work',
  provider: 'OpenRouter',
  model: 'xiaomi/mimo-v2.6-pro',
};

describe('MawLabHeartbeat', () => {
  it('never beats outside explicit lab mode', async () => {
    const client = fakeClient(['continuity_heartbeat_ingest']);
    const hb = new MawLabHeartbeat({
      ...base,
      client,
      env: { MAW_LAB_MODE: 'off' },
    });
    expect(await hb.beat()).toBe(false);
    expect(client.calls).toHaveLength(0);
  });

  it('no-ops honestly when Lab exposes no ingest tool', async () => {
    const client = fakeClient(['mission_state', 'health']);
    const hb = new MawLabHeartbeat({
      ...base,
      client,
      env: { MAW_LAB_MODE: 'on' },
    });
    expect(await hb.beat()).toBe(false);
    expect(client.calls).toHaveLength(0);
  });

  it('sends bounded payload and token delta, watermark on ack only', async () => {
    const client = fakeClient(['continuity_heartbeat_ingest']);
    let totals = {
      totalInputTokens: 100,
      totalOutputTokens: 40,
      totalCachedTokens: 10,
      totalThoughtsTokens: 5,
      requestCount: 2,
    };
    const hb = new MawLabHeartbeat({
      ...base,
      client,
      env: { MAW_LAB_MODE: 'on' },
      tokenTotals: () => totals,
    });
    expect(await hb.beat()).toBe(true);
    totals = { ...totals, totalInputTokens: 130, requestCount: 3 };
    expect(await hb.beat()).toBe(true);
    expect(client.calls).toHaveLength(2);
    expect(client.calls[0].args['idempotency_key']).toBe('s1:1');
    expect(client.calls[1].args['token_usage_delta']).toMatchObject({
      totalInputTokens: 30,
      requestCount: 1,
    });
    expect(JSON.stringify(client.calls)).not.toContain('prompt');
  });
});
