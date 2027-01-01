import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { ToolError } from "../../../src/errors.ts";
import { createServer } from "../../../src/server.ts";

const TOOL_TIMEOUT_MS = 600_000;

const textResultSchema = z.object({
  content: z.tuple([z.object({ type: z.literal("text"), text: z.string() })]),
  isError: z.boolean().default(false),
});

/**
 * Calls a tool of the server as a client does, and returns its text.
 *
 * @throws {ToolError} If the tool fails
 */
export async function callTool(name: string, args: Readonly<Record<string, unknown>> = {}): Promise<string> {
  const server = createServer();
  const client = new Client({ name: "e2e", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  try {
    const result = await client.callTool({ name, arguments: { ...args } }, undefined, { timeout: TOOL_TIMEOUT_MS });
    const { content, isError } = textResultSchema.parse(result);
    if (isError) throw new ToolError(content[0].text);
    return content[0].text;
  } finally {
    await client.close();
  }
}
