/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { promises as fs } from 'node:fs';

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
