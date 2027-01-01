import "../isolation.ts";
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { scriptCommand } from "../helpers/shell_script.ts";
import { makeTempDir } from "../helpers/temp_dir.ts";

const SCRIPT = join(import.meta.dir, "../../scripts/merge-pr.sh");
const BRANCH = "feat/1-sample";
const REFUSED_EXIT_CODE = 2;
const LINE = { encoding: "utf-8" } as const;

/** Stands in for gh. "pr merge" moves main of the bare repository to the squash commit, as GitHub does. */
const FAKE_GH = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_CALLS"
case "$1 $2" in
  "pr view")
    if [ -n "\${FAKE_VIEW_ERROR:-}" ]; then echo "no pull request" >&2; exit 1; fi
    printf '%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$FAKE_STATE" "$FAKE_DRAFT" "$FAKE_CROSS" "$FAKE_BASE" \\
      "$FAKE_BRANCH" "$FAKE_HEAD"
    ;;
  "pr checks")
    if [ -n "\${FAKE_DIRTY_DURING_CHECKS:-}" ]; then echo late > "$FAKE_DIRTY_DURING_CHECKS"; fi
    exit "\${FAKE_CHECKS_EXIT:-0}"
    ;;
  "pr merge")
    if [ -n "\${FAKE_MERGE_EXIT:-}" ]; then echo "head changed" >&2; exit "$FAKE_MERGE_EXIT"; fi
    git --git-dir="$FAKE_REMOTE" update-ref refs/heads/main "$FAKE_SQUASH"
    ;;
  *) echo "unexpected gh call: $*" >&2; exit 99 ;;
