/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect } from 'bun:test';
import { runBoundedExitCleanup } from './cliTerminalSession.js';

describe('runBoundedExitCleanup', () => {
  it('reports completion when cleanup finishes inside the bound', async () => {
    let ran = false;
    const completed = await runBoundedExitCleanup(1_000, async () => {
      ran = true;
    });
    expect(ran).toBe(true);
    expect(completed).toBe(true);
  });

  it('returns at the bound instead of awaiting a hung cleanup', async () => {
    const started = Date.now();
    const completed = await runBoundedExitCleanup(
      25,
      () => new Promise<void>(() => {}),
    );
    expect(completed).toBe(false);
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
