import "../isolation.ts";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";

const SRC = join(import.meta.dir, "../../src");
const COMMENT_OR_LITERAL = /\/\*.*?\*\/|\/\/[^\n]*|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/gs;
const IMPORT = /^(?:import|export)\s(?:[^;]*?from )?"(\.[^"]+)"|import\("(\.[^"]+)"\)/gm;

/** Returns the text of every module in a folder, by its path there. */
function modulesIn(folder: string): ReadonlyMap<string, string> {
  return new Map(
    readdirSync(folder, { recursive: true, encoding: "utf8" })
      .map((path) => path.replaceAll("\\", "/"))
      .filter((path) => path.endsWith(".ts"))
      .map((path) => [path, readFileSync(join(folder, path), "utf8")]),
  );
}

const MODULES = modulesIn(SRC);

/** Returns the modules of src that a module imports, including the imports of types. */
function importsOf(module: string): readonly string[] {
  const specifiers = [...(MODULES.get(module) ?? "").matchAll(IMPORT)].map(
    ([, from, dynamic]) => from ?? dynamic ?? "",
  );
  return specifiers
    .map((specifier) => posix.join(posix.dirname(module), specifier))
    .filter((path) => MODULES.has(path));
}

/** Returns the strings of a module, with each value in a template shown as "{}". */
function stringsOf(text: string): readonly string[] {
  return [...text.matchAll(COMMENT_OR_LITERAL)]
    .map(([token]) => token)
    .filter((token) => !token.startsWith("/"))
    .map((token) => token.slice(1, -1).replace(/\$\{[^}]*\}/g, "{}"));
}

describe("each endpoint is called from one place, so that a change on note.com is fixed once", () => {
  const strings = [...MODULES]
    .filter(([path]) => !path.startsWith("investigator/"))
    .flatMap(([path, text]) => stringsOf(text).map((string) => ({ path, string })));

  test.each([
    ["GET /v3/notes/{key}", /^\/v3\/notes\/\{\}$/],
    ["POST /v1/text_notes/draft_save", /^\/v1\/text_notes\/draft_save\?.*$/],
    ["GET /v2/note_list/contents", /^\/v2\/note_list\/contents$/],
    ["DELETE /v1/notes/n/{key}", /^\/v1\/notes\/n\/\{\}$/],
    ["POST /v1/text_notes", /^\/v1\/text_notes$/],
    ["PUT /v1/text_notes/{id}", /^\/v1\/text_notes\/\{\}$/],
    ["POST /v2/notes/{key}/access_tokens", /^\/v2\/notes\/\{\}\/access_tokens$/],
    ["POST /v1/image_upload/note_eyecatch", /^\/v1\/image_upload\/note_eyecatch$/],
    ["POST /v3/images/upload/presigned_post", /^\/v3\/images\/upload\/presigned_post$/],
    ["POST /v2/attachments/upload", /^\/v2\/attachments\/upload$/],
    ["POST /v1/embed", /^\/v1\/embed$/],
    ["GET /v2/embed_by_external_api", /^\/v2\/embed_by_external_api$/],
    ["GET /api/v1/current_user", /^https:\/\/note\.com\/api\/v1\/current_user$/],
  ])("%s", (_endpoint, pattern) => {
    expect(strings.filter(({ string }) => pattern.test(string)).map(({ path }) => path)).toHaveLength(1);
  });
});

