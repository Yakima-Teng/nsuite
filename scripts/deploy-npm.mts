import { parseEnvFiles } from "#lib/UtilsEnv";
import { logInfo, logWarn } from "#lib/UtilsLog";
import { publishNpmPackage, syncNpmMirror } from "#lib/UtilsNpm";
import { getDirname, resolvePath } from "#lib/UtilsPath";

const dir = getDirname(import.meta.url);
const { parsed } = parseEnvFiles([resolvePath(dir, "../../tech/.env")]);
const pkg = await publishNpmPackage({
  cwd: resolvePath(dir, ".."),
  token: parsed?.NPM_TOKEN || "",
});
logInfo(`等待 npm 官方源提供 ${pkg.name}@${pkg.version}`);
const result = await syncNpmMirror(pkg);
if (result.ok) logInfo(`[npmmirror] ${pkg.name}@${pkg.version} 已同步`);
else logWarn(result.message);
