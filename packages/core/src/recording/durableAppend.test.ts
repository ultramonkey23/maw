/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendDurable } from './durableAppend.js';
import { isTermuxEnvironment } from '../config/configMediaDefaults.js';

describe('appendDurable', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'maw-durable-'));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('truncates a torn tail instead of gluing onto it', async () => {
    const file = path.join(dir, 'session.jsonl');
    await fs.writeFile(file, '{"seq":1}\n{"seq":2,"partial');
    await appendDurable(file, '{"seq":2}\n');
    expect(await fs.readFile(file, 'utf-8')).toBe('{"seq":1}\n{"seq":2}\n');
  });

  it('appends sequentially and preserves prior content', async () => {
    const file = path.join(dir, 'session.jsonl');
    await appendDurable(file, '{"seq":1}\n');
    await appendDurable(file, '{"seq":2}\n');
    expect(await fs.readFile(file, 'utf-8')).toBe('{"seq":1}\n{"seq":2}\n');
  });
});

describe('isTermuxEnvironment', () => {
  it('detects Termux by version or prefix, not by ambient vars', () => {
    expect(isTermuxEnvironment({ TERMUX_VERSION: '0.118' })).toBe(true);
    expect(
      isTermuxEnvironment({ PREFIX: '/data/data/com.termux/files/usr' }),
    ).toBe(true);
    expect(isTermuxEnvironment({ PREFIX: '/usr' })).toBe(false);
    expect(isTermuxEnvironment({})).toBe(false);
  });
});