esac
`;

setDefaultTimeout(60_000);

interface Outcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCommand(
  command: string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<Outcome> {
  const child = Bun.spawn(command, { cwd, env: { ...env }, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { exitCode: await child.exited, stdout, stderr };
}

const posixPath = (path: string): string => path.replaceAll("\\", "/");

/** A main checkout, a worktree of the PR branch and their bare remote, in one folder. */
class Repo {
  readonly main: string;
  readonly worktree: string;
  readonly remote: string;
  readonly env: Record<string, string | undefined>;

  constructor(
    readonly folder: string,
    commits: { readonly head: string; readonly squash: string } | null = null,
  ) {
    this.main = join(folder, "main");
    this.worktree = join(folder, "worktree");
    this.remote = join(folder, "remote.git");
    this.env = {
      PATH: `${join(folder, "bin")}${delimiter}${process.env.PATH}`,
      HOME: folder,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
      FAKE_CALLS: join(folder, "gh-calls.txt"),
      FAKE_REMOTE: this.remote,
      FAKE_STATE: "OPEN",
      FAKE_DRAFT: "false",
      FAKE_CROSS: "false",
      FAKE_BASE: "main",
      FAKE_BRANCH: BRANCH,
      FAKE_HEAD: commits?.head,
      FAKE_SQUASH: commits?.squash,
    };
  }

  async git(cwd: string, ...args: string[]): Promise<string> {
    const { exitCode, stdout, stderr } = await runCommand(["git", ...args], cwd, this.env);
    if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    return stdout.trim();
  }

  run(args: readonly string[] = ["1"], cwd: string = this.worktree): Promise<Outcome> {
    return runCommand([...scriptCommand(SCRIPT), ...args], cwd, this.env);
  }

  calls(): string[] {
    const path = String(this.env.FAKE_CALLS);
    return existsSync(path) ? readFileSync(path, LINE).trimEnd().split("\n") : [];
  }

  mergeCalls(): string[] {
    return this.calls().filter((call) => call.startsWith("pr merge"));
  }

  /** Returns the branches of the main checkout or the remote. */
  async branches(repository: string): Promise<string[]> {
    return (await this.git(repository, "for-each-ref", "--format=%(refname:short)", "refs/heads")).split("\n");
  }
}

let template: Repo;
let templateCommits: { head: string; squash: string };

beforeAll(async () => {
  template = new Repo(makeTempDir());
  const { folder, main, worktree, remote } = template;
  const git = template.git.bind(template);
  const bin = join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), FAKE_GH);
  chmodSync(join(bin, "gh"), 0o755);

  await git(folder, "init", "--bare", "-b", "main", remote);
  await git(folder, "init", "-b", "main", main);
  writeFileSync(join(main, "file.txt"), "base\n");
  await git(main, "add", ".");
  await git(main, "commit", "-m", "base");
  await git(main, "remote", "add", "origin", remote);
  await git(main, "push", "origin", "main");
  await git(main, "worktree", "add", "-b", BRANCH, worktree);
  writeFileSync(join(worktree, "file.txt"), "changed\n");
  await git(worktree, "commit", "-am", "change");
  await git(worktree, "push", "origin", BRANCH);
  const head = await git(worktree, "rev-parse", "HEAD");
  const squash = await git(worktree, "commit-tree", "HEAD^{tree}", "-p", "main", "-m", "squash");
  await git(worktree, "push", "origin", `${squash}:refs/test/squash`);
  templateCommits = { head, squash };
});

/** Copies the repositories, which takes far less time than to create them, and the paths in them to the new folder. */
function copyRepo(): Repo {
  const folder = mkdtempSync(join(template.folder, "..", "merge-"));
  cpSync(template.folder, folder, { recursive: true });
  const repo = new Repo(folder, templateCommits);
  writeFileSync(join(repo.worktree, ".git"), `gitdir: ${posixPath(repo.main)}/.git/worktrees/worktree\n`);
  writeFileSync(join(repo.main, ".git/worktrees/worktree/gitdir"), `${posixPath(repo.worktree)}/.git\n`);
  const config = join(repo.main, ".git/config");
  const lines = readFileSync(config, LINE).split("\n");
  const url = `\turl = ${posixPath(repo.remote)}`;
  writeFileSync(config, lines.map((line) => (line.startsWith("\turl = ") ? url : line)).join("\n"));
  return repo;
}

describe("merge-pr.sh does not merge", () => {
  test.concurrent.each([[[]], [["abc"]], [["1", "2"]], [["--admin"]]])("with the arguments %j", async (args) => {
    const repo = copyRepo();
    const { exitCode, stderr } = await repo.run(args);
    expect(exitCode).toBe(REFUSED_EXIT_CODE);
    expect(stderr).toContain("PR");
    expect(repo.calls()).toEqual([]);
  });

  test.concurrent("a PR that cannot be read", async () => {
    const repo = copyRepo();
    repo.env.FAKE_VIEW_ERROR = "1";
    const { exitCode, stderr } = await repo.run();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("no pull request");
    expect(repo.mergeCalls()).toEqual([]);
  });

  test.concurrent.each([
    ["FAKE_STATE", "MERGED"],
    ["FAKE_STATE", "CLOSED"],
    ["FAKE_DRAFT", "true"],
    ["FAKE_CROSS", "true"],
    ["FAKE_BASE", "develop"],
  ])("a PR that is not ready: %s=%s", async (name, value) => {
    const repo = copyRepo();
    repo.env[name] = value;
    const { exitCode, stderr } = await repo.run();
    expect(exitCode).toBe(REFUSED_EXIT_CODE);
    expect(stderr).toContain(value);
    expect(repo.mergeCalls()).toEqual([]);
  });

  test.concurrent("a local branch that differs from the head of the PR", async () => {
    const repo = copyRepo();
    await repo.git(repo.worktree, "commit", "--allow-empty", "-m", "not pushed");
    const { exitCode, stderr } = await repo.run();
    expect(exitCode).toBe(REFUSED_EXIT_CODE);
    expect(stderr).toContain(BRANCH);
    expect(repo.mergeCalls()).toEqual([]);
  });

  test.concurrent.each([
    ["worktree", "file.txt"],
    ["worktree", "untracked.txt"],
    ["main", "file.txt"],
    ["main", "untracked.txt"],
  ] as const)("with uncommitted changes in %s: %s", async (place, name) => {
    const repo = copyRepo();
    const file = join(repo[place], name);
    writeFileSync(file, "work in progress\n");
    const { exitCode, stderr } = await repo.run();
    expect(exitCode).toBe(REFUSED_EXIT_CODE);
    expect(stderr).toContain(posixPath(repo[place]));
    expect(repo.mergeCalls()).toEqual([]);
    expect(readFileSync(file, LINE)).toBe("work in progress\n");
  });

  test.concurrent("with the main checkout on another branch", async () => {
    const repo = copyRepo();
    await repo.git(repo.main, "switch", "-c", "other");
    const { exitCode, stderr } = await repo.run();
    expect(exitCode).toBe(REFUSED_EXIT_CODE);
    expect(stderr).toContain("other");
    expect(repo.mergeCalls()).toEqual([]);
  });

  test.concurrent.each([1, 8])("with checks that failed or are missing: exit code %d", async (code) => {
    const repo = copyRepo();
    repo.env.FAKE_CHECKS_EXIT = String(code);
    expect((await repo.run()).exitCode).toBe(code);
    expect(repo.mergeCalls()).toEqual([]);
  });

  test.concurrent("with changes made while it waited for the checks", async () => {
    const repo = copyRepo();
    const late = join(repo.worktree, "late.txt");
    repo.env.FAKE_DIRTY_DURING_CHECKS = late;
    expect((await repo.run()).exitCode).toBe(REFUSED_EXIT_CODE);
    expect(repo.mergeCalls()).toEqual([]);
    expect(existsSync(late)).toBe(true);
  });
});

describe("merge-pr.sh", () => {
  test.concurrent.each(["worktree", "main"] as const)(
    "merges the checked head and cleans up from %s",
    async (place) => {
      const repo = copyRepo();
      const { exitCode, stderr } = await repo.run(["1"], repo[place]);
      expect(exitCode, stderr).toBe(0);
      expect(repo.mergeCalls()).toEqual([`pr merge 1 --squash --match-head-commit ${templateCommits.head}`]);
      expect(await repo.git(repo.main, "rev-parse", "main")).toBe(templateCommits.squash);
      // On Windows, the bash that was started in the worktree can keep its empty folder
      expect(existsSync(repo.worktree) ? readdirSync(repo.worktree) : []).toEqual([]);
      expect(await repo.branches(repo.main)).toEqual(["main"]);
      expect(await repo.branches(repo.remote)).toEqual(["main"]);
    },
  );

  test.skipIf(process.platform !== "win32")("cleans up the rest if a program stands in the worktree", async () => {
    const repo = copyRepo();
    const program = Bun.spawn([process.execPath, "-e", "console.log(1); await Bun.sleep(60_000)"], {
      cwd: repo.worktree,
      stdout: "pipe",
    });
    try {
      await program.stdout.getReader().read();
      const { exitCode, stdout, stderr } = await repo.run(["1"], repo.main);
      expect(exitCode, stderr).toBe(0);
      expect(stdout).toContain("空のフォルダーが残りました");
      expect(readdirSync(repo.worktree)).toEqual([]);
      expect(await repo.branches(repo.main)).toEqual(["main"]);
      expect(await repo.branches(repo.remote)).toEqual(["main"]);
    } finally {
      program.kill();
      await program.exited;
    }
  });

  test.concurrent("merges a PR without a local branch", async () => {
    const repo = copyRepo();
    await repo.git(repo.main, "worktree", "remove", repo.worktree);
    await repo.git(repo.main, "branch", "-D", BRANCH);
    const { exitCode, stderr } = await repo.run(["1"], repo.main);
    expect(exitCode, stderr).toBe(0);
    expect(await repo.branches(repo.remote)).toEqual(["main"]);
  });

  test.concurrent("keeps everything if the merge fails", async () => {
    const repo = copyRepo();
    repo.env.FAKE_MERGE_EXIT = "1";
    const { exitCode, stderr } = await repo.run();
    expect(exitCode).toBe(1);
    expect(stderr).toContain("head changed");
    expect(existsSync(repo.worktree)).toBe(true);
    expect(await repo.branches(repo.main)).toContain(BRANCH);
    expect(await repo.branches(repo.remote)).toContain(BRANCH);
  });

  test.concurrent("tells by the exit code if the PR is merged but the cleanup failed", async () => {
    const repo = copyRepo();
    await repo.git(repo.main, "worktree", "lock", repo.worktree);
    const { exitCode, stderr } = await repo.run();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("マージ済み");
    expect(repo.mergeCalls()).toHaveLength(1);
    expect(existsSync(repo.worktree)).toBe(true);
    expect(await repo.branches(repo.main)).toContain(BRANCH);
  });
});
