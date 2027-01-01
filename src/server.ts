import { SessionManager } from "./auth/session.ts";
import { closeLoginChrome } from "./browser/chrome.ts";
import { BrowserManager } from "./browser/manager.ts";
import { captureSessions, requireFileSession } from "./investigator/core.ts";
import { registerInvestigatorTools } from "./investigator/mcp_tools.ts";
import { addAccountTools } from "./tools/account.ts";
import { addArticleTools } from "./tools/articles.ts";
import { addDeletionTools } from "./tools/deletion.ts";
import { addDraftFromFileTool } from "./tools/draft_from_file.ts";
import { addListingTool } from "./tools/listing.ts";
import { addPreviewTools } from "./tools/previews.ts";
import { addPublishingTool } from "./tools/publishing.ts";
import { ToolServer } from "./tools/tool_server.ts";
import { addUploadTools } from "./tools/uploads.ts";
import type { CloseStep } from "./utils/cleanup.ts";

/** Returns the steps that close what the tools opened, to be run when the process stops. */
export function exitCloseSteps(): CloseStep[] {
  return [
    ["Closing the login Chrome", closeLoginChrome],
    ["Closing the browser", () => BrowserManager.getInstance().close()],
    // Not limited to the investigator mode: this does nothing without an active session
    ["Closing the capture session", () => captureSessions.close()],
  ];
}

/**
 * Creates the MCP server with its tools, and those of the investigator if `INVESTIGATOR_MODE` is 1.
 *
 * What the tools open belongs to the process, not to the server: see `exitCloseSteps`.
 *
 * @throws In the investigator mode, if the place of the file session is not given
 */
export function createServer(): ToolServer {
  const server = new ToolServer();
  const sessions = new SessionManager();
  addAccountTools(server, sessions);
  addArticleTools(server, sessions);
  addUploadTools(server, sessions);
  addPreviewTools(server, sessions);
  addPublishingTool(server, sessions);
  addListingTool(server, sessions);
  addDraftFromFileTool(server, sessions);
  addDeletionTools(server, sessions);
  if (process.env.INVESTIGATOR_MODE === "1") {
    // Checked here and not in each tool: all of them, and the capture, then use the file session (Issue #405)
    requireFileSession();
    registerInvestigatorTools(server);
  }
  return server;
}
