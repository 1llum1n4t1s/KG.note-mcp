import packageJson from "../package.json" with { type: "json" };

/** The version in package.json, wherever it is shown (Issue #464). */
export const VERSION: string = packageJson.version;
