import { appendFileSync } from "node:fs";
import { blockExternalAccess } from "../helpers/external_access.ts";
import { loadNoteResponse } from "../helpers/fixtures.ts";

blockExternalAccess();

const sentFile = process.env.NOTE_MCP_TEST_SENT_FILE;
/** Where the server writes that the creation of a draft was requested, which is then answered after half a second. */
const creatingFile = process.env.NOTE_MCP_TEST_CREATING_FILE;
if (sentFile !== undefined) {
  /** Answers only the requests that save a draft, and keeps what they send. */
  const fetch = async (url: string, { body }: RequestInit): Promise<Response> => {
    const { pathname } = new URL(url);
    if (pathname === "/api/v1/text_notes") {
      if (creatingFile !== undefined) {
        appendFileSync(creatingFile, "creating");
        await Bun.sleep(500);
      }
      return Response.json(loadNoteResponse("create_note.json"));
    }
    if (pathname !== "/api/v1/text_notes/draft_save") throw new Error(`Unexpected request: ${url}`);
    appendFileSync(sentFile, `${String(body)}\n`);
    return Response.json(loadNoteResponse("draft_save.json"));
  };
  Reflect.set(globalThis, "fetch", fetch);
}

await import("../../src/main.ts");
