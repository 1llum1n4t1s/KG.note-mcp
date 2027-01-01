import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { matchesDomain, wasSent } from "../../src/investigator/filters.ts";
import { captureEntry } from "../helpers/capture.ts";

describe("matchesDomain", () => {
  test.each([
    ["the host itself", "https://note.com/", "note.com", true],
    ["a host containing the text", "https://api.note.com/v1", "note.com", true],
    ["another case", "https://NOTE.com/", "Note.COM", true],
    ["a host with a port", "http://127.0.0.1:8080/", "127.0.0.1", true],
    ["a WebSocket", "wss://note.com/socket", "note.com", true],
    ["another host", "https://example.com/", "note.com", false],
    ["a host where the dot is another character", "https://note-com.example/", "note.com", false],
    ["the text in the path and the query only", "https://example.com/note.com?u=note.com", "note.com", false],
    ["characters of a regular expression", "https://note.com/", "n.*m", false],
    ["an alternation", "https://note.com/", "note.com|example.com", false],
  ])("%s", (_name, url, domain, expected) => {
    expect(matchesDomain(url, domain)).toBe(expected);
  });
});

describe("wasSent", () => {
  test.each([
    ["network", true],
    [undefined, true],
    ["cache", false],
    ["service_worker", false],
  ] as const)("served from %p: %p", (servedFrom, expected) => {
    expect(wasSent(captureEntry({ served_from: servedFrom }))).toBe(expected);
  });
});
