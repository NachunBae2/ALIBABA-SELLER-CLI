import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("Amy is the product name on every workspace screen and in help", async () => {
  for (const path of ["workspace/agent.html", "workspace/agent.js", "workspace/index.html",
    "workspace/trial.html", "lib/cli.mjs", "README.md", "docs/AMY.md"]) {
    assert.doesNotMatch(await readFile(path, "utf8"), /seller ops/i, path);
  }
});
