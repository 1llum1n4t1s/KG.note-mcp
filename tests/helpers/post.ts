import { request } from "node:http";

/** An initialize request, which needs no answer of note.com. */
export const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "0" } },
};

export interface PostOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly message?: unknown;
  readonly method?: string;
  /** Cuts the connection when it is aborted. */
  readonly signal?: AbortSignal;
}

export interface Posted {
  readonly status: number | undefined;
  readonly text: string;
}

/** Sends a message to an MCP server on this computer. Not with `fetch`, which the tests block. */
export async function postMessage(url: string, options: PostOptions = {}): Promise<Posted> {
  const { headers = {}, message = INITIALIZE, method = "POST", signal } = options;
  const { promise, resolve, reject } = Promise.withResolvers<Posted>();
  const sent = request(
    url,
    {
      method,
      signal,
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    },
    (response) => {
      let text = "";
      response
        .setEncoding("utf8")
        .on("data", (chunk) => {
          text += chunk;
        })
        .on("end", () => resolve({ status: response.statusCode, text }))
        .on("error", reject);
    },
  );
  sent.on("error", reject).end(JSON.stringify(message));
  return await promise;
}
