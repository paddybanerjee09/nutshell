import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = fileURLToPath(new URL("../", import.meta.url));
const cli = join(root, "packages/cli");
const core = join(root, "packages/core");
const manifest = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const { name, version } = manifest(join(cli, "package.json"));
if (!/^\d+\.\d+\.\d+$/u.test(version)) throw new Error("Expected a numeric Nutshell CLI version.");

const output = join(root, "dist");
mkdirSync(output, { recursive: true });
const scratch = mkdtempSync(join(output, "pack-cli-"));
const target = join(scratch, "package");
const modules = join(target, "node_modules");
const archive = join(output, "nutshell-cli-" + version + ".tgz");

// Installed Node packages cannot rely on runtime TypeScript stripping. Preserve
// the original ESM graph, including lazily imported CLI commands.
function compile(from: string, to: string) {
  mkdirSync(join(to, "src"), { recursive: true });
  for (const fileName of readdirSync(join(from, "src"))) {
    if (!fileName.endsWith(".ts") || fileName.endsWith(".test.ts") || fileName === "source-check.ts") continue;
    const source = readFileSync(join(from, "src", fileName), "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName, compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2024, rewriteRelativeImportExtensions: true },
    });
    const entry = fileName === "main.ts";
    writeFileSync(join(to, "src", fileName.replace(/\.ts$/u, ".js")), (entry ? "#!/usr/bin/env node\n" : "") + outputText,
      { mode: entry ? 0o755 : 0o644 });
  }
}

try {
  compile(cli, target);
  const coreTarget = join(modules, "@nutshell/core");
  compile(core, coreTarget);
  const corePackage = manifest(join(core, "package.json"));
  for (const key of Object.keys(corePackage.exports)) corePackage.exports[key] = corePackage.exports[key].replace(/\.ts$/u, ".js");
  writeFileSync(join(coreTarget, "package.json"), JSON.stringify({ ...corePackage, version }));

  // Only ship the installed production dependencies and their bundled licenses.
  // No browser executables, worktree files, source credentials or pnpm links.
  const dependencies: Record<string, string> = { "@nutshell/core": version };
  function bundle(dependency: string, from: string) {
    const file = createRequire(from).resolve(dependency + "/package.json");
    dependencies[dependency] = manifest(file).version;
    cpSync(dirname(file), join(modules, dependency), { recursive: true, filter: path => basename(path) !== "node_modules" });
    return file;
  }
  for (const dep of ["yaml", "zod"]) bundle(dep, join(core, "package.json"));
  bundle("playwright-core", bundle("playwright", join(root, "package.json")));
  writeFileSync(join(target, "package.json"), JSON.stringify({
    name, version, private: true, type: "module", engines: { node: ">=24.18.0 <25" },
    bin: { nutshell: "./src/main.js" }, dependencies, bundledDependencies: Object.keys(dependencies),
  }, null, 2));
  execFileSync("tar", ["-czf", archive, "-C", scratch, "package"], { windowsHide: true });
  console.log(archive);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
