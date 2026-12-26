import qiniu from "qiniu";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm, readdir, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";

import {
  logError,
  attachLogToFunc as rawAttachLogToFunc,
  parseEnvFiles,
  getDirname,
  getFilePath,
  joinPath,
  getConfigFromQiniuOSS,
  getMacFromQiniuOSS,
  uploadLocalFileToQiniuOSS,
  uploadDirToQiniuOSS,
  getBucketManagerFromQiniuOSS,
  getPublicDownloadUrlFromQiniuOSS,
  deleteRemotePathListFromQiniuOSS,
  logInfo,
} from "#lib/index";

const __dirname = getDirname(import.meta.url);

if (process.env.NSUITE_QINIU_LIVE_TEST === "1")
  parseEnvFiles([joinPath(__dirname, "../../tech/.env")]);

process.env.QINIU_HTTP_CLIENT_TIMEOUT = "120000";

const {
  QINIU_ACCESS_KEY = "",
  QINIU_SECRET_KEY = "",
  QINIU_BUCKET_NAME = "",
  QINIU_ZONE_NAME = "",
  QINIU_PUBLIC_BUCKET_DOMAIN = "",
} = process.env;

// this flag is turned off by default, because number of urls to refresh is limited per day, this may have influence on business usage of the oss account
const ALLOW_REFRESH: boolean = false;
// this flag is turned off by default, otherwise too many logs will be printed to terminal console
const DEBUG_LOG: boolean = false;

let attachLogToFunc = <T extends Function>(func: T): T => {
  return func;
};
if (DEBUG_LOG) {
  attachLogToFunc = rawAttachLogToFunc;
}

const KEY_PREFIX = "nsuite";
const baseUrl = QINIU_PUBLIC_BUCKET_DOMAIN;
const currentFilePath = getFilePath(import.meta.url);
const currentFileName = basename(currentFilePath);
const config = getConfigFromQiniuOSS({});
const mac = getMacFromQiniuOSS({
  accessKey: QINIU_ACCESS_KEY,
  secretKey: QINIU_SECRET_KEY,
});
const bucketManager = getBucketManagerFromQiniuOSS({
  config,
  mac,
});

const deleteRemoteTempFiles = async () => {
  return await attachLogToFunc(deleteRemotePathListFromQiniuOSS)({
    bucketManager,
    bucket: QINIU_BUCKET_NAME,
    remotePathList: [KEY_PREFIX],
  });
};

test(
  "Qiniu environment variables should be defined for testing",
  { skip: process.env.NSUITE_QINIU_LIVE_TEST !== "1" },
  () => {
    assert.strictEqual(typeof QINIU_ACCESS_KEY, "string");
    assert.strictEqual(typeof QINIU_SECRET_KEY, "string");
    assert.strictEqual(typeof QINIU_BUCKET_NAME, "string");
    assert.strictEqual(typeof QINIU_ZONE_NAME, "string");
    assert.strictEqual(typeof QINIU_PUBLIC_BUCKET_DOMAIN, "string");
    assert.ok(QINIU_ACCESS_KEY.length > 0);
    assert.ok(QINIU_SECRET_KEY.length > 0);
    assert.ok(QINIU_BUCKET_NAME.length > 0);
    assert.ok(QINIU_ZONE_NAME.length > 0);
    assert.ok(QINIU_PUBLIC_BUCKET_DOMAIN.length > 0);
  },
);

