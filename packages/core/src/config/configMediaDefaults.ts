/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Termux (Android) sessions die by phantom-process/LMK kill under memory
 * pressure; a smaller recording queue bounds the heap a stalled writer can
 * pin. Explicit settings still win over these defaults.
 */
export function isTermuxEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env['TERMUX_VERSION'] !== undefined ||
    (env['PREFIX'] ?? '').includes('/com.termux/')
  );
}

const DEFAULT_QUEUE_BYTES = 16 * 1024 * 1024;
const TERMUX_QUEUE_BYTES = 4 * 1024 * 1024;

export abstract class ConfigMediaDefaults {
  getSessionRecordingQueueByteLimit(): number {
    return isTermuxEnvironment() ? TERMUX_QUEUE_BYTES : DEFAULT_QUEUE_BYTES;
  }

  getSessionPersistenceQueueByteLimit(): number {
    return isTermuxEnvironment() ? TERMUX_QUEUE_BYTES : DEFAULT_QUEUE_BYTES;
  }

  getMediaStoreQuotaByteLimit(): number {
    return 4 * 1024 * 1024 * 1024;
  }
}
