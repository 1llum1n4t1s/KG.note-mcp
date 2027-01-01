const tails = new Map<string, Promise<void>>();

/** Returns how many articles are locked now. */
export function lockedArticleCount(): number {
  return tails.size;
}

/**
 * Runs an action alone among those on the same article, in the order of the calls.
 *
 * `draft_save` and the publish request replace the whole body. Without the lock, two tools called at the same time
 * read the same body, and the one that saves last drops what the other saved. Only this process is covered.
 *
 * It is not reentrant: the action must not take the lock of the same article.
 *
 * @param numericId Not the key: updating an article also takes a numeric ID, which cannot be turned into a key
 */
export async function withArticleLock<T>(numericId: string, action: () => Promise<T>): Promise<T> {
  const previous = tails.get(numericId);
  const { promise, resolve } = Promise.withResolvers<void>();
  tails.set(numericId, promise);
  try {
    await previous;
    return await action();
  } finally {
    resolve();
    if (tails.get(numericId) === promise) tails.delete(numericId);
  }
}