test(
  "Upload current file and then delete it successfully",
  { skip: process.env.NSUITE_QINIU_LIVE_TEST !== "1" },
  async () => {
    await deleteRemoteTempFiles();

    const key = `${KEY_PREFIX}/single`;
    const finalUrl = `${baseUrl}/${key}`;
    const res = await attachLogToFunc(uploadLocalFileToQiniuOSS)({
      config,
      mac,
      localPath: currentFilePath,
      key,
      baseUrl,
      bucket: QINIU_BUCKET_NAME,
      putPolicyOptions: {},
    });
    assert.strictEqual(typeof res, "object");
    assert.strictEqual(res.key, key);
    assert.strictEqual(typeof res.etag, "string");
    assert.strictEqual(res.etag.length > 0, true);
    assert.strictEqual(res.fileSize > 0, true);
    assert.strictEqual(res.bucket, QINIU_BUCKET_NAME);
    assert.strictEqual(res.name, currentFileName);
    assert.strictEqual(res.url, finalUrl);

    const downloadUrl = attachLogToFunc(getPublicDownloadUrlFromQiniuOSS)({
      bucketManager,
      key,
      baseUrl,
    });
    assert.strictEqual(downloadUrl, finalUrl);

    await assert.rejects(
      async () => {
        await attachLogToFunc(deleteRemotePathListFromQiniuOSS)({
          bucketManager,
          bucket: QINIU_BUCKET_NAME,
          remotePathList: [`${baseUrl}/${KEY_PREFIX}`],
        });
      },
      (err) => {
        if (err instanceof Error) {
          assert.strictEqual(
            err.message.startsWith("prefix should not start with http"),
            true,
          );
          return true;
        }
        return false;
      },
    );
    await assert.rejects(
      async () => {
        await attachLogToFunc(deleteRemotePathListFromQiniuOSS)({
          bucketManager,
          bucket: QINIU_BUCKET_NAME,
          remotePathList: [`/${KEY_PREFIX}`],
        });
      },
      (err: Error) => {
        assert.strictEqual(
          err.message.startsWith("prefix should not start with /"),
          true,
        );
        return true;
      },
    );

    const { successItems, failItems } = await deleteRemoteTempFiles();
    assert.strictEqual(Array.isArray(successItems), true);
    assert.strictEqual(successItems.length, 1);
    assert.strictEqual(successItems[0], key);
    assert.strictEqual(failItems.length, 0);
  },
);

test("Upload current folder with dryRun will not actually upload files", async () => {
  const res = await uploadDirToQiniuOSS({
    config,
    mac,
    bucket: QINIU_BUCKET_NAME,
    baseUrl,
    keyPrefix: KEY_PREFIX,
    putPolicyOptions: {},
    localPath: __dirname,
    ignorePathList: [],
    refresh: false,
    recursive: true,
    dryRun: true,
    uploadCallback: ({ err, curIdx, total, file }) => {
      if (err) {
        logError(`Failed uploadLocalFileToQiniuOSS, err: ${err.message}`);
        return;
      }
      logInfo(`[${curIdx + 1}/${total}]: Uploaded ${file.name} => ${file.url}`);
    },
  });
  const { allPaths, uploadedList, refreshedUrlList } = res;
  assert.strictEqual(allPaths.length > 0, true);
  assert.strictEqual(uploadedList.length, 0);
  assert.strictEqual(refreshedUrlList.length, 0);
});

test(
  "Upload current folder and then delete it successfully",
  { skip: process.env.NSUITE_QINIU_LIVE_TEST !== "1" },
  async () => {
    await deleteRemoteTempFiles();

    try {
      const res = await uploadDirToQiniuOSS({
        config,
        mac,
        bucket: QINIU_BUCKET_NAME,
        baseUrl,
        keyPrefix: KEY_PREFIX,
        putPolicyOptions: {},
        localPath: __dirname,
        ignorePathList: [],
        refresh: ALLOW_REFRESH,
        recursive: true,
        dryRun: false,
        uploadCallback: ({ err, curIdx, total, file }) => {
          if (err) {
            logError(`Failed uploadLocalFileToQiniuOSS, err: ${err.message}`);
            return;
          }
          logInfo(
            `[${curIdx + 1}/${total}]: Uploaded ${file.name} => ${file.url}`,
          );
        },
      });
      const { allPaths, uploadedList, refreshedUrlList } = res;
      assert.strictEqual(allPaths.length > 0, true);
      assert.strictEqual(uploadedList.length, allPaths.length);
      if (ALLOW_REFRESH) {
        assert.strictEqual(refreshedUrlList.length, uploadedList.length);
      }

      assert.strictEqual(
        allPaths.every((item) => {
          return (
            new RegExp(
              `^${KEY_PREFIX}/([a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+\\.mts$`,
            ).test(item.key) && item.localPath.endsWith(basename(item.key))
          );
        }),
        true,
      );

      const urlPrefix = `${baseUrl}/${KEY_PREFIX}`;
      assert.strictEqual(
        uploadedList.every((uploadedItem) => {
          return (
            uploadedItem.url.startsWith(urlPrefix) &&
            uploadedItem.url === `${baseUrl}/${uploadedItem.key}` &&
            uploadedItem.fileSize > 0 &&
            uploadedItem.etag.length > 0 &&
            uploadedItem.key.startsWith(KEY_PREFIX) &&
            uploadedItem.key.endsWith(uploadedItem.name) &&
            uploadedItem.bucket === QINIU_BUCKET_NAME
          );
        }),
        true,
      );
      assert.strictEqual(
        refreshedUrlList.every((targetUrl) => targetUrl.startsWith(urlPrefix)),
        true,
      );
    } catch (err) {
      if (
        ALLOW_REFRESH &&
        err instanceof Error &&
        err.message ===
          "[400034]: refresh url count limit error, 请求次数超出当日刷新限额"
      ) {
        logError(`Skip test due to reason: ${err.message}`);
        return;
      }
      throw err;
    }

    await deleteRemoteTempFiles();
  },
);

