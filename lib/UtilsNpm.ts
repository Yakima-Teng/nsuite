import childProcess from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import timers from "node:timers/promises";
import { logInfo } from "./UtilsLog.js";

const npmRegistry = "https://registry.npmjs.org";
const defaultMirror = "https://registry.npmmirror.com";

type PackageInfo = { name: string; version: string };

function validatePackage({ name, version }: PackageInfo) {
  if (
    typeof name !== "string" ||
    !/^(?:@[\w.-]+\/)?[\w~-][\w.~-]*$/.test(name) ||
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)
  )
    throw new Error("无效的 npm 包名或版本号");
}

/**
 * 发布指定目录的 npm 包，成功后返回包名和版本号。发布失败时抛出异常。
 * @category NPM
 */
export async function publishNpmPackage({
  cwd,
  token,
}: {
  cwd: string;
  token: string;
}): Promise<PackageInfo> {
  if (!token?.trim()) throw new Error("缺少 NPM_TOKEN");
  const { name, version } = JSON.parse(
    await readFile(join(cwd, "package.json"), "utf8"),
  ) as PackageInfo;
  validatePackage({ name, version });
  const dir = await mkdtemp(join(tmpdir(), "nsuite-npm-"));
  try {
    const config = join(dir, "npmrc");
    await writeFile(config, "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n", {
      mode: 0o600,
    });
    childProcess.execSync(
      "npm publish --registry=https://registry.npmjs.org/ --auth-type=legacy",
      {
        cwd,
        stdio: "inherit",
        env: {
          ...process.env,
          npm_config_userconfig: config,
          NPM_TOKEN: token,
        },
      },
    );
    return { name, version };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

type SyncOptions = PackageInfo & {
  /** 兼容 npmmirror 同步接口的镜像地址，默认 https://registry.npmmirror.com */
  mirrorRegistry?: string;
  /** 等待 npm 官方源的毫秒数，默认 180000 */
  npmTimeoutMs?: number;
  /** 提交同步和等待镜像共享的毫秒数，默认 60000 */
  mirrorTimeoutMs?: number;
};

type Stage = "npm" | "submit" | "mirror";
type SyncResult =
  | { ok: true; logUrl: string }
  | { ok: false; stage: Stage; message: string };

async function retry<T>(
  deadline: number,
  action: (signal: AbortSignal) => Promise<T>,
  attempts = Infinity,
): Promise<T> {
  let lastError: unknown = new Error("等待版本同步超时");
  while (attempts-- > 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    try {
      return await action(AbortSignal.timeout(Math.min(5000, remaining)));
    } catch (error) {
      lastError = error;
      const wait = Math.min(3000, deadline - Date.now());
      if (!attempts || wait <= 0) break;
      await timers.setTimeout(wait);
    }
  }
  throw lastError;
}

/**
 * 等待 npm 版本可见后提交镜像同步。参数错误抛出异常，同步失败返回失败阶段和提示。
 * @category NPM
 */
export async function syncNpmMirror({
  name,
  version,
  mirrorRegistry = defaultMirror,
  npmTimeoutMs = 180_000,
  mirrorTimeoutMs = 60_000,
}: SyncOptions): Promise<SyncResult> {
  validatePackage({ name, version });
  for (const timeout of [npmTimeoutMs, mirrorTimeoutMs]) {
    if (!Number.isSafeInteger(timeout) || timeout <= 0)
      throw new RangeError("超时时间必须为正安全整数（毫秒）");
  }
  const url = new URL(mirrorRegistry);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    /[?#]/.test(url.href)
  )
    throw new Error("镜像地址必须是无凭据、查询参数和片段的 HTTP(S) 地址");
  const mirror = url.href.replace(/\/+$/, "");
  const pkg = name.replace("/", "%2F");
  function waitForVersion(registry: string, deadline: number) {
    return retry(deadline, async (signal) => {
      const response = await fetch(
        `${registry}/${pkg}/${version}?t=${Date.now()}`,
        { signal },
      );
      if (response.status === 404)
        throw new Error("目标版本暂不可见（HTTP 404）");
      if (!response.ok) throw new Error(`查询版本失败 HTTP ${response.status}`);
      const data = (await response.json()) as { version?: string };
      if (data.version !== version) throw new Error("目标版本尚未生效");
    });
  }

  let stage: Stage = "npm";
  let startedAt = Date.now();
  try {
    await waitForVersion(npmRegistry, startedAt + npmTimeoutMs);
    stage = "submit";
    startedAt = Date.now();
    const deadline = startedAt + mirrorTimeoutMs;
    const logId = await retry(
      deadline,
      async (signal) => {
        const response = await fetch(`${mirror}/${pkg}/sync`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: "{}",
          signal,
        });
        if (!response.ok)
          throw new Error(`提交同步失败 HTTP ${response.status}`);
        const data = (await response.json()) as {
          ok?: boolean;
          logId?: string;
        };
        if (!data.ok || !data.logId) throw new Error("镜像未返回同步任务编号");
        return data.logId;
      },
      3,
    );
    stage = "mirror";
    startedAt = Date.now();
    const logUrl = `${mirror}/-/package/${pkg}/syncs/${encodeURIComponent(logId)}/log`;
    logInfo(`同步日志 ${logUrl}`);
    await waitForVersion(mirror, deadline);
    return { ok: true, logUrl };
  } catch (error) {
    const phases = {
      npm: `npm 官方源 ${npmRegistry} 尚未确认版本，未提交镜像同步`,
      submit: `镜像 ${mirror} 同步提交失败`,
      mirror: `已提交同步，镜像 ${mirror} 暂未确认版本可见`,
    };
    const reason = error instanceof Error ? error.message : String(error);
    const hint =
      mirror === defaultMirror
        ? `。可稍后手动同步 https://npmmirror.com/sync/${pkg}`
        : "";
    return {
      ok: false,
      stage,
      message: `${name}@${version} ${phases[stage]}（等待 ${Date.now() - startedAt} 毫秒）。最后一次结果：${reason}${hint}`,
    };
  }
}
