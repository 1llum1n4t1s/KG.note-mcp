const HEADLESS_ENV_VAR = "NOTE_MCP_TEST_HEADLESS";

/** Tells whether previews open no window: unless `NOTE_MCP_TEST_HEADLESS` is `false`. */
export function getHeadlessMode(): boolean {
  return process.env[HEADLESS_ENV_VAR]?.toLowerCase() !== "false";
}
