import { parseEnvFiles } from "#lib/UtilsEnv";
import { publishNpmPackage, syncNpmMirror } from "#lib/UtilsNpm";
import { getDirname, resolvePath } from "#lib/UtilsPath";

const dir = getDirname(import.meta.url);
const { parsed } = parseEnvFiles([resolvePath(dir, "../../tech/.env")]);
const pkg = await publishNpmPackage({
  cwd: resolvePath(dir, ".."),
  token: parsed?.NPM_TOKEN || "",
});
console.log(`等待 npm 官方源提供 ${pkg.name}@${pkg.version}`);
const result = await syncNpmMirror(pkg);
if (result.ok) console.log(`[npmmirror] ${pkg.name}@${pkg.version} 已同步`);
else console.warn(result.message);