test("offline upload modes, retry, records and diagnostics", async (t) => {
  const dir = await mkdtemp(joinPath(tmpdir(), "nsuite-upload-"));
  const file = joinPath(dir, "file.zip");
  await writeFile(file, "fixture");
  const payload = {
    config,
    mac,
    bucket: "offline",
    key: "file.zip",
    localPath: file,
    baseUrl: "https://example.invalid",
  };
  let forms = 0,
    resumes = 0,
    failures = 0;
  let lastKey: string | null | undefined;
  let progress = 0;
  const response = {
    data: {
      key: payload.key,
      etag: "hash",
      fileSize: 7,
      bucket: "offline",
      name: "file.zip",
    },
    resp: { statusCode: 200, headers: {} },
  };
  t.mock.method(qiniu.form_up.FormUploader.prototype, "putFile", async () => {
    forms++;
    return response;
  });
  t.mock.method(
    qiniu.resume_up.ResumeUploader.prototype,
    "putFileV2",
    async (
      _token: string,
      _key: string,
      _path: string,
      extra: qiniu.resume_up.PutExtra,
    ) => {
      resumes++;
      lastKey = extra.resumeKey;
      extra.progressCallback?.(4, 7);
      if (failures-- > 0)
        throw Object.assign(new Error("offline reset"), { code: "ECONNRESET" });
      return response;
    },
  );
  try {
    const result = await uploadLocalFileToQiniuOSS(payload);
    assert.equal(result.url, "https://example.invalid/file.zip");
    assert.equal(forms, 1);
    await uploadLocalFileToQiniuOSS({
      ...payload,
      multipartThreshold: 7,
      resumeRecordDir: joinPath(dir, "records"),
      onProgress: () => progress++,
    });
    assert.equal(resumes, 1);
    assert(progress >= 2);
    assert.deepEqual(await readdir(joinPath(dir, "records")), []);
    const firstKey = lastKey;
    failures = 1;
    await uploadLocalFileToQiniuOSS({
      ...payload,
      uploadMode: "resume",
      partSize: 2 * 1024 ** 2,
    });
    assert.equal(resumes, 3);
    await uploadLocalFileToQiniuOSS({
      ...payload,
      uploadMode: "form",
      multipartThreshold: 1,
    });
    assert.equal(forms, 2);
    for (const invalid of [
      { partSize: 0 },
      { maxAttempts: Infinity },
      { multipartThreshold: NaN },
      { requestTimeout: -1 },
    ]) {
      await assert.rejects(
        uploadLocalFileToQiniuOSS({ ...payload, ...invalid }),
        RangeError,
      );
    }
    failures = 10;
    await assert.rejects(
      uploadLocalFileToQiniuOSS({
        ...payload,
        uploadMode: "resume",
        maxAttempts: 2,
      }),
      (error: Error & { code?: string; cause?: Error }) => {
        assert.equal(error.code, "ECONNRESET");
        assert.equal(error.cause?.message, "offline reset");
        return true;
      },
    );
    failures = 0;
    await truncate(file, 80 * 1024 ** 2);
    await uploadLocalFileToQiniuOSS({
      ...payload,
      resumeRecordDir: joinPath(dir, "records"),
    });
    assert.notEqual(lastKey, firstKey);
  } finally {
    t.mock.restoreAll();
    await rm(dir, { recursive: true, force: true });
  }
});

