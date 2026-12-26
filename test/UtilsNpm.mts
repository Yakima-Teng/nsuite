import assert from "node:assert/strict";
import test from "node:test";
import childProcess from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import timers from "node:timers/promises";
import { publishNpmPackage, syncNpmMirror } from "#lib/UtilsNpm";

const pkg = { name: "nsuite", version: "1.0.0" };

test("publish isolates credentials and cleans up on success and failure", async (t) => {
  const token = "mock-token";
  let config = "";
  let fail = false;
  t.mock.method(
    childProcess,
    "execSync",
    (cmd: string, opts: childProcess.ExecSyncOptions) => {
      assert.match(cmd, /npm publish/);
      assert.ok(!cmd.includes(token));
      assert.equal(opts.env?.NPM_TOKEN, token);
      config = opts.env!.npm_config_userconfig!;
      assert.equal(
        readFileSync(config, "utf8").trim(),
        "//registry.npmjs.org/:_authToken=${NPM_TOKEN}",
      );
      if (fail) throw new Error("publish failed");
    },
  );
  const cwd = process.cwd();
  await assert.rejects(publishNpmPackage({ cwd, token: "" }), /NPM_TOKEN/);
  const info = await publishNpmPackage({ cwd, token });
  assert.equal(info.name, "nsuite");
  assert.ok(!existsSync(config));
  fail = true;
  await assert.rejects(publishNpmPackage({ cwd, token }), /publish failed/);
  assert.ok(!existsSync(config));
});

test("sync validates options before requests", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () => {
    throw new Error("unexpected fetch");
  });
  for (const timeout of [
    0,
    -1,
    1.5,
    Infinity,
    NaN,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    await assert.rejects(
      syncNpmMirror({ ...pkg, npmTimeoutMs: timeout }),
      RangeError,
    );
    await assert.rejects(
      syncNpmMirror({ ...pkg, mirrorTimeoutMs: timeout }),
      RangeError,
    );
  }
  for (const mirrorRegistry of [
    "bad",
    "ftp://example.org",
    "https://a:b@example.org",
    "https://example.org/?q",
    "https://example.org/#id",
  ])
    await assert.rejects(syncNpmMirror({ ...pkg, mirrorRegistry }));
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("sync retries independently and uses the configured mirror throughout", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(timers, "setTimeout", async (ms: number) => {
    now += ms;
  });
  const urls: string[] = [];
  let mode = "npm";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    urls.push(url);
    const official = url.startsWith("https://registry.npmjs.org/");
    if (init.method === "PUT") {
      if (mode === "submit") return new Response(null, { status: 503 });
      now += 5;
      return Response.json({ ok: true, logId: "123" });
    }
    if (
      official
        ? mode === "npm" || (mode === "late" && now < 150000)
        : mode === "mirror" || (mode === "late" && now < 195000)
    )
      return new Response(null, { status: 404 });
    return Response.json(pkg);
  });
  const failure = async (
    stage: string,
    options: Partial<Parameters<typeof syncNpmMirror>[0]>,
    elapsed: number,
  ) => {
    now = 0;
    urls.length = 0;
    mode = stage;
    const result = await syncNpmMirror({ ...pkg, ...options });
    assert.ok(!result.ok);
    assert.equal(result.stage, stage);
    assert.match(result.message, stage === "submit" ? /503/ : /404/);
    assert.equal(now, elapsed);
    return result.message;
  };
  await failure("npm", {}, 180000);
  assert.ok(urls.every((url) => url.startsWith("https://registry.npmjs.org/")));
  await failure("npm", { npmTimeoutMs: 15 }, 15);
  await failure("submit", {}, 6000);
  assert.equal(urls.filter((url) => url.endsWith("/sync")).length, 3);
  await failure("mirror", {}, 60000);
  assert.ok(urls.includes("https://registry.npmmirror.com/nsuite/sync"));
  await failure("mirror", { mirrorTimeoutMs: 20 }, 20);
  const mirrorRegistry = "https://example.org/npm/";
  const message = await failure(
    "mirror",
    { mirrorRegistry, npmTimeoutMs: 10, mirrorTimeoutMs: 12 },
    12,
  );
  assert.ok(
    message.includes("https://example.org/npm") &&
      !message.includes("npmmirror.com"),
  );
  now = 0;
  mode = "late";
  urls.length = 0;
  const result = await syncNpmMirror({ ...pkg, mirrorRegistry });
  assert.ok(result.ok);
  assert.equal(
    result.logUrl,
    "https://example.org/npm/-/package/nsuite/syncs/123/log",
  );
  assert.ok(urls.includes("https://example.org/npm/nsuite/sync"));
  assert.ok(urls.at(-1)?.startsWith("https://example.org/npm/nsuite/1.0.0?"));
});
