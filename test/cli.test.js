import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  HELP_TEXT,
  VERSION,
  parseArguments,
  run,
} from "../src/cli.js";
import { serializeReport } from "../src/core.js";
import {
  ERROR_MESSAGES,
  PathDialectError,
  safeOperationalError,
} from "../src/errors.js";

const CLI_PATH = fileURLToPath(new URL("../bin/pathdialect.js", import.meta.url));

function invokePublished(root) {
  return spawnSync(process.execPath, [CLI_PATH, "check", root], {
    encoding: "utf8",
    timeout: 15_000,
    windowsHide: true,
  });
}

function outputBuffer() {
  let value = "";
  return {
    write(chunk) {
      value += chunk;
      return true;
    },
    read() {
      return value;
    },
  };
}

async function invoke(argv, inspect = undefined) {
  const stdout = outputBuffer();
  const stderr = outputBuffer();
  const options = { stdout, stderr };
  if (inspect !== undefined) options.inspect = inspect;
  const status = await run(argv, options);
  return { status, stdout: stdout.read(), stderr: stderr.read() };
}

test("the CLI accepts only its three exact invocation forms", () => {
  assert.deepEqual(parseArguments(["--help"]), { action: "help" });
  assert.deepEqual(parseArguments(["--version"]), { action: "version" });
  assert.deepEqual(parseArguments(["check", "tree"]), {
    action: "check",
    root: "tree",
  });

  for (const argv of [
    [],
    ["help"],
    ["--help", "extra"],
    ["--version", "extra"],
    ["check"],
    ["CHECK", "tree"],
    ["check", "--"],
    ["check", "tree", "extra"],
    ["other", "tree"],
  ]) {
    assert.throws(
      () => parseArguments(argv),
      (error) => error instanceof PathDialectError
        && error.message === ERROR_MESSAGES.usage,
    );
  }
});

test("help and version have exact LF-terminated output", async () => {
  assert.equal(VERSION, "0.1.0");
  assert.equal(HELP_TEXT.endsWith("\n"), true);
  assert.equal(HELP_TEXT.includes("\r"), false);

  assert.deepEqual(await invoke(["--help"]), {
    status: 0,
    stdout: HELP_TEXT,
    stderr: "",
  });
  assert.deepEqual(await invoke(["--version"]), {
    status: 0,
    stdout: "pathdialect 0.1.0\n",
    stderr: "",
  });
});

test("a clean report exits zero and a violating report exits one", async () => {
  const clean = { profile: "portable-v1", violations: [] };
  const violating = {
    profile: "portable-v1",
    violations: [{ rule: "non-nfc", paths: ["e\u0301"] }],
  };

  assert.equal(serializeReport(clean), '{"profile":"portable-v1","violations":[]}\n');
  assert.equal(serializeReport(clean).includes("\r"), false);
  assert.deepEqual(
    await invoke(["check", "tree"], async (root) => {
      assert.equal(root, "tree");
      return clean;
    }),
    {
      status: 0,
      stdout: '{"profile":"portable-v1","violations":[]}\n',
      stderr: "",
    },
  );
  assert.deepEqual(
    await invoke(["check", "tree"], async () => violating),
    {
      status: 1,
      stdout: `${JSON.stringify(violating)}\n`,
      stderr: "",
    },
  );
});

test("invocation and operational errors use exit two with empty stdout", async () => {
  assert.deepEqual(await invoke([]), {
    status: 2,
    stdout: "",
    stderr: `pathdialect: ${ERROR_MESSAGES.usage}\n`,
  });
  assert.deepEqual(
    await invoke(["check", "tree"], async () => {
      throw new PathDialectError(ERROR_MESSAGES.depthLimit);
    }),
    {
      status: 2,
      stdout: "",
      stderr: `pathdialect: ${ERROR_MESSAGES.depthLimit}\n`,
    },
  );
});

test("unexpected errors never expose upstream messages", async () => {
  const sensitive = "UPSTREAM_SECRET_7f43c2";
  const result = await invoke(["check", "tree"], async () => {
    throw new Error(sensitive);
  });

  assert.deepEqual(result, {
    status: 2,
    stdout: "",
    stderr: `pathdialect: ${ERROR_MESSAGES.io}\n`,
  });
  assert.equal(`${result.stdout}${result.stderr}`.includes(sensitive), false);
  assert.equal(safeOperationalError(new Error(sensitive)).message, ERROR_MESSAGES.io);
});

test("published bin scans a real tree and preserves the process contract", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "pathdialect-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "portable.txt"), "contents are not inspected");

  const clean = invokePublished(root);
  assert.equal(clean.error, undefined);
  assert.equal(clean.signal, null);
  assert.equal(clean.status, 0);
  assert.equal(clean.stdout, '{"profile":"portable-v1","violations":[]}\n');
  assert.equal(clean.stderr, "");

  const decomposed = "e\u0301.txt";
  await writeFile(path.join(root, decomposed), "still not inspected");
  const violating = invokePublished(root);
  assert.equal(violating.error, undefined);
  assert.equal(violating.signal, null);
  assert.equal(violating.status, 1);
  assert.equal(
    violating.stdout,
    `${JSON.stringify({
      profile: "portable-v1",
      violations: [{ rule: "non-nfc", paths: [decomposed] }],
    })}\n`,
  );
  assert.equal(violating.stderr, "");
});