test("skipSameFile compares remote size and md5 before uploading", async (t) => {
  const dir = await mkdtemp(joinPath(tmpdir(), "nsuite-skip-"));
  const file = joinPath(dir, "file.txt");
  await writeFile(file, "fixture");
  const md5 = createHash("md5").update("fixture").digest("hex");
  let uploads = 0;
  let remote: unknown = { fsize: 7, md5, hash: "remote-hash" };
  const response = {
    data: {
      key: "file.txt",
      etag: "uploaded-hash",
      fileSize: 7,
      bucket: "offline",
      name: "file.txt",
    },
    resp: { statusCode: 200, headers: {} },
  };
  t.mock.method(qiniu.form_up.FormUploader.prototype, "putFile", async () => {
    uploads++;
    return response;
  });
  const stat = t.mock.method(
    qiniu.rs.BucketManager.prototype,
    "stat",
    async () => {
      if (remote instanceof Error) throw remote;
      return { data: remote };
    },
  );
  // The 403 case logs a warning; keep the test output clean.
  t.mock.method(console, "error", () => {});
  const payload = {
    config,
    mac,
    bucket: "offline",
    key: "file.txt",
    localPath: file,
    baseUrl: "https://example.invalid",
    skipSameFile: true,
  };
  try {
    const skipped = await uploadLocalFileToQiniuOSS(payload);
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.etag, "remote-hash");
    assert.equal(skipped.fileSize, 7);
    assert.equal(skipped.name, "file.txt");
    assert.equal(skipped.url, "https://example.invalid/file.txt");
    assert.equal(uploads, 0);

    remote = { fsize: 8, md5, hash: "remote-hash" };
    assert.equal((await uploadLocalFileToQiniuOSS(payload)).skipped, false);
    assert.equal(uploads, 1);

    // Multipart objects expose no md5, so they are uploaded again.
    remote = { fsize: 7, hash: "remote-hash" };
    assert.equal((await uploadLocalFileToQiniuOSS(payload)).skipped, false);
    assert.equal(uploads, 2);

    remote = Object.assign(new Error("no such file"), { statusCode: 612 });
    assert.equal((await uploadLocalFileToQiniuOSS(payload)).skipped, false);
    assert.equal(uploads, 3);

    remote = Object.assign(new Error("forbidden"), { statusCode: 403 });
    assert.equal((await uploadLocalFileToQiniuOSS(payload)).skipped, false);
    assert.equal(uploads, 4);

    const checks = stat.mock.calls.length;
    const result = await uploadLocalFileToQiniuOSS({
      ...payload,
      skipSameFile: false,
    });
    assert.equal(result.skipped, false);
    assert.equal(uploads, 5);
    assert.equal(stat.mock.calls.length, checks);
  } finally {
    t.mock.restoreAll();
    await rm(dir, { recursive: true, force: true });
  }
});

