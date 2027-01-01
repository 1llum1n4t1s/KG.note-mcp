/** A failure of a capture that its user can act on. The tools and the CLI show its message as it is. */
export class CaptureError extends Error {
  override readonly name = "CaptureError";
}
