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
 */
export async function appendDurable(
  filePath: string,
  text: string,
): Promise<void> {
  const handle = await fs.open(filePath, 'a');
  try {
    await handle.appendFile(text, 'utf-8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
