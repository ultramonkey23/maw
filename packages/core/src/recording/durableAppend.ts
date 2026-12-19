/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  promises as fs,
  existsSync,
  writeFileSync,
  unlinkSync,
  openSync,
  fsyncSync,
  closeSync,
} from 'node:fs';
import * as path from 'node:path';

/**
 * Append text and fsync before returning, so a process kill (Android
 * phantom-process monitor, LMK) cannot lose records the caller already
 * treated as committed. Session recording and checkpoint appends share
 * this boundary; torn-tail replay remains the recovery path for a kill
 * that lands mid-append.
 *
 * Before appending, a torn tail (file not ending in a newline) is
 * truncated to the last complete line — the same prefix replay keeps —
 * so a resumed append never glues onto the fragment and corrupts the
 * next record too.
 */
export async function appendDurable(
  filePath: string,
  text: string,
): Promise<void> {
  const handle = await fs.open(filePath, 'a+');
  try {
    const { size } = await handle.stat();
    if (size > 0) {
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, size - 1);
      if (last[0] !== 0x0a) {
        await handle.truncate(await lastNewlineEnd(handle, size));
      }
    }
    await handle.appendFile(text, 'utf-8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  // A newly created file's directory entry is itself only durable after
  // the parent directory is synced; without it a power loss can drop the
  // whole recording even though every append was fsynced.
  await syncDirectory(path.dirname(filePath));
}

/**
 * Fsync a directory so creations/renames inside it survive power loss.
 * Best-effort: some platforms (Windows) cannot open/sync directories;
 * returns whether the sync actually happened.
 */
export async function syncDirectory(dirPath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    handle = await fs.open(dirPath, 'r');
    await handle.sync();
    return true;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/**
 * Write a whole file and fsync file + parent directory before returning,
 * so snapshot/persistence writes the caller treats as committed cannot
 * vanish or revert on power loss. Rename-publish callers should also
 * syncDirectory() after the rename.
 */
export async function writeFileDurable(
  filePath: string,
  data: string | Buffer,
): Promise<void> {
  const handle = await fs.open(filePath, 'w');
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await syncDirectory(path.dirname(filePath));
}

async function lastNewlineEnd(
  handle: Awaited<ReturnType<typeof fs.open>>,
  size: number,
): Promise<number> {
  const chunkSize = 64 * 1024;
  let end = size;
  while (end > 0) {
    const start = Math.max(0, end - chunkSize);
    const length = end - start;
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, start);
    const index = buffer.lastIndexOf(0x0a);
    if (index !== -1) return start + index + 1;
    end = start;
  }
  return 0;
}

/**
 * Clean-shutdown marker: `<chatsDir>/<sessionId>.running` exists while a
 * recording process is alive and is removed only by a dispose() whose
 * flush succeeded. A marker still present at resume means the previous
 * run died without flushing (kill, LMK, power loss) — surfaced as a
 * replay warning instead of looking like a clean exit.
 */
export function runningMarkerPath(chatsDir: string, sessionId: string): string {
  return path.join(chatsDir, `${sessionId}.running`);
}

export function hasUncleanShutdownMarker(
  chatsDir: string,
  sessionId: string,
): boolean {
  return existsSync(runningMarkerPath(chatsDir, sessionId));
}

export function syncDirSync(dirPath: string): void {
  let fd: number | undefined;
  try {
    fd = openSync(dirPath, 'r');
    fsyncSync(fd);
  } catch {
    // Best-effort: some platforms cannot sync directories.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Marker is diagnostic; never block recording on it. */
export function writeRunningMarkerSync(
  chatsDir: string,
  sessionId: string,
): void {
  try {
    writeFileSync(
      runningMarkerPath(chatsDir, sessionId),
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }),
    );
    syncDirSync(chatsDir);
  } catch {
    // See above.
  }
}

export function clearRunningMarkerSync(
  chatsDir: string,
  sessionId: string,
): void {
  try {
    unlinkSync(runningMarkerPath(chatsDir, sessionId));
    syncDirSync(chatsDir);
  } catch {
    // Already gone or unwritable; nothing to clear.
  }
}
