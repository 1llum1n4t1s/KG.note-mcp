import { lookup } from "node:dns/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { osErrorCode } from "./errors.ts";
import { createRequestGuard } from "./http_guard.ts";
import { getLogger } from "./logger.ts";

const logger = getLogger("http_server");

const MCP_PATH = "/mcp";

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

function respond(response: ServerResponse, status: number, text: string, headers: Record<string, string> = {}): void {
  response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers }).end(text);
}

/** Answers a request with a server of its own, so that a client stays usable when this process is restarted. */
async function answer(server: McpServer, request: IncomingMessage, response: ServerResponse): Promise<void> {
  // Aborts the signal of a tool that is still running when the client leaves
  response.on("close", () => void server.close());
  const transport = new StreamableHTTPServerTransport();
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
 * Serves MCP over Streamable HTTP without sessions, checking `Host` and `Origin` at every address.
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

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { host: hostHeader = "", origin } = request.headers;
    const refusal = refusalOf({ host: hostHeader, origin, localAddress: request.socket.localAddress });
    if (refusal !== null) respond(response, refusal.status, refusal.text);
    else if (request.url?.replace(/\/?(?:\?.*)?$/, "") !== MCP_PATH) respond(response, 404, "Not Found");
    else if (request.method !== "POST") respond(response, 405, "Method Not Allowed", { Allow: "POST" });
    else await answer(createMcpServer(), request, response);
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
    for (const { address } of addresses) {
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
        // A name such as localhost may have an IPv6 address although IPv6 is turned off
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