test("the formats of an article ID are checked only in note_ids.ts", () => {
  const placesOf = (pattern: RegExp, directory = ""): readonly string[] =>
    [...MODULES].filter(([path, text]) => path.startsWith(directory) && pattern.test(text)).map(([path]) => path);

  expect(placesOf(/\/\^n\[/)).toEqual(["api/note_ids.ts"]);
  expect(placesOf(/\/\^(?:\\d|\[0-9\])[+*]\$\//, "api/")).toEqual(["api/note_ids.ts"]);
});

describe("the ways to the network that tests/helpers/external_access.ts cannot block are not used", () => {
  const ROUTES: readonly RegExp[] = [
    /\bBun\s*\??\.\s*(?:fetch|FetchSession|udpSocket|s3|S3Client|redis|RedisClient|sql|SQL|postgres|WebView)\b/,
    /\bBun\s*\[\s*["'`]|=\s*Bun\s*[;,)]/,
    /^(?:import|export)\s(?!type\b)[^;]*?\bfrom\s*["']bun["']/m,
    /["'](?:ws|undici|(?:node:)?(?:dgram|worker_threads|cluster))["']/,
    /\b(?:import|require)\(\s*["']bun["']\s*\)/,
    /\bnew\s+(?:globalThis\.)?Worker\b/,
  ];
  const isUsedIn = (text: string): boolean => ROUTES.some((route) => route.test(text));

  test.each([
    'await Bun.fetch("https://note.com/")',
    "const { fetch } = Bun;",
    'Bun["fetch"](url)',
    'import { fetch } from "bun";',
    'import {\n  fetch,\n} from "bun";',
    'const { fetch } = await import("bun");',
    'import { createSocket } from "node:dgram";',
    'import WebSocket from "ws";',
    'import { request } from "undici";',
    'new Worker("x.ts")',
  ])("%j is found", (code) => {
    expect(isUsedIn(code)).toBe(true);
  });

  test.each(['import { test } from "bun:test";', 'import type { Socket } from "bun";', "Bun.spawn([])"])(
    "%j is no such way",
    (code) => {
      expect(isUsedIn(code)).toBe(false);
    },
  );

  test("in src and in the tests outside tests/e2e", () => {
    const tests = [...modulesIn(join(import.meta.dir, ".."))].filter(([path]) => !path.startsWith("e2e/"));
    const modules = [...[...MODULES].map(([path, text]) => [`src/${path}`, text] as const), ...tests];
    const found = modules.filter(([path, text]) => path !== "unit/source_structure.test.ts" && isUsedIn(text));

    expect(modules.length).toBeGreaterThan(MODULES.size);
    expect(found.map(([path]) => path)).toEqual([]);
  });
});

describe("imports (docs/development/architecture.md)", () => {
  test("no module imports itself through others (Issue #451)", () => {
    const finished = new Set<string>();
    const findCycle = (module: string, path: readonly string[]): readonly string[] => {
      if (path.includes(module)) return [...path.slice(path.indexOf(module)), module];
      if (finished.has(module)) return [];
      const cycle = importsOf(module).map((imported) => findCycle(imported, [...path, module]));
      finished.add(module);
      return cycle.find((found) => found.length > 0) ?? [];
    };

    expect([...MODULES.keys()].map((module) => findCycle(module, [])).filter((cycle) => cycle.length > 0)).toEqual([]);
  });

  test.each<[string, readonly string[]]>([
    ["responses", []],
    ["article_lock", []],
    ["local_file", []],
    ["multipart", []],
    ["embed_urls", []],
    ["client", ["multipart", "responses"]],
    ["note_ids", ["client", "responses"]],
    ["listing", ["client", "responses"]],
    ["embeds", ["client", "embed_urls", "responses"]],
    ["preview", ["client", "note_ids", "responses"]],
    ["articles", ["article_lock", "client", "embed_urls", "embeds", "note_ids", "responses"]],
    ["publishing", ["article_lock", "articles", "client", "embeds", "note_ids", "responses"]],
    ["images", ["articles", "client", "local_file", "multipart", "note_ids", "responses"]],
    ["attachments", ["articles", "client", "local_file", "responses"]],
    ["deletion", ["article_lock", "client", "listing", "note_ids", "responses"]],
  ])("api/%s.ts imports only %p of the API", (module, allowed) => {
    expect(MODULES.has(`api/${module}.ts`)).toBe(true);
    const imported = importsOf(`api/${module}.ts`).filter((path) => path.startsWith("api/"));

    expect(imported.toSorted()).toEqual(allowed.map((name) => `api/${name}.ts`));
  });

  test("the conversions import only embed_urls.ts of the API", () => {
    const imported = [...MODULES.keys()].filter((path) => path.startsWith("utils/")).flatMap(importsOf);

    expect([...new Set(imported.filter((path) => path.startsWith("api/")))]).toEqual(["api/embed_urls.ts"]);
  });

  test("no module of the API is imported lazily", () => {
    const lazy = [...MODULES].filter(([path, text]) => path.startsWith("api/") && /\bimport\(/.test(text));

    expect(lazy.map(([path]) => path)).toEqual([]);
  });
});
