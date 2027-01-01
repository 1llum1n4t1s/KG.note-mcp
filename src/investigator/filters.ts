import type { CaptureEntry } from "./capture_file.ts";

/**
 * Tells whether the host of a URL contains the domain as it is, ignoring case.
 *
 * The capture, analyze and export share it, so that a domain keeps the same requests everywhere.
 */
export function matchesDomain(url: string, domain: string): boolean {
  return new URL(url).hostname.toLowerCase().includes(domain.toLowerCase());
}

/** Tells whether a request reached the network, and was not answered from the cache or by a service worker. */
export function wasSent(entry: CaptureEntry): boolean {
  return entry.served_from === undefined || entry.served_from === "network";
}
