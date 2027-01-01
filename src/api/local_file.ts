import { ErrorCode, errorMessage, errorTypeName, NoteAPIError, osErrorCode } from "../errors.ts";

/**
 * Runs an action on a file of the user, turning the OS's refusal into an error that tells the reason.
 *
 * Whether there is such a file is checked before, with `isMissing`.
 *
 * @param filePath The path as shown in the message
 * @throws NoteAPIError INVALID_INPUT if the action throws an error of the OS
 */
export async function reportingUnreadable<T>(filePath: string, action: () => T | Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (osErrorCode(error) === null) throw error;
    const causeType = errorTypeName(error);
    throw new NoteAPIError({
      code: ErrorCode.INVALID_INPUT,
      message: `ファイルを読めません: ${filePath}（${causeType}: ${errorMessage(error)}）`,
      details: { file_path: filePath, cause_type: causeType },
      cause: error,
    });
  }
}
