/**
 * The limits of the login in Chrome, in milliseconds.
 *
 * Chosen here, with these measurements on a Windows 11 PC (2027-01-01) as their lower bound. Starting took 0.5
 * seconds. After Browser.close, Chrome's child processes held the profile for up to 4.6 seconds, under full load for
 * up to 12.7 seconds. Chrome 159 that started itself again wrote its new address up to 0.3 seconds after the old
 * process had ended.
 */
export const chromeLimits = {
  /** Until the login page is open. */
  startMs: 30_000,
  /** How long another Chrome, or a page, is waited for before Chrome counts as closed. */
  exitMs: 5_000,
  /**
   * From looking whether Chrome runs until no other one has followed it. Below the limit of a close step, so that a
   * failure tells that Chrome is what did not end.
   */
  closeMs: 9_000,
  /** For deleting the profile. Below the limit of a close step, so that a failure tells which file is in use. */
  removeMs: 9_000,
  /** The same after a login that succeeded, which a failure to delete the profile would discard. */
  patientRemoveMs: 60_000,
  /** Older than this, a directory without an owner file is not one that is just being created. */
  abandonedAfterMs: 60_000,
  /** Less than this does not tell that no other Chrome follows one that was asked to close. */
  shortestWaitMs: 1_000,
  /** For one request to the DevTools port. */
  requestMs: 5_000,
  /** For one look at whether Chrome still runs, so that it can be repeated. */
  probeMs: 3_000,
  retryMs: 200,
};