test("uploadDirToQiniuOSS reports skipped files separately", async (t) => {
  const dir = await mkdtemp(joinPath(tmpdir(), "nsuite-skip-dir-"));
  await writeFile(joinPath(dir, "same.txt"), "same");
  await writeFile(joinPath(dir, "changed.txt"), "new");
  const md5 = createHash("md5").update("same").digest("hex");
  let uploads = 0;
  t.mock.method(
    qiniu.form_up.FormUploader.prototype,
    "putFile",
    async (_token: string, key: string) => {
      uploads++;
      return {
        data: {
          key,
          etag: "uploaded-hash",
          fileSize: 3,
          bucket: "offline",
          name: basename(key),
        },
        resp: { statusCode: 200, headers: {} },
      };
    },
  );
  t.mock.method(
    qiniu.rs.BucketManager.prototype,
    "stat",
    async (_bucket: string, key: string) => ({
      data: key.endsWith("same.txt")
        ? { fsize: 4, md5, hash: "remote-same" }
        : { fsize: 999, md5, hash: "remote-changed" },
    }),
  );
  try {
    const result = await uploadDirToQiniuOSS({
      config,
      mac,
      bucket: "offline",
      baseUrl: "https://example.invalid",
      keyPrefix: "skip",
      localPath: dir,
      skipSameFile: true,
      maxConcurrency: 2,
    });
    assert.equal(result.allPaths.length, 2);
    assert.equal(result.skippedList.length, 1);
    assert.equal(result.skippedList[0].key, "skip/same.txt");
    assert.equal(result.skippedList[0].skipped, true);
    assert.equal(result.uploadedList.length, 1);
    assert.equal(result.uploadedList[0].key, "skip/changed.txt");
    assert.equal(result.uploadedList[0].skipped, false);
    assert.equal(result.refreshedUrlList.length, 0);
    assert.equal(uploads, 1);
  } finally {
    t.mock.restoreAll();
    await rm(dir, { recursive: true, force: true });
  }
});

test("offline resume records survive failures and isolate concurrent calls", async (t) => {
  const dir = await mkdtemp(joinPath(tmpdir(), "nsuite-record-"));
  const file = joinPath(dir, "file.zip");
  const records = joinPath(dir, "records");
  await writeFile(file, "fixture");
  const payload = {
    config,
    mac,
    bucket: "offline",
    key: "file.zip",
    localPath: file,
    baseUrl: "https://example.invalid",
    uploadMode: "resume" as const,
    resumeRecordDir: records,
  };
  let calls = 0;
  let failure = true;
  let recordKey: string | null | undefined;
  t.mock.method(
    qiniu.resume_up.ResumeUploader.prototype,
    "putFileV2",
    async (
      _token: string,
      _key: string,
      _path: string,
      extra: qiniu.resume_up.PutExtra,
    ) => {
      calls++;
      recordKey = extra.resumeKey;
      await writeFile(joinPath(records, recordKey!), "offline-record");
      if (calls <= 2)
        await assert.rejects(uploadLocalFileToQiniuOSS(payload), {
          code: "EBUSY",
        });
      if (failure)
        throw Object.assign(new Error("forbidden"), {
          statusCode: 403,
          code: "AccessDenied",
          reqId: "offline-request",
        });
      return {
        resp: { statusCode: 200, headers: {} },
        data: { key: payload.key },
      };
    },
  );
  try {
    await assert.rejects(
      uploadLocalFileToQiniuOSS(payload),
      (error: Error & { statusCode?: number; reqId?: string }) => {
        assert.equal(error.statusCode, 403);
        assert.equal(error.reqId, "offline-request");
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.deepEqual(await readdir(records), [recordKey]);
    const previous = recordKey;
    failure = false;
    await uploadLocalFileToQiniuOSS(payload);
    assert.equal(recordKey, previous);
    assert.deepEqual(await readdir(records), []);
    await uploadLocalFileToQiniuOSS({ ...payload, bucket: "different" });
    assert.notEqual(recordKey, previous);
  } finally {
    t.mock.restoreAll();
    await rm(dir, { recursive: true, force: true });
  }
});

test(
  "uploadDirToQiniuOSS normalizes Windows drive letter case in keys",
  { skip: process.platform !== "win32" },
  async () => {
    const lowerDrivePath = __dirname.replace(
      /^([A-Za-z]):/,
      (_, d: string) => d.toLowerCase() + ":",
    );
    const res = await uploadDirToQiniuOSS({
      config,
      mac,
      bucket: "offline",
      baseUrl: "https://example.invalid",
      keyPrefix: KEY_PREFIX,
      localPath: lowerDrivePath,
      recursive: false,
      dryRun: true,
    });
    assert.strictEqual(res.allPaths.length > 0, true);
    for (const item of res.allPaths) {
      assert.strictEqual(item.key.startsWith(`${KEY_PREFIX}/`), true, item.key);
      assert.strictEqual(/^[a-zA-Z]:/.test(item.key), false, item.key);
      assert.strictEqual(item.key.startsWith("./"), false, item.key);
    }
  },
);
