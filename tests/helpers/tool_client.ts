import { spyOn } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SessionManager } from "../../src/auth/session.ts";
import { type Article, ArticleStatus, createArticle, type Session } from "../../src/models.ts";
import { createServer } from "../../src/server.ts";
import { afterTest } from "./after_test.ts";
import { createSession } from "./session.ts";

/** Makes the tools find this session as the saved one, or none with null, until the test ends. */
export function useSavedSession(session: Session | null = createSession()): void {
  spyOn(SessionManager.prototype, "load").mockResolvedValue(session);
  spyOn(SessionManager.prototype, "update").mockImplementation(async function (this: SessionManager, change) {
    await this.save(change(session));
  });
}

/** Connects a client to a new server of this process until the test ends. */
export async function connectClient(): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer().connect(serverSide), client.connect(clientSide)]);
  afterTest(() => client.close());
  return client;
}

/** Creates the draft that a mocked function of `src/api` returns; its ID differs from its key. */
export function returnedDraft(fields: Partial<Article> = {}): Article {
  return createArticle({
    id: "123",
    key: "n1234567890ab",
    title: "t",
    body: "",
    status: ArticleStatus.DRAFT,
    ...fields,
  });
}
