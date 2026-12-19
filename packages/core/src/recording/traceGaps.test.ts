/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileDurable, syncDirectory } from './durableAppend.js';
import { replaySession } from './ReplayEngine.js';
import { SessionLockManager } from './SessionLockManager.js';
import {
  hasUncleanShutdownMarker,
  runningMarkerPath,
} from './durableAppend.js';
import {
  assertReplayOk,
  PROJECT_HASH,
  makeContent,
  sessionStartLine,
  contentLine,
  writeJsonlFile,
} from './__tests__/replay-test-helpers.js';

describe('maw trace gaps', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'maw-trace-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('writeFileDurable writes whole content and syncs the directory', async () => {
    const file = path.join(dir, 'snapshot.json');
    await writeFileDurable(file, '{"a":1}');
    expect(await fs.readFile(file, 'utf-8')).toBe('{"a":1}');
    await writeFileDurable(file, Buffer.from('{"a":2}'));
    expect(await fs.readFile(file, 'utf-8')).toBe('{"a":2}');
    expect(await syncDirectory(dir)).toBe(true);
  });

  it('replay surfaces a seq gap instead of silently incomplete history', async () => {
    const file = path.join(dir, 'gap.jsonl');
    await writeJsonlFile(file, [
      sessionStartLine(1),
      contentLine(2, makeContent('before', 'human')),
      contentLine(5, makeContent('after', 'ai')),
    ]);
    const result = await replaySession(file, PROJECT_HASH);
    assertReplayOk(result);
    expect(
      result.warnings.some((w) => w.includes('seq gap 3..4 missing')),
    ).toBe(true);
  });

  it('replay stays warning-free for contiguous seq', async () => {
    const file = path.join(dir, 'ok.jsonl');
    await writeJsonlFile(file, [
      sessionStartLine(1),
      contentLine(2, makeContent('a', 'human')),
      contentLine(3, makeContent('b', 'ai')),
    ]);
    const result = await replaySession(file, PROJECT_HASH);
    assertReplayOk(result);
    expect(result.warnings.some((w) => w.includes('seq gap'))).toBe(false);
  });

  it('running marker presence means unclean shutdown', async () => {
    expect(hasUncleanShutdownMarker(dir, 'sess-1')).toBe(false);
    await fs.writeFile(runningMarkerPath(dir, 'sess-1'), '{}');
    expect(hasUncleanShutdownMarker(dir, 'sess-1')).toBe(true);
  });

  it('foreign-host lock is not judged by local PID liveness', async () => {
    const lockPath = path.join(dir, 'foreign.lock');
    // Dead local PID, but the owner is another host: must stay busy
    // until the age bound, not instantly stale.
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        pid: 999999,
        hostname: 'some-other-host.invalid',
        timestamp: new Date().toISOString(),
        sessionId: 'foreign',
        ownerToken: 'x',
      }),
    );
    expect(await SessionLockManager.checkStale(lockPath)).toBe(false);
    expect(await SessionLockManager.checkStaleWithPidReuse(lockPath)).toBe(
      false,
    );
  });

  it('heartbeat-refreshed mtime keeps a >48h live lock owned', async () => {
    const lockPath = path.join(dir, 'long.lock');
    const old = new Date(Date.now() - 72 * 60 * 60 * 1000);
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        hostname: os.hostname(),
        timestamp: old.toISOString(),
        sessionId: 'long',
        ownerToken: 'x',
      }),
    );
    // Fresh mtime = recent heartbeat: not stale despite old timestamp.
    expect(await SessionLockManager.checkStaleWithPidReuse(lockPath)).toBe(
      false,
    );
    // Silence past the bound: stale even though the PID is alive
    // (PID-reuse judgement).
    await fs.utimes(lockPath, old, old);
    expect(await SessionLockManager.checkStaleWithPidReuse(lockPath)).toBe(
      true,
    );
  });

  it('acquired lock payload carries hostname', async () => {
    const handle = await SessionLockManager.acquire(dir, 'host-check');
    try {
      const payload = JSON.parse(
        await fs.readFile(handle.lockPath, 'utf-8'),
      ) as { hostname?: string };
      expect(payload.hostname).toBe(os.hostname());
    } finally {
      await handle.release();
    }
  });
});
