import "../isolation.ts";
import { beforeEach, describe, expect, test } from "bun:test";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { setEnv } from "../helpers/after_test.ts";
import { useFileSession } from "../helpers/capture.ts";
import { connectClient } from "../helpers/tool_client.ts";

// Written out instead of imported from src: a client decides by these hints whether to ask the user
const READS = { readOnlyHint: true };
const ADDS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
const REPLACES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false };
const SETS = { readOnlyHint: false, destructiveHint: true, idempotentHint: true };
const SETS_LOCALLY = { ...SETS, openWorldHint: false };
const SHOWS = { readOnlyHint: false, destructiveHint: false, idempotentHint: true };
const READS_LOCALLY = { readOnlyHint: true, openWorldHint: false };

interface Contract {
  readonly name: string;
  readonly required: readonly string[];
  /** The arguments that may be left out, with their defaults. */
  readonly optional: Readonly<Record<string, unknown>>;
  readonly annotations: ToolAnnotations;
}

function contract(
  name: string,
  annotations: ToolAnnotations,
  required: readonly string[] = [],
  optional: Readonly<Record<string, unknown>> = {},
): Contract {
  return { name, required, optional, annotations };
}

const NOTE_TOOLS: readonly Contract[] = [
  contract("note_login", REPLACES, [], { timeout: 300 }),
  contract("note_check_auth", READS),
  contract("note_logout", SETS_LOCALLY),
  contract("note_set_username", SETS_LOCALLY, ["username"]),
  contract("note_create_draft", ADDS, ["title", "body"], { tags: null }),
  contract("note_get_article", READS, ["article_id"]),
  contract("note_update_article", SETS, ["article_id", "title", "body"], { tags: null }),
  contract("note_upload_eyecatch", REPLACES, ["file_path", "note_id"]),
  contract("note_upload_body_image", ADDS, ["file_path"]),
  contract("note_insert_body_image", ADDS, ["file_path", "article_id"], { caption: null }),
  contract("note_insert_attachment", ADDS, ["file_path", "article_id"]),
  contract("note_show_preview", SHOWS, ["article_key"]),
  contract("note_get_preview_html", READS, ["article_key"]),
  contract("note_publish_article", REPLACES, [], {
    article_id: null,
    file_path: null,
    title: null,
    body: null,
    tags: null,
  }),
  contract("note_list_articles", READS, [], { status: null, page: 1, limit: 10 }),
  contract("note_create_from_file", ADDS, ["file_path"], { upload_images: true }),
  contract("note_delete_draft", SETS, ["article_key"], { confirm: false }),
  contract("note_delete_all_drafts", SETS, [], { confirm: false }),
];

const INVESTIGATOR_TOOLS: readonly Contract[] = [
  contract("investigator_start_capture", SHOWS, ["domain"]),
  contract("investigator_stop_capture", SETS_LOCALLY),
  contract("investigator_get_status", READS_LOCALLY),
  contract("investigator_navigate", REPLACES, ["url"]),
  contract("investigator_click", REPLACES, ["selector"]),
  contract("investigator_type", REPLACES, ["selector", "text"]),
  contract("investigator_press_key", REPLACES, ["key"]),
  contract("investigator_type_keys", REPLACES, ["text"]),
  contract("investigator_screenshot", READS),
  contract("investigator_get_page_content", READS),
  contract("investigator_get_traffic", READS_LOCALLY, [], { pattern: null }),
  contract("investigator_analyze", READS_LOCALLY, ["pattern"], { method: null }),
  contract("investigator_export", SETS_LOCALLY, ["output_path"]),
];

/** What a client sees of a tool, apart from its texts. */
function contractOf({ name, inputSchema, annotations = {} }: Tool): Contract {
  const required = inputSchema.required ?? [];
  const optional = Object.entries(inputSchema.properties ?? {})
    .filter(([argument]) => !required.includes(argument))
    .map(([argument, schema]) => [argument, "default" in schema ? schema.default : undefined]);
  return { name, required, optional: Object.fromEntries(optional), annotations };
}

let client: Client;
let tools: readonly Tool[];

beforeEach(async () => {
  setEnv("INVESTIGATOR_MODE", undefined);
  client = await connectClient();
  ({ tools } = await client.listTools());
});

test("the server has its name", () => {
  expect(client.getServerVersion()?.name).toBe("note-mcp");
});

test("the tools have their names, arguments, defaults and annotations", () => {
  expect(tools.map(contractOf)).toEqual([...NOTE_TOOLS]);
});

test("the investigator mode adds its tools to them", async () => {
  await useFileSession({ saved: false });
  setEnv("INVESTIGATOR_MODE", "1");

  const investigator = await connectClient();

  expect((await investigator.listTools()).tools.map(contractOf)).toEqual([...NOTE_TOOLS, ...INVESTIGATOR_TOOLS]);
});

test("every argument not in the schema is refused", () => {
  expect(tools.map(({ inputSchema }) => inputSchema.additionalProperties)).toEqual(tools.map(() => false));
});

/** Issue #238 */
test("no argument is internal", () => {
  const internal = ["session", "ctx", "_session_manager", "self", "extra", "signal"];
  const shown = tools.flatMap(({ inputSchema }) => [
    ...Object.keys(inputSchema.properties ?? {}),
    ...(inputSchema.required ?? []),
  ]);

  expect(shown.filter((argument) => internal.includes(argument))).toEqual([]);
});

describe("the descriptions", () => {
  test("are in Japanese", () => {
    const wrong = tools.filter(
      ({ description = "" }) => description.length <= 10 || !/[\u3040-\u30ff\u4e00-\u9fff]/u.test(description),
    );

    expect(wrong.map(({ name }) => name)).toEqual([]);
  });

  /** Issue #264 */
  test.each(["note_upload_eyecatch", "note_upload_body_image", "note_insert_body_image"])(
    "list only the formats that note.com accepts: %s",
    (name) => {
      expect(tools.find((tool) => tool.name === name)?.description).toContain("JPEG、PNG、GIF形式の画像を");
    },
  );
});
