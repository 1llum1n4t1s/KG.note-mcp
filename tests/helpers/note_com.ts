import { spyOn } from "bun:test";

const NOTE_ORIGIN = "https://note.com";

/** What Bun's `fetch` fails with: a code of the OS or of Bun, or `TimeoutError`. */
export type FetchFailure =
  | "ECONNREFUSED"
  | "ENOTFOUND"
  | "ECONNRESET"
  | "EPROTO"
  | "ERR_PROXY_TUNNEL"
  | "Malformed_HTTP_Response"
  | "TimeoutError";

/** A request that reached the fake note.com. */
export class ReceivedRequest {
  constructor(
    readonly method: string,
    readonly url: URL,
    readonly headers: Headers,
    readonly body: Uint8Array<ArrayBuffer>,
  ) {}

  /** Such as `GET /api/v3/notes/n65f7c5929080`, without the query; with the origin for a host other than note.com. */
  get call(): string {
    const origin = this.url.origin === NOTE_ORIGIN ? "" : this.url.origin;
    return `${this.method} ${origin}${this.url.pathname}`;
  }

  get text(): string {
    return new TextDecoder().decode(this.body);
  }

  json(): unknown {
    return JSON.parse(this.text);
  }

  /** Decodes a multipart or urlencoded body. */
  async formData(): Promise<FormData> {
    return await new Response(this.body, { headers: this.headers }).formData();
  }
}

export type Answer = (request: ReceivedRequest) => Response | Promise<Response>;

/** A request stopped before it takes effect. */
export interface HeldRequest {
  /** Resolves when the request arrives. */
  readonly arrived: Promise<void>;
  /** Lets the request go on. */
  release(): void;
}

function failureOf(code: FetchFailure): Error {
  if (code === "TimeoutError") return new DOMException("The operation timed out.", "TimeoutError");
  return Object.assign(new TypeError("Unable to connect. Is the computer able to access the url?"), { code });
}

/** Answers the requests of `fetch` in place of note.com and the other servers, and keeps what was sent. */
export class NoteCom {
  /** Every request, in the order of arrival. */
  readonly requests: ReceivedRequest[] = [];
  readonly #answers = new Map<string, Answer>();
  readonly #held = new Map<string, { arrive: () => void; released: Promise<void> }>();

  /** The calls of the requests, such as `POST /api/v1/text_notes`. */
  get calls(): readonly string[] {
    return this.requests.map(({ call }) => call);
  }

  /** Answers a call with JSON. A later answer to the same call replaces it. */
  answer(call: string, json: unknown, status = 200): this {
    return this.answerWith(call, () => Response.json(json, { status }));
  }

  /** Answers a call with a body that is not JSON. */
  answerText(call: string, text: string, status = 200): this {
    return this.answerWith(call, () => new Response(text, { status }));
  }

  /** Answers a call with what a function returns. */
  answerWith(call: string, answer: Answer): this {
    this.#answers.set(call, answer);
    return this;
  }

  /** Makes a call fail without a response, as Bun's `fetch` does. */
  fail(call: string, failure: FetchFailure): this {
    return this.answerWith(call, () => {
      throw failureOf(failure);
    });
  }

  /** Stops the next request of a call before it is answered. */
  hold(call: string): HeldRequest {
    const arrival = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    this.#held.set(call, { arrive: arrival.resolve, released: release.promise });
    return { arrived: arrival.promise, release: release.resolve };
  }

  /** Returns the requests of a call. */
  requestsOf(call: string): readonly ReceivedRequest[] {
    return this.requests.filter((request) => request.call === call);
  }

  /** Returns the only request of a call, and fails if there are none or more. */
  requestOf(call: string): ReceivedRequest {
    const [request, ...others] = this.requestsOf(call);
    if (request === undefined || others.length > 0) {
      throw new Error(`Expected one ${call}, got ${this.calls.join(", ") || "no request"}`);
    }
    return request;
  }

  async receive(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const sent = new Request(input, init);
    const body = new Uint8Array(await sent.arrayBuffer());
    const request = new ReceivedRequest(sent.method, new URL(sent.url), sent.headers, body);
    this.requests.push(request);
    const held = this.#held.get(request.call);
    if (held !== undefined) {
      this.#held.delete(request.call);
      held.arrive();
      await held.released;
    }
    const answer = this.#answers.get(request.call);
    if (answer === undefined) throw new Error(`unexpected request: ${request.call}`);
    return await answer(request);
  }
}

/** Puts a fake note.com in place of `fetch` until the test ends. A request it has no answer for fails. */
export function fakeNoteCom(): NoteCom {
  const noteCom = new NoteCom();
  const fetchOfNoteCom = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    noteCom.receive(input, init);
  spyOn(globalThis, "fetch").mockImplementation(Object.assign(fetchOfNoteCom, { preconnect: (): void => {} }));
  return noteCom;
}
