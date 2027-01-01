import "../isolation.ts";
import { expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { startHttpServer } from "../../src/http_server.ts";
import { createServer } from "../../src/server.ts";
import { finishWrites } from "../../src/tools/running_writes.ts";
import { afterTest } from "../helpers/after_test.ts";
import { loadNoteResponse } from "../helpers/fixtures.ts";
import { captureLogs } from "../helpers/logs.ts";
import { fakeNoteCom } from "../helpers/note_com.ts";
import { answerPages, listedNote, noteKey } from "../helpers/note_list.ts";
import { INITIALIZE, postMessage } from "../helpers/post.ts";
import { connectClient, useSavedSession } from "../helpers/tool_client.ts";

const DELETE_ALL = { name: "note_delete_all_drafts", arguments: { confirm: true } };
const CALL = { jsonrpc: "2.0", id: 2, method: "tools/call", params: DELETE_ALL };

const deletionOf = (number: number): string => `DELETE /api/v1/notes/n/${noteKey(number)}`;

/** Starts a call of the tool and returns what ends it. */
type Start = () => Promise<() => void>;

async function callOverHttp(signal?: AbortSignal): Promise<() => void> {
  const { url, close } = await startHttpServer(createServer, { host: "127.0.0.1", port: 0 });
  afterTest(close);
  postMessage(url, { message: CALL, ...(signal && { signal }) }).catch(() => {});
  return close;
}

test.each<[string, Start]>([
  [
    "the client cancels the call",
    async () => {
      const cancel = new AbortController();
      (await connectClient()).callTool(DELETE_ALL, undefined, { signal: cancel.signal }).catch(() => {});
      return () => cancel.abort();
    },
  ],
  [
    "the server is stopped",
    async () => {
      const [client, transport] = InMemoryTransport.createLinkedPair();
      const server = createServer();
      await server.connect(transport);
      await client.send({ ...INITIALIZE, jsonrpc: "2.0" });
      await client.send({ ...CALL, jsonrpc: "2.0" });
      return () => void server.close();
    },
  ],
  [
    "the client leaves the HTTP server",
    async () => {
      const leave = new AbortController();
      await callOverHttp(leave.signal);
      return () => leave.abort();
    },
  ],
  ["the HTTP server is stopped", () => callOverHttp()],
])("no further draft is deleted after %s", async (_name, start) => {
  useSavedSession();
  const logs = captureLogs();
  const noteCom = answerPages(fakeNoteCom(), [[listedNote(1), listedNote(2), listedNote(3)]]);
  for (const number of [1, 2, 3]) noteCom.answer(deletionOf(number), loadNoteResponse("delete_note.json"));
  const first = noteCom.hold(deletionOf(1));
  const end = await start();
  await first.arrived;

  end();
  await Bun.sleep(20);
  first.release();
  await finishWrites();

  expect(noteCom.calls.filter((call) => call.startsWith("DELETE"))).toEqual([deletionOf(1)]);
  expect(logs.text).toContain("下書き3件の削除を中断しました。2件は削除していません。");
});
