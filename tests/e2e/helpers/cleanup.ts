import { deleteDraft } from "../../../src/api/deletion.ts";
import { errorMessage, errorTypeName, NoteAPIError } from "../../../src/errors.ts";
import { getLogger } from "../../../src/logger.ts";
import type { Session } from "../../../src/models.ts";
import { withRetry } from "./retry.ts";

const logger = getLogger("e2e/cleanup");

const HTTP_NOT_FOUND = 404;
const MAX_ATTEMPTS = 3;

/** Deletes a draft (Issue #200). A failure is only logged, so that it does not hide the one of the test. */
export async function deleteDraftWithRetry(session: Session, articleKey: string): Promise<void> {
  try {
    await withRetry(() => deleteDraft(session, articleKey), { maxAttempts: MAX_ATTEMPTS });
  } catch (error) {
    const reason = `${errorTypeName(error)}: ${errorMessage(error)}`;
    if (!(error instanceof NoteAPIError)) {
      logger.warning(`Unexpected error deleting article ${articleKey}: ${reason}`);
    } else if (error.details.status_code === HTTP_NOT_FOUND) {
      logger.debug(`Article ${articleKey} does not exist, nothing to delete`);
    } else {
      logger.warning(`Failed to delete article ${articleKey} after ${MAX_ATTEMPTS} attempts: ${reason}`);
    }
  }
}
