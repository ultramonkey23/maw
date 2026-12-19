/**
 * @license
 * Copyright 2026 Vybestack LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';

export type McpNamedToolOptions = { timeout?: number; signal?: AbortSignal };

/**
 * Non-model named tool call for host-owned producers (e.g. MAW Lab
 * continuity heartbeat). Callers supply the same capability authorization
 * discovery uses; model tool execution must not route through here.
 */
export async function callNamedMcpTool(
  client: Client,
  isAuthorized: () => boolean,
  name: string,
  args: Record<string, unknown>,
  options?: McpNamedToolOptions,
): Promise<unknown> {
  if (!isAuthorized()) throw new Error('MCP capability not authorized');
  const result: unknown = await client.callTool(
    { name, arguments: args },
    undefined,
    options,
  );
  if (!isAuthorized()) throw new Error('MCP capability not authorized');
  return result;
}

export async function listMcpToolNames(
  client: Client,
  isAuthorized: () => boolean,
  options?: McpNamedToolOptions,
): Promise<string[]> {
  if (!isAuthorized()) throw new Error('MCP capability not authorized');
  const result = await client.listTools(undefined, options);
  return result.tools.map((tool) => tool.name);
}

export function registerMcpNotificationHandlers(
  client: Client,
  serverName: string,
  log: (message: string) => void,
  onToolsChanged: () => Promise<void>,
  onResourcesChanged: () => Promise<void>,
): void {
  const capabilities = client.getServerCapabilities();
  if (capabilities?.tools?.listChanged === true) {
    log(
      `Server '${serverName}' supports tool updates. Listening for changes...`,
    );
    client.setNotificationHandler(
      ToolListChangedNotificationSchema,
      async () => {
        log(` Received tool update notification from '${serverName}'`);
        await onToolsChanged();
      },
    );
  }
  if (capabilities?.resources?.listChanged === true) {
    log(
      `Server '${serverName}' supports resource updates. Listening for changes...`,
    );
    client.setNotificationHandler(
      ResourceListChangedNotificationSchema,
      async () => {
        log(` Received resource update notification from '${serverName}'`);
        await onResourcesChanged();
      },
    );
  }
}
