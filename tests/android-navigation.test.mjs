import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const activity = await readFile(
  new URL(
    "../android/src/io/github/suns1eep1ng/codexphone/MainActivity.java",
    import.meta.url,
  ),
  "utf8",
);
const commands = await readFile(
  new URL(
    "../android/src/io/github/suns1eep1ng/codexphone/WebCommands.java",
    import.meta.url,
  ),
  "utf8",
);

function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, "missing " + signature);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return source.slice(open + 1, i);
  }
  throw Error("unbalanced braces for " + signature);
}

test("same-origin local file preview routes stay out of the app WebView", () => {
  const body = methodBody(activity, "public boolean shouldOverrideUrlLoading");
  // Full-page desktop-only local file browser/editor links must be blocked
  // with a hint instead of replacing the conversation with a dead-end page.
  for (const route of [
    '"/codex-local-browse"',
    '"/codex-local-browse/"',
    '"/codex-local-edit"',
    '"/codex-local-edit/"',
    '"/codex-local-file"',
  ])
    assert.ok(body.includes(route), "missing blocked route " + route);
  assert.ok(body.includes("电脑本地文件请在电脑上查看"));
  assert.ok(body.indexOf("codex-local-browse") < body.indexOf("return false;"));
});

test("back always walks WebView history when the page script cannot handle it", () => {
  const body = methodBody(activity, "public void onBackPressed");
  const draftCheck = body.indexOf('!"\\"draft\\"".equals(action)');
  assert.ok(draftCheck >= 0);
  const fallback = body.slice(draftCheck);
  assert.ok(fallback.includes("leavePage(target)"));
  assert.ok(!fallback.includes("moveTaskToBack(true)"));
});

test("SPA back guard only applies to the conversation document", () => {
  assert.ok(commands.includes("location.pathname!=='/'"));
  assert.ok(commands.includes("document.getElementById('app')"));
});