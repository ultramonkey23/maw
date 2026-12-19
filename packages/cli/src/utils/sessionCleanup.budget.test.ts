/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Config } from '@vybestack/llxprt-code-core';
import type { Settings } from '../config/settings.js';
import { cleanupExpiredSessions } from './sessionCleanup.js';

describe('cleanupExpiredSessions startup budget', () => {
  let tempDir: string;
  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cli-cleanup-budget-'));
  });
  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('returns within the budget instead of awaiting the sweep unboundedly', async () => {
    const config = {
      getSessionId: () => 'budget-session',
      getDebugMode: () => false,
    } as unknown as Config;
    const started = Date.now();
    const result = await cleanupExpiredSessions(
      config,
      {} as Settings,
      tempDir,
      async () => [],
      0,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    // Budget expiry is reported, not disguised as a completed sweep.
    expect(result.failed).toBe(1);
    expect(result.scanned).toBe(0);
  });
});
