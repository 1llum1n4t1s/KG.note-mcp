import { McpServer, type RegisteredTool, type ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import {
  type CallToolRequest,
  CallToolRequestSchema,
  type CallToolResult,
  type ServerNotification,
  type ServerRequest,
  type ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { handleApiError } from "../decorators.ts";
import { errorMessage, ToolError, TransportError } from "../errors.ts";
import { getLogger } from "../logger.ts";
import { VERSION } from "../version.ts";
import { describeWrongArguments } from "./argument_errors.ts";
import { runWrite } from "./running_writes.ts";

const logger = getLogger("server");

const TEXT_OUTPUT = { result: z.string() };

/** The tools that return no text, whose results therefore have no `structuredContent`. */
const TOOLS_WITHOUT_TEXT: ReadonlySet<string> = new Set(["investigator_screenshot"]);

type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;
type Arguments = Readonly<Record<string, unknown>>;

interface Tool {
  readonly schema: z.ZodObject;
  readonly run: (args: Arguments, extra: Extra) => CallToolResult | Promise<CallToolResult>;
}

interface RawToolConfig {
  readonly description?: string;
  readonly inputSchema?: z.ZodRawShape;
  readonly annotations?: ToolAnnotations;
}

/** How a tool is shown to the clients. */
export interface TextToolConfig<Shape extends z.ZodRawShape> {
  readonly description: string;
  readonly inputSchema: Shape;
  readonly annotations: ToolAnnotations;
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** Adds the text of a result as `structuredContent`, which the output schema of the tools promises. */
function withStructuredText(result: CallToolResult): CallToolResult {
  const [first, ...rest] = result.content;
  if (first?.type !== "text" || rest.length > 0) return result;
  return { ...result, structuredContent: { result: first.text } };
}

/** Logs the failure of a tool and returns the text for the client. */
function reportedFailure(name: string, error: unknown): string {
  const failed = `Error calling tool '${name}'`;
  // The message of a ToolError is not logged: it may quote a response
  if (error instanceof ToolError) {
    logger.error(failed);
    return error.message;
  }
  logger.error(failed, error);
  if (error instanceof TransportError && error.name === "ReadTimeout") {
    return "Upstream request timed out, please retry";
  }
  return `${failed}: ${errorMessage(error)}`;
}

/**
 * The MCP server of note-mcp.
 *
 * Unlike `McpServer`, every tool refuses the arguments it does not know, and a failed call is answered with the message
 * of the `ToolError` as it is.
 */
export class ToolServer extends McpServer {
  readonly #tools = new Map<string, Tool>();

  constructor() {
    super({ name: "note-mcp", version: VERSION });
  }

  /**
   * Adds a tool that returns a text. Unless it only reads, the end of the process waits for its running calls.
   *
   * @param run Gets the checked arguments and what the SDK knows about the request, such as the signal that is aborted
   *   when the client cancels it. Its `NoteAPIError` is logged and reported as `ToolError`.
   */
  addTextTool<Shape extends z.ZodRawShape>(
    name: string,
    config: TextToolConfig<Shape>,
    run: (args: z.output<z.ZodObject<Shape>>, extra: Extra) => Promise<string>,
  ): void {
    const reported = handleApiError(name, run);
    const onlyReads = config.annotations.readOnlyHint === true;
    this.#add(name, config, async (args, extra) => {
      const call = (): Promise<string> => reported(args as z.output<z.ZodObject<Shape>>, extra);
      return { content: [{ type: "text", text: await (onlyReads ? call() : runWrite(name, call)) }] };
    });
  }

  override registerTool(name: string, config: RawToolConfig, callback: ToolCallback<z.ZodRawShape>): RegisteredTool;
  override registerTool(name: string, config: RawToolConfig, callback: ToolCallback): RegisteredTool;
  override registerTool(
    name: string,
    config: RawToolConfig,
    callback: ToolCallback<z.ZodRawShape> | ToolCallback,
  ): RegisteredTool {
    const run = callback as Tool["run"] & ToolCallback;
    return this.#add(name, config, (args, extra) => (config.inputSchema === undefined ? run(extra) : run(args, extra)));
  }

  #add(name: string, { inputSchema = {}, ...config }: RawToolConfig, run: Tool["run"]): RegisteredTool {
    const schema = z.strictObject(inputSchema);
    const outputSchema = TOOLS_WITHOUT_TEXT.has(name) ? {} : { outputSchema: TEXT_OUTPUT };
    const registered = super.registerTool(name, { ...config, ...outputSchema, inputSchema: schema }, run);
    this.#tools.set(name, { schema, run });
    this.server.setRequestHandler(CallToolRequestSchema, ({ params }, extra) => this.#call(params, extra));
    return registered;
  }

  async #call({ name, arguments: given = {} }: CallToolRequest["params"], extra: Extra): Promise<CallToolResult> {
    const tool = this.#tools.get(name);
    if (tool === undefined) return errorResult(`Unknown tool: '${name}'`);
    const args = tool.schema.safeParse(given);
    if (!args.success) {
      logger.warning(`Invalid arguments for tool '${name}'`);
      return errorResult(describeWrongArguments(name, given, args.error));
    }
    try {
      return withStructuredText(await tool.run(args.data, extra));
    } catch (error) {
      // Nobody gets the result of a cancelled call, and its end is no failure to log
      if (extra.signal.aborted && error === extra.signal.reason) return errorResult("Cancelled");
      return errorResult(reportedFailure(name, error));
    }
  }
}
