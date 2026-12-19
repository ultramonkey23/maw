/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'bun:test';
import {
  MawLabHeartbeat,
  mawTokenTotalsReader,
  type MawTokenTotals,
} from './mawLabHeartbeat.js';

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

  it('does not advance watermark or seq on an ok:false envelope', async () => {
    const calls: Array<Record<string, unknown>> = [];
    let fail = true;
    const client = {
      async listToolNames() {
        return ['continuity_heartbeat_ingest'];
      },
      async callNamedTool(_name: string, args: Record<string, unknown>) {
        calls.push(args);
        return fail
          ? { isError: true, content: [{ type: 'text', text: '{"ok":false}' }] }
          : { structuredContent: { ok: true } };
      },
    };
    const hb = new MawLabHeartbeat({
      ...base,
      client,
      env: { MAW_LAB_MODE: 'on' },
      tokenTotals: () => ({
        totalInputTokens: 100,
        totalOutputTokens: 0,
        totalCachedTokens: 0,
        totalThoughtsTokens: 0,
        requestCount: 1,
      }),
    });
    expect(await hb.beat()).toBe(false);
    fail = false;
    expect(await hb.beat()).toBe(true);
    // Same seq/key and same delta re-sent: Lab dedupes, nothing dropped.
    expect(calls[1]['idempotency_key']).toBe(calls[0]['idempotency_key']);
    expect(calls[1]['token_usage_delta']).toStrictEqual(
      calls[0]['token_usage_delta'],
    );
  });

  it('discovers the ingest tool when the Lab gains it later', async () => {
    let tools = ['mission_state'];
    const client = {
      async listToolNames() {
        return tools;
      },
      async callNamedTool() {
        return { ok: true };
      },
    };
    const hb = new MawLabHeartbeat({
      ...base,
      client,
      env: { MAW_LAB_MODE: 'on' },
    });
    expect(await hb.beat()).toBe(false);
    tools = ['mission_state', 'continuity_heartbeat_ingest'];
    expect(await hb.beat()).toBe(true);
  });

  it('clamps delta at zero after a totals reset', async () => {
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
    totals = {
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCachedTokens: 0,
      totalThoughtsTokens: 0,
      requestCount: 0,
    };
    expect(await hb.beat()).toBe(true);
    expect(client.calls[1].args['token_usage_delta']).toStrictEqual({
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCachedTokens: 0,
      totalThoughtsTokens: 0,
      requestCount: 0,
    });
  });
  it('undefined totals beat liveness only and hold the watermark', async () => {
    const client = fakeClient(['continuity_heartbeat_ingest']);
    let totals: MawTokenTotals | undefined = {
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
    totals = undefined; // telemetry unassembled / transient read failure
    expect(await hb.beat()).toBe(true);
    expect(client.calls[1].args['token_usage_delta']).toStrictEqual({
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCachedTokens: 0,
      totalThoughtsTokens: 0,
      requestCount: 0,
    });
    totals = {
      totalInputTokens: 130,
      totalOutputTokens: 40,
      totalCachedTokens: 10,
      totalThoughtsTokens: 5,
      requestCount: 3,
    };
    expect(await hb.beat()).toBe(true);
    // Delta is from the last acked totals, not re-sent from zero.
    expect(client.calls[2].args['token_usage_delta']).toMatchObject({
      totalInputTokens: 30,
      requestCount: 1,
    });
  });

  it('mawTokenTotalsReader maps the metrics snapshot, fail-soft', () => {
    const read = mawTokenTotalsReader(() => ({
      totalInputTokens: 10,
      totalOutputTokens: 4,
      totalCachedTokens: 1,
      totalThoughtsTokens: 2,
      totalApiRequests: 3,
    }));
    expect(read()).toStrictEqual({
      totalInputTokens: 10,
      totalOutputTokens: 4,
      totalCachedTokens: 1,
      totalThoughtsTokens: 2,
      requestCount: 3,
    });
    expect(mawTokenTotalsReader(() => undefined)()).toBeUndefined();
    expect(
      mawTokenTotalsReader(() => {
        throw new Error('telemetry not assembled');
      })(),
    ).toBeUndefined();
  });
});
