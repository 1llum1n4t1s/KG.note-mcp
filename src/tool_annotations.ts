import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

/**
 * MCP's tool annotations, by what a tool does. A client decides by them whether to ask the user before it calls the tool.
 *
 * `destructiveHint` is true when a tool deletes or overwrites something, `idempotentHint` when calling it again with
 * the same arguments changes nothing more. `openWorldHint` is left at its default, true, except for the tools that
 * read or change only what is on this computer.
 */
export const READS: ToolAnnotations = { readOnlyHint: true };
export const READS_LOCALLY: ToolAnnotations = { ...READS, openWorldHint: false };
export const ADDS: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
export const REPLACES: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };
export const SETS: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true };
export const SETS_LOCALLY: ToolAnnotations = { ...SETS, openWorldHint: false };
export const SHOWS: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };
