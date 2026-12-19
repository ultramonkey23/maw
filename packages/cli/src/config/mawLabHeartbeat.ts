/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * MAW -> Lab continuity heartbeat producer.
 *
 * Active only in explicit lab-maw mode (MAW_LAB_MODE=on). Discovers a
 * continuity/checkpoint ingest tool from the connected Lab MCP server;
 * if the Lab exposes none, this is an honest no-op (never a local file
 * drop, never ambient attachment). Token usage deltas ride the same beat
 * as a distinct external-usage row; they are not Lab token_economy bytes.
 * Payload carries no prompt or tool content.
 */

export interface MawLabHeartbeatClient {
  listToolNames(options?: {
    timeout?: number;
    signal?: AbortSignal;
  }): Promise<string[]>;
  callNamedTool(
    name: string,
    args: Record<string, unknown>,
    options?: { timeout?: number; signal?: AbortSignal },
  ): Promise<unknown>;
}

export interface MawTokenTotals {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  totalThoughtsTokens: number;
  requestCount: number;
}

export interface MawLabHeartbeatOptions {
  client: MawLabHeartbeatClient;
  sessionId: string;
  workspace: string;
  provider: string;
  model: string;
  intervalMs?: number;
  timeoutMs?: number;
  tokenTotals?: () => MawTokenTotals;
  env?: NodeJS.ProcessEnv;
}

const INGEST_TOOL_PATTERN =
  /(continuity|checkpoint).*(ingest|record|heartbeat)|heartbeat.*(continuity|checkpoint)/i;
const ZERO_TOTALS: MawTokenTotals = {
  totalInputTokens: 0,
  totalOutputTokens: 0,
  totalCachedTokens: 0,
  totalThoughtsTokens: 0,
  requestCount: 0,
};

export class MawLabHeartbeat {
  private seq = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight = false;
  private ingestTool: string | null | undefined;
  private watermark: MawTokenTotals = { ...ZERO_TOTALS };

  constructor(private readonly options: MawLabHeartbeatOptions) {}

  get enabled(): boolean {
    return (this.options.env ?? process.env)['MAW_LAB_MODE'] === 'on';
  }

  start(): void {
    if (!this.enabled || this.timer !== undefined) return;
    const interval = this.options.intervalMs ?? 60_000;
    this.timer = setInterval(() => {
      void this.beat();
    }, interval);
    if (typeof this.timer === 'object') this.timer.unref();
    void this.beat();
  }

  async stop(): Promise<void> {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    await this.beat();
  }

  /** One heartbeat; returns true only when the Lab acknowledged it. */
  async beat(): Promise<boolean> {
    if (!this.enabled || this.inFlight) return false;
    this.inFlight = true;
    try {
      const tool = await this.resolveIngestTool();
      if (tool === null) return false;
      const totals = this.options.tokenTotals?.() ?? ZERO_TOTALS;
      const delta: MawTokenTotals = {
        totalInputTokens:
          totals.totalInputTokens - this.watermark.totalInputTokens,
        totalOutputTokens:
          totals.totalOutputTokens - this.watermark.totalOutputTokens,
        totalCachedTokens:
          totals.totalCachedTokens - this.watermark.totalCachedTokens,
        totalThoughtsTokens:
          totals.totalThoughtsTokens - this.watermark.totalThoughtsTokens,
        requestCount: totals.requestCount - this.watermark.requestCount,
      };
      this.seq += 1;
      await this.options.client.callNamedTool(
        tool,
        {
          session_id: this.options.sessionId,
          seq: this.seq,
          idempotency_key: `${this.options.sessionId}:${this.seq}`,
          workspace: this.options.workspace,
          provider: this.options.provider,
          model: this.options.model,
          ts: new Date().toISOString(),
          token_usage_delta: delta,
        },
        { timeout: this.options.timeoutMs ?? 10_000 },
      );
      // Advance watermark only on acknowledged success: retries of a
      // failed beat re-send the same delta instead of double-counting.
      this.watermark = { ...totals };
      return true;
    } catch {
      // Fail-soft: Lab absence must never break MAW.
      return false;
    } finally {
      this.inFlight = false;
    }
  }

  private async resolveIngestTool(): Promise<string | null> {
    if (this.ingestTool !== undefined) return this.ingestTool;
    const names = await this.options.client.listToolNames({
      timeout: this.options.timeoutMs ?? 10_000,
    });
    this.ingestTool =
      names.find((name) => INGEST_TOOL_PATTERN.test(name)) ?? null;
    return this.ingestTool;
  }
}
