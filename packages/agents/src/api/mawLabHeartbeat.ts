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
  /** Live readers allowed: session/provider/model can change mid-run. */
  sessionId: string | (() => string);
  workspace: string | (() => string);
  provider: string | (() => string);
  model: string | (() => string);
  intervalMs?: number;
  timeoutMs?: number;
  /** Undefined = totals not assembled yet: liveness beat, watermark held. */
  tokenTotals?: () => MawTokenTotals | undefined;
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

function readValue(value: string | (() => string)): string {
  return typeof value === 'function' ? value() : value;
}

/**
 * A resolved MCP call is not an ack: the Lab envelope can carry
 * ``ok: false`` (or ``isError``) inside a successful transport result.
 * Advancing the token watermark on that would silently drop the delta.
 */
function envelopeOk(value: unknown): boolean | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const ok = (value as Record<string, unknown>)['ok'];
  return typeof ok === 'boolean' ? ok : undefined;
}

function assertAcknowledged(result: unknown): void {
  if (typeof result !== 'object' || result === null) return;
  const record = result as Record<string, unknown>;
  if (
    record['isError'] === true ||
    envelopeOk(record['structuredContent']) === false
  ) {
    throw new Error('heartbeat not acknowledged');
  }
  const content = Array.isArray(record['content']) ? record['content'] : [];
  const texts = content
    .filter(
      (part): part is Record<string, unknown> =>
        typeof part === 'object' && part !== null,
    )
    .map((part) => part['text'])
    .filter((text): text is string => typeof text === 'string');
  for (const text of texts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined; // Non-JSON text carries no envelope verdict.
    }
    if (envelopeOk(parsed) === false) {
      throw new Error('heartbeat not acknowledged');
    }
  }
}

export class MawLabHeartbeat {
  private seq = 0;
  private pendingSeq: number | undefined;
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
      const totals = this.options.tokenTotals?.();
      // Clamp at zero: a totals reset (e.g. /clear) must not produce a
      // negative delta the Lab rightly rejects, poisoning every retry.
      const delta: MawTokenTotals =
        totals === undefined
          ? { ...ZERO_TOTALS }
          : {
              totalInputTokens: Math.max(
                0,
                totals.totalInputTokens - this.watermark.totalInputTokens,
              ),
              totalOutputTokens: Math.max(
                0,
                totals.totalOutputTokens - this.watermark.totalOutputTokens,
              ),
              totalCachedTokens: Math.max(
                0,
                totals.totalCachedTokens - this.watermark.totalCachedTokens,
              ),
              totalThoughtsTokens: Math.max(
                0,
                totals.totalThoughtsTokens - this.watermark.totalThoughtsTokens,
              ),
              requestCount: Math.max(
                0,
                totals.requestCount - this.watermark.requestCount,
              ),
            };
      // Reuse the pending seq/key until acked: an ack-lost retry then
      // re-acks as a Lab-side duplicate instead of double-counting.
      this.pendingSeq ??= this.seq + 1;
      const sessionId = readValue(this.options.sessionId);
      const result = await this.options.client.callNamedTool(
        tool,
        {
          session_id: sessionId,
          seq: this.pendingSeq,
          idempotency_key: `${sessionId}:${this.pendingSeq}`,
          workspace: readValue(this.options.workspace),
          provider: readValue(this.options.provider),
          model: readValue(this.options.model),
          ts: new Date().toISOString(),
          token_usage_delta: delta,
        },
        { timeout: this.options.timeoutMs ?? 10_000 },
      );
      assertAcknowledged(result);
      // Advance watermark only on acknowledged success: retries of a
      // failed beat re-send the same delta instead of double-counting.
      this.seq = this.pendingSeq;
      this.pendingSeq = undefined;
      // A liveness-only beat (totals unassembled) must not regress the
      // watermark to zero and re-send already-acked usage later.
      if (totals !== undefined) this.watermark = { ...totals };
      return true;
    } catch {
      // Rediscover next beat: the Lab server may have restarted or gained
      // the ingest tool since this name was cached.
      this.ingestTool = undefined;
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
    // Cache only a found tool: caching absence would no-op forever if
    // the Lab gains the ingest tool after this body starts.
    const found = names.find((name) => INGEST_TOOL_PATTERN.test(name));
    if (found !== undefined) this.ingestTool = found;
    return found ?? null;
  }
}

export interface MawLabHeartbeatConfig {
  getSessionId(): string;
  getTargetDir(): string;
  getProvider(): string | undefined;
  getModel(): string;
  getTokenTotals?: () => MawTokenTotals | undefined;
}

/** Structural shape of the canonical session-metrics snapshot totals. */
export interface MawTokenSnapshot {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalCachedTokens: number;
  totalThoughtsTokens: number;
  totalApiRequests: number;
}

/**
 * Adapt the session metrics owner's snapshot into heartbeat totals. The
 * reader is lazy and fail-soft: telemetry may not be assembled when the
 * MCP runtime is constructed, and a throwing/absent source yields
 * undefined (liveness-only beat) rather than invented zero usage.
 */
export function mawTokenTotalsReader(
  readSnapshot: () => MawTokenSnapshot | undefined,
): () => MawTokenTotals | undefined {
  return () => {
    let snap: MawTokenSnapshot | undefined;
    try {
      snap = readSnapshot();
    } catch {
      return undefined;
    }
    if (snap === undefined) return undefined;
    return {
      totalInputTokens: snap.totalInputTokens,
      totalOutputTokens: snap.totalOutputTokens,
      totalCachedTokens: snap.totalCachedTokens,
      totalThoughtsTokens: snap.totalThoughtsTokens,
      requestCount: snap.totalApiRequests,
    };
  };
}

/**
 * Assembly wiring: build + start the heartbeat against a lazily resolved
 * Lab client (discovery/reconnect/reload are followed, never pinned) and
 * return its stopper for the owner's subscription teardown. Session
 * identity carries a per-runtime suffix: several runtime owners can
 * exist in one process, and independent seq counters under one session
 * id would collide in the Lab store. Token totals come from the session
 * metrics owner threaded through MCP assembly; a host without one beats
 * liveness with a zero external-usage delta rather than invented usage.
 */
export function startMawLabHeartbeat(
  getLabClient: () => MawLabHeartbeatClient | undefined,
  config: MawLabHeartbeatConfig,
): () => void {
  const instance = Math.random().toString(36).slice(2, 10);
  const labClient = (): MawLabHeartbeatClient => {
    const client = getLabClient();
    if (client === undefined) throw new Error('Lab MCP client unavailable');
    return client;
  };
  const heartbeat = new MawLabHeartbeat({
    client: {
      listToolNames: (options) => labClient().listToolNames(options),
      callNamedTool: (name, args, options) =>
        labClient().callNamedTool(name, args, options),
    },
    sessionId: () => `${config.getSessionId()}:${instance}`,
    workspace: () => config.getTargetDir(),
    provider: () => config.getProvider() ?? '',
    model: () => config.getModel(),
    tokenTotals: config.getTokenTotals,
  });
  heartbeat.start();
  return () => {
    void heartbeat.stop();
  };
}
