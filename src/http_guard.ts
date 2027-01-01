import { BlockList, isIPv6 } from "node:net";
import { z } from "zod";
import { getLogger } from "./logger.ts";

const logger = getLogger("http_guard");

const ALLOWED_HOSTS_SETTING = "FASTMCP_HTTP_ALLOWED_HOSTS";
const ALLOWED_ORIGINS_SETTING = "FASTMCP_HTTP_ALLOWED_ORIGINS";
const DEFAULT_HOSTS = ["127.0.0.1", "localhost", "::1"] as const;
const DEFAULT_PORTS: Readonly<Record<string, string>> = { http: ":80", https: ":443" };
const ORIGIN_PATTERN = /^([a-z][a-z0-9+.-]*):\/\/(\[[^\]]*\]|[^/?#@:[\]]+)(:\d+)?$/;

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

/** What a request tells about where it came from and where it goes. */
export interface RequestSource {
  readonly host: string;
  readonly origin: string | undefined;
  /** The address of this computer that the client connected to. */
  readonly localAddress: string | undefined;
}

export interface Refusal {
  readonly status: 403 | 421;
  readonly text: string;
}

/** Returns a host in lower case without its port and brackets. */
function normalizedHost(host: string): string {
  const lower = host.trim().toLowerCase();
  const bracketed = /^\[([^\]]*)\]/.exec(lower)?.[1];
  if (bracketed !== undefined) return bracketed;
  return lower.split(":").length === 2 ? lower.slice(0, lower.indexOf(":")) : lower;
}

/** Returns an origin in lower case and with its port, or as it is in lower case if it is none, such as "null". */
function normalizedOrigin(origin: string): string {
  const lower = origin.trim().replace(/\/+$/, "").toLowerCase();
  const [, scheme = "", host, port = DEFAULT_PORTS[scheme] ?? ""] = ORIGIN_PATTERN.exec(lower) ?? [];
  return host === undefined ? lower : `${scheme}://${host}${port}`;
}

function isLoopback(host: string): boolean {
  return host === "localhost" || loopback.check(host, isIPv6(host) ? "ipv6" : "ipv4");
}

/** Returns a test for texts that match one of the patterns, in which `*` and `?` stand for other characters. */
function matcher(patterns: readonly string[]): (text: string) => boolean {
  const alternatives = patterns.map((pattern) =>
    pattern
      .replace(/[\\^$+.()|[\]{}]/g, "\\$&")
      .replaceAll("*", ".*")
      .replaceAll("?", "."),
  );
  const pattern = new RegExp(`^(?:${alternatives.join("|")})$`, "s");
  return (text) => alternatives.length > 0 && pattern.test(text);
}

function listSetting(name: string): string[] {
  const text = process.env[name];
  if (!text) return [];
  try {
    return z.array(z.string()).parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`${name} must be a JSON array of texts, such as ["mymachine.local"]`, { cause: error });
  }
}

/**
 * Creates the check that keeps web pages from using the server through DNS rebinding (Issue #309).
 *
 * `Host` must be this computer's loopback name or address, the address the client connected to, or a host of
 * `FASTMCP_HTTP_ALLOWED_HOSTS`. An `Origin` must be a loopback one on a loopback `Host`, the same as `Host`, or one of
 * `FASTMCP_HTTP_ALLOWED_ORIGINS`.
 *
 * @returns A function that tells why a request is refused, or null if it is not
 * @throws If one of the settings is no JSON array of texts
 */
export function createRequestGuard(): (request: RequestSource) => Refusal | null {
  const isAllowedHost = matcher([...DEFAULT_HOSTS, ...listSetting(ALLOWED_HOSTS_SETTING).map(normalizedHost)]);
  const isAllowedOrigin = matcher(listSetting(ALLOWED_ORIGINS_SETTING).map(normalizedOrigin));
  let isWarned = false;

  return ({ host: hostHeader, origin: originHeader, localAddress }) => {
    const host = normalizedHost(hostHeader);
    if (!isAllowedHost(host) && host !== localAddress?.replace(/^::ffff:/, "")) {
      if (!isWarned) {
        logger.warning(
          `Rejected a request with Host header ${JSON.stringify(hostHeader)} (421 Misdirected Request). If this ` +
            "server is reached by another name, such as through a tunnel or reverse proxy, add that name to " +
            ALLOWED_HOSTS_SETTING,
        );
      }
      isWarned = true;
      return { status: 421, text: "Misdirected Request" };
    }
    if (!originHeader) return null;
    const origin = normalizedOrigin(originHeader);
    const originHost = ORIGIN_PATTERN.exec(origin)?.[2];
    const isAllowed =
      isAllowedOrigin(origin) ||
      (originHost !== undefined && isLoopback(normalizedHost(originHost)) && isLoopback(host)) ||
      origin === normalizedOrigin(`http://${hostHeader}`);
    return isAllowed ? null : { status: 403, text: "Forbidden Origin" };
  };
}
