import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  CancelledNotificationSchema,
  isInitializeRequest,
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type JSONRPCMessage,
  type RequestId,
} from "@modelcontextprotocol/sdk/types.js";
import { osErrorCode } from "./errors.ts";
import { createRequestGuard } from "./http_guard.ts";
import { getLogger } from "./logger.ts";

const logger = getLogger("http_server");

const MCP_PATH = "/mcp";

const SESSION_HEADER = "mcp-session-id";

export interface HttpServerOptions {
  /** A name or address of this computer. A name with several addresses is listened on at all of them. */
  readonly host: string;
  /** 0 lets the OS choose one. */
  readonly port: number;
}

/** A running HTTP server. */
export interface HttpServer {
  /** The URL of the MCP endpoint. */
  readonly url: string;
  /** Stops listening and cancels the running requests. */
  close(): void;
}

/** The running requests of all clients that sent a session ID, with the function that cancels each one. */
type RunningRequests = Map<string, (message: JSONRPCMessage) => void>;

function respond(response: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers }).end(text);
}

/**
 * Lets a `notifications/cancelled`, which comes with a POST of its own, reach the server that runs the request. To be
 * called before the server is connected, so that the transport calls this first.
 */
function relayCancellations(
  server: McpServer,
  transport: StreamableHTTPServerTransport,
  request: IncomingMessage,
  response: ServerResponse,
  running: RunningRequests,
): void {
  const header = request.headers[SESSION_HEADER];
  const session = typeof header === "string" ? header : undefined;
  const keyOf = (id: RequestId): string => JSON.stringify([session, id]);
  const unanswered = new Set<RequestId>();
  const registered = new Map<RequestId, (message: JSONRPCMessage) => void>();
  const cancelledEarly = new Set<RequestId>();
  let isCancelled = false;

  const forget = (id: RequestId): void => {
    unanswered.delete(id);
    const cancel = registered.get(id);
    if (cancel !== undefined && running.get(keyOf(id)) === cancel) running.delete(keyOf(id));
  };
  const closeIfDone = (): void =>
    queueMicrotask(() => {
      if (isCancelled && unanswered.size === 0) void server.close();
    });

  response.on("close", () => {
    for (const id of registered.keys()) forget(id);
  });

  transport.onmessage = (message) => {
    if (isJSONRPCRequest(message)) {
      if (cancelledEarly.has(message.id)) {
        isCancelled = true;
        closeIfDone();
        return;
      }
      unanswered.add(message.id);
      if (isInitializeRequest(message)) {
        if (session === undefined) response.setHeader(SESSION_HEADER, randomUUID());
      } else if (session !== undefined) {
        const cancel = (notification: JSONRPCMessage): void => {
          isCancelled = true;
          unanswered.delete(message.id);
          transport.onmessage?.(notification);
          closeIfDone();
        };
        registered.set(message.id, cancel);
        running.set(keyOf(message.id), cancel);
      }
      return;
    }
    const cancelled = CancelledNotificationSchema.safeParse(message);
    const id = cancelled.data?.params.requestId;
    if (id === undefined) return;
    if (unanswered.has(id)) {
      isCancelled = true;
      forget(id);
      closeIfDone();
      return;
    }
    const cancel = session === undefined ? undefined : running.get(keyOf(id));
    cancelledEarly.add(id);
    if (cancel === undefined) return;
    running.delete(keyOf(id));
    cancel(message);
  };

  const send = transport.send.bind(transport);
  transport.send = async (message, options) => {
    await send(message, options);
    if (!(isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message)) || message.id === undefined) return;
    forget(message.id);
    closeIfDone();
  };
}

/** Answers a request with a server of its own, so that a client stays usable when this process is restarted. */
async function answer(
  server: McpServer,
  request: IncomingMessage,
  response: ServerResponse,
  running: RunningRequests,
): Promise<void> {
  response.on("close", () => void server.close());
  const transport = new StreamableHTTPServerTransport();
  relayCancellations(server, transport, request, response, running);
  await server.connect(transport as Transport);
  await transport.handleRequest(request, response);
}

async function listen(server: Server, host: string, port: number): Promise<number> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.once("error", reject);
  server.listen({ host, port, ipv6Only: isIPv6(host) }, resolve);
  await promise;
  server.off("error", reject);
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : port;
}

/**
 * Serves MCP over Streamable HTTP, checking `Host` and `Origin` at every address.
 *
 * Each request gets a server of its own. The session ID only tells which running request a cancellation means: it is
 * not checked, so that a client stays usable when this process is restarted.
 *
 * There is no authentication: everyone who can reach the port can use the tools.
 *
 * @param createMcpServer Creates the server that answers one request
 * @throws If the host is unknown, the port is in use or a setting of the check is wrong
 */
export async function startHttpServer(
  createMcpServer: () => McpServer,
  { host, port }: HttpServerOptions,
): Promise<HttpServer> {
  const refusalOf = createRequestGuard();
  const running: RunningRequests = new Map();

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { host: hostHeader = "", origin } = request.headers;
    const refusal = refusalOf({ host: hostHeader, origin, localAddress: request.socket.localAddress });
    if (refusal !== null) respond(response, refusal.status, refusal.text);
    else if (request.url?.replace(/\/?(?:\?.*)?$/, "") !== MCP_PATH) respond(response, 404, "Not Found");
    else if (request.method !== "POST") respond(response, 405, "Method Not Allowed", { Allow: "POST" });
    else await answer(createMcpServer(), request, response, running);
  };

  const servers: Server[] = [];
  const close = (): void => {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  };
  let boundPort: number | null = null;
  let unavailable: unknown;
  try {
    const addresses = await lookup(host, { all: true });
    if (addresses.length === 0) throw new Error(`The host "${host}" has no address`);
    for (const address of new Set(addresses.map((found) => found.address))) {
      const server = createServer((request, response) => {
        handle(request, response).catch((error: unknown) => {
          logger.error("Answering an HTTP request failed", error);
          response.destroy();
        });
      });
      try {
        boundPort = await listen(server, address, boundPort ?? port);
        servers.push(server);
      } catch (error) {
        if (osErrorCode(error) !== "EADDRNOTAVAIL") throw error;
        unavailable = error;
      }
    }
    if (boundPort === null) throw unavailable;
  } catch (error) {
    close();
    throw error;
  }
  return { url: `http://${isIPv6(host) ? `[${host}]` : host}:${boundPort}${MCP_PATH}`, close };
}
