#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OPENCODE_BUNDLE = join(REPO_ROOT, "opencode");
const AGY_BUNDLE = join(REPO_ROOT, "agy-plugin");
const DEFAULT_OPENCODE_DIR = join(homedir(), ".config", "opencode");
const DEFAULT_AGY_PLUGINS_DIR = join(homedir(), ".gemini", "config", "plugins");
const OPENCODE_DIRS = ["plugins", "agents", "commands"];
const SHARED_SKILLS = join(AGY_BUNDLE, "skills");

// work-state.js is owned by the root shan-harness package (installed as a
// dependency), not duplicated here. The three legacy OpenCode plugin files
// (follow-through, temporal-context, skill-router) live in this bundle under
// opencode/plugins. Resolve the root package when installed, falling back to
// the sibling repo checkout for local runs.
function resolvePluginsDir() {
  const candidates = [];
  try {
    const pkg = fileURLToPath(import.meta.resolve("shan-harness/package.json"));
    candidates.push(join(dirname(pkg), "opencode", "plugins"));
  } catch {}
  candidates.push(join(REPO_ROOT, "..", "..", "opencode", "plugins"));
  candidates.push(join(REPO_ROOT, "opencode", "plugins"));
  for (const dir of candidates) {
    if (existsSync(dir)) return resolve(dir);
  }
  throw new Error("Could not locate shan-harness plugin files; install shan-harness or run from the repo.");
}
const ROOT_PLUGINS_DIR = resolvePluginsDir();
const BUNDLE_PLUGINS_DIR = join(OPENCODE_BUNDLE, "plugins");

// The package entry (plugins/index.js) is loaded by OpenCode as the
// shan-harness package, not as a local auto-discovered plugin file; copying
// it into the plugins directory would register work-state twice.
function pluginFiles(dir) {
  return listFiles(dir)
    .map((file) => ({ file, rel: relative(dir, file).replace(/\\/g, "/") }))
    .filter((entry) => entry.rel !== "index.js");
}

function allPluginFiles() {
  return [...pluginFiles(ROOT_PLUGINS_DIR), ...pluginFiles(BUNDLE_PLUGINS_DIR)];
}
const MANIFEST_NAME = ".harness-manifest.json";
const RESTORE_DIRS = new Set(["plugins", "agents", "commands", "skills"]);

const VALUE_FLAGS = new Set(["source", "agents", "target", "dest", "project"]);
const BOOL_FLAGS = new Set(["dry-run", "no-backup", "skip-mcp", "help", "plugins-only"]);

function parseArgs(argv) {
  const args = argv.slice(2);
  let cmd = null;
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("-")) {
      if (!cmd) cmd = a;
      continue;
    }
    if (a === "-h" || a === "--help") {
      opts.help = true;
      continue;
    }
    if (!a.startsWith("--")) {
      throw new Error(`Unknown option: ${a}`);
    }
    const eq = a.indexOf("=");
    const key = eq !== -1 ? a.slice(2, eq) : a.slice(2);
    if (VALUE_FLAGS.has(key)) {
      if (eq !== -1) {
        const val = a.slice(eq + 1);
        if (!val) throw new Error(`Missing value for --${key}`);
        opts[key] = val;
      } else {
        const next = args[i + 1];
        if (!next || next.startsWith("-")) {
          throw new Error(`Missing value for --${key}`);
        }
        opts[key] = args[++i];
      }
    } else if (BOOL_FLAGS.has(key)) {
      opts[key] = eq !== -1 ? a.slice(eq + 1) !== "false" : true;
    } else {
      throw new Error(`Unknown option: --${key}`);
    }
  }
  return { cmd: opts.help || !cmd ? "help" : cmd, opts };
}

function commandExists(name) {
  const probe = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(probe, [name], { stdio: "ignore" });
  return res.status === 0;
}

function run(cmd, args, cwd = REPO_ROOT) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8" });
}

function listFiles(dir, ignoreNames = new Set([".git", "node_modules", ".secrets", "__pycache__"])) {
  const out = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (ignoreNames.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, ignoreNames));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function readManifest(dir) {
  const manifestPath = join(dir, MANIFEST_NAME);
  if (!existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (manifest && manifest.files && typeof manifest.files === "object") return manifest;
  } catch {}
  return null;
}

function writeManifest(dir, manifest, dryRun) {
  if (dryRun) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + "\n", "utf8");
}

function listBackupRoots(dir) {
  const root = join(dir, ".harness-backup");
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name))
    .sort()
    .reverse();
}

function isRestorableRel(rel) {
  if (rel === "AGENTS.md") return true;
  return RESTORE_DIRS.has(rel.split("/")[0]);
}

function bundleFiles() {
  const files = new Map();
  const add = (rel, file) => files.set(rel, file);
  const agents = join(OPENCODE_BUNDLE, "AGENTS.md");
  if (existsSync(agents)) add("AGENTS.md", agents);
  for (const sub of OPENCODE_DIRS) {
    if (sub === "plugins") {
      for (const { file, rel } of allPluginFiles()) add(`plugins/${rel}`, file);
      continue;
    }
    const root = join(OPENCODE_BUNDLE, sub);
    for (const file of listFiles(root)) {
      add(`${sub}/${relative(root, file).replace(/\\/g, "/")}`, file);
    }
  }
  for (const file of listFiles(SHARED_SKILLS)) {
    add(`skills/${relative(SHARED_SKILLS, file).replace(/\\/g, "/")}`, file);
  }
  return files;
}

function sanitizeOpencodeConfig(rawText) {
  const cfg = JSON.parse(rawText);
  // The template seeds a fresh OpenCode config, so it carries only what the
  // harness needs: the todo tool and the browse MCP server. Personal providers,
  // models and other MCP servers stay in the user's own opencode.json.
  const template = {
    $schema: cfg.$schema || "https://opencode.ai/config.json",
    experimental: {
      todo: true,
    },
    mcp: {
      servers: {
        browse: {
          type: "local",
          command: ["{{BROWSE_BIN}}", "mcp"],
          cwd: "{{HOME}}",
          pool: true,
          environment: {
            OPENCODE_BROWSER_RUNTIME: "auto-update",
          },
        },
      },
    },
  };
  return JSON.stringify(template, null, 4) + "\n";
}

function resolveBrowseCommand() {
  const npmRootRes = spawnSync("npm root -g", { shell: true, encoding: "utf8" });
  const globalRoot = npmRootRes.status === 0 ? npmRootRes.stdout.trim() : "";
  if (globalRoot) {
    const osName = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform];
    const archName = process.platform === "win32" ? "x64" : { x64: "x64", arm64: "arm64" }[process.arch];
    const exe = process.platform === "win32" ? "browse.exe" : "browse";
    if (osName && archName) {
      const candidates =
        osName === "linux"
          ? [`@opencode/browse-linux-${archName}`, `@opencode/browse-linux-${archName}-musl`]
          : [`@opencode/browse-${osName}-${archName}`];
      for (const pkg of candidates) {
        const binPath = join(globalRoot, "@opencode", "browse", "node_modules", pkg, "bin", exe);
        if (existsSync(binPath)) return [binPath, "mcp"];
        const siblingPath = join(globalRoot, pkg, "bin", exe);
        if (existsSync(siblingPath)) return [siblingPath, "mcp"];
      }
    }
    const cliMjs = join(globalRoot, "@opencode", "browse", "dist", "cli.mjs");
    if (existsSync(cliMjs)) return [process.execPath, cliMjs, "mcp"];
  }
  if (commandExists("browse")) return ["browse", "mcp"];
  return null;
}

function ensureBrowseInstalled(opts) {
  if (opts["skip-mcp"]) return null;
  let cmd = resolveBrowseCommand();
  if (cmd) return cmd;
  if (opts["dry-run"] || !commandExists("npm")) return null;
  console.log("[mcp] Installing @opencode/browse globally...");
  const res = spawnSync("npm install -g @opencode/browse", {
    stdio: "inherit",
    shell: true,
  });
  if (res.status === 0) {
    cmd = resolveBrowseCommand();
  }
  return cmd;
}

function readSkillId(skillMdPath, fallbackDirName) {
  try {
    const text = readFileSync(skillMdPath, "utf8").replace(/^\uFEFF/, "");
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fm) {
      const m = fm[1].match(/^name:\s*["']?([^\r\n"']+)["']?/m);
      if (m && m[1].trim()) return m[1].trim();
    }
  } catch {}
  return fallbackDirName;
}

function collectSkillDirs(skillsRoot) {
  const found = [];
  if (!existsSync(skillsRoot)) return found;
  const walk = (dir) => {
    const skillMd = join(dir, "SKILL.md");
    if (existsSync(skillMd) && dir !== skillsRoot) {
      const fallback = dir.split(/[\\/]/).pop();
      found.push({ id: readSkillId(skillMd, fallback), dir });
      return;
    }
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      walk(join(dir, entry.name));
    }
  };
  walk(skillsRoot);
  return found;
}

function copyTreeClean(src, dst) {
  rmSync(dst, { recursive: true, force: true });
  if (!existsSync(src)) return;
  mkdirSync(dst, { recursive: true });
  cpSync(src, dst, {
    recursive: true,
    filter: (p) => !/(?:^|[\\/])(node_modules|\.secrets|\.git)(?:$|[\\/])/.test(p),
  });
}

function resolveAgentsSource(opts, sourceOpenCodeDir) {
  if (typeof opts.agents === "string") return resolve(opts.agents);
  const candidates = [
    join(sourceOpenCodeDir, "AGENTS.md"),
    join(process.cwd(), "AGENTS.md"),
    join(OPENCODE_BUNDLE, "AGENTS.md"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function cmdPack(opts) {
  const sourceDir = resolve(typeof opts.source === "string" ? opts.source : DEFAULT_OPENCODE_DIR);
  if (!existsSync(sourceDir)) {
    throw new Error(`Source OpenCode directory not found: ${sourceDir}`);
  }
  mkdirSync(OPENCODE_BUNDLE, { recursive: true });

  for (const sub of OPENCODE_DIRS) {
    const src = join(sourceDir, sub);
    const dst = join(OPENCODE_BUNDLE, sub);
    if (existsSync(src)) copyTreeClean(src, dst);
    else rmSync(dst, { recursive: true, force: true });
  }

  const agentsSrc = resolveAgentsSource(opts, sourceDir);
  if (!agentsSrc) throw new Error("Could not locate AGENTS.md (pass --agents <path>).");
  const agentsText = readFileSync(agentsSrc, "utf8");
  writeFileSync(join(OPENCODE_BUNDLE, "AGENTS.md"), agentsText, "utf8");
  mkdirSync(join(AGY_BUNDLE, "rules"), { recursive: true });
  writeFileSync(join(AGY_BUNDLE, "rules", "AGENTS.md"), agentsText, "utf8");

  const cfgSrc = join(sourceDir, "opencode.json");
  if (existsSync(cfgSrc)) {
    const template = sanitizeOpencodeConfig(readFileSync(cfgSrc, "utf8"));
    writeFileSync(join(OPENCODE_BUNDLE, "opencode.template.json"), template, "utf8");
  }

  // Flatten skills once into agy-plugin/skills/<id>/ (shared by both OpenCode and agy)
  rmSync(join(OPENCODE_BUNDLE, "skills"), { recursive: true, force: true });
  rmSync(SHARED_SKILLS, { recursive: true, force: true });
  mkdirSync(SHARED_SKILLS, { recursive: true });

  const skillEntries = collectSkillDirs(join(sourceDir, "skills"));
  const seen = new Map();
  for (const { id, dir } of skillEntries) {
    if (seen.has(id)) {
      throw new Error(`Duplicate skill id "${id}" at ${dir} and ${seen.get(id)}`);
    }
    seen.set(id, dir);
    cpSync(dir, join(SHARED_SKILLS, id), {
      recursive: true,
      filter: (p) => !/(?:^|[\\/])(node_modules|\.secrets|\.git)(?:$|[\\/])/.test(p),
    });
  }

  console.log(
    `Packed OpenCode (${OPENCODE_DIRS.join(", ")}, AGENTS.md) and ${skillEntries.length} shared skills into agy-plugin/skills/.`,
  );
}

function backupFile(targetFile, backupRoot, baseDir) {
  if (!existsSync(targetFile)) return;
  const rel = relative(baseDir, targetFile);
  const dst = join(backupRoot, rel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(targetFile, dst);
}

function installFile(src, dst, backupRoot, baseDir, dryRun) {
  const newBuf = readFileSync(src);
  if (existsSync(dst)) {
    const oldBuf = readFileSync(dst);
    if (Buffer.compare(oldBuf, newBuf) === 0) return "unchanged";
    if (!dryRun && backupRoot) backupFile(dst, backupRoot, baseDir);
  }
  if (!dryRun) {
    mkdirSync(dirname(dst), { recursive: true });
    writeFileSync(dst, newBuf);
  }
  return "written";
}

function pruneEmptyDirs(dir, stopAt) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    pruneEmptyDirs(join(dir, entry.name), stopAt);
  }
  if (dir !== stopAt) {
    try {
      if (readdirSync(dir).length === 0) rmdirSync(dir);
    } catch {}
  }
}

function pruneExtraFiles(dstRoot, expectedRels, backupRoot, baseDir, dryRun) {
  let removed = 0;
  if (!existsSync(dstRoot)) return removed;
  for (const existing of listFiles(dstRoot)) {
    const rel = relative(dstRoot, existing).replace(/\\/g, "/");
    if (expectedRels.has(rel)) continue;
    if (!dryRun) {
      if (backupRoot) backupFile(existing, backupRoot, baseDir);
      rmSync(existing, { force: true });
    }
    removed++;
  }
  if (!dryRun && removed > 0) pruneEmptyDirs(dstRoot, dstRoot);
  return removed;
}

function installOpenCode(opts) {
  const targetDir = resolve(typeof opts.dest === "string" ? opts.dest : DEFAULT_OPENCODE_DIR);
  const dryRun = Boolean(opts["dry-run"]);
  const noBackup = Boolean(opts["no-backup"]);
  const pluginsOnly = Boolean(opts["plugins-only"]);
  if (pluginsOnly && typeof opts.project === "string") {
    throw new Error("--plugins-only cannot be combined with --project");
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupRoot = noBackup ? null : join(targetDir, ".harness-backup", stamp);

  let written = 0;
  let unchanged = 0;
  let removed = 0;
  let kept = 0;

  const previous = readManifest(targetDir)?.files ?? {};
  const nextFiles = pluginsOnly ? { ...previous } : {};
  const desired = new Set();

  const syncPair = (src, dst) => {
    const res = installFile(src, dst, backupRoot, targetDir, dryRun);
    if (res === "written") written++;
    else unchanged++;
  };
  const syncManaged = (src, dst, rel) => {
    desired.add(rel);
    syncPair(src, dst);
    nextFiles[rel] = sha256File(src);
  };

  const agentsBundle = join(OPENCODE_BUNDLE, "AGENTS.md");
  if (!pluginsOnly && existsSync(agentsBundle)) {
    syncManaged(agentsBundle, join(targetDir, "AGENTS.md"), "AGENTS.md");
  }

  const subs = pluginsOnly ? ["plugins"] : OPENCODE_DIRS;
  for (const sub of subs) {
    const entries =
      sub === "plugins"
        ? allPluginFiles()
        : listFiles(join(OPENCODE_BUNDLE, sub)).map((file) => ({
            file,
            rel: relative(join(OPENCODE_BUNDLE, sub), file).replace(/\\/g, "/"),
          }));
    for (const { file, rel: inner } of entries) {
      syncManaged(file, join(targetDir, sub, inner), `${sub}/${inner}`);
    }
  }

  if (!pluginsOnly && existsSync(SHARED_SKILLS)) {
    for (const file of listFiles(SHARED_SKILLS)) {
      const rel = `skills/${relative(SHARED_SKILLS, file).replace(/\\/g, "/")}`;
      syncManaged(file, join(targetDir, "skills", relative(SHARED_SKILLS, file)), rel);
    }
  }

  // Prune only files this tool installed on an earlier run and that are no
  // longer in the bundle. A file the manifest cannot claim stays untouched.
  for (const [rel, hash] of Object.entries(previous)) {
    if (desired.has(rel)) continue;
    if (pluginsOnly && !rel.startsWith("plugins/")) continue;
    const file = join(targetDir, rel);
    if (!existsSync(file)) {
      delete nextFiles[rel];
      continue;
    }
    if (sha256File(file) !== hash) {
      kept++;
      console.log(`[opencode] keep modified file ${rel}`);
      delete nextFiles[rel];
      continue;
    }
    if (!dryRun) {
      if (backupRoot) backupFile(file, backupRoot, targetDir);
      rmSync(file, { force: true });
    }
    removed++;
    delete nextFiles[rel];
  }

  if (!pluginsOnly) {
    const tplPath = join(OPENCODE_BUNDLE, "opencode.template.json");
    const cfgDst = join(targetDir, "opencode.json");
    const browseCmd = ensureBrowseInstalled(opts);
    if (existsSync(tplPath) && !existsSync(cfgDst)) {
      const escapedHome = homedir().replace(/\\/g, "\\\\");
      const cfg = JSON.parse(
        readFileSync(tplPath, "utf8").replaceAll("{{HOME}}", () => escapedHome),
      );
      if (cfg.mcp?.servers?.browse) {
        if (browseCmd) {
          cfg.mcp.servers.browse.command = browseCmd;
          cfg.mcp.servers.browse.cwd = homedir();
        } else {
          delete cfg.mcp.servers.browse;
          if (Object.keys(cfg.mcp.servers).length === 0) delete cfg.mcp.servers;
          if (Object.keys(cfg.mcp).length === 0) delete cfg.mcp;
        }
      }
      if (!dryRun) {
        mkdirSync(targetDir, { recursive: true });
        writeFileSync(cfgDst, JSON.stringify(cfg, null, 4) + "\n", "utf8");
      }
      written++;
    }

    if (typeof opts.project === "string") {
      if (!existsSync(agentsBundle)) {
        throw new Error(`Bundled AGENTS.md not found: ${agentsBundle}`);
      }
      const projAgents = join(resolve(opts.project), "AGENTS.md");
      const res = installFile(
        agentsBundle,
        projAgents,
        noBackup ? null : join(resolve(opts.project), ".harness-backup", stamp),
        resolve(opts.project),
        dryRun,
      );
      if (res === "written") written++;
      else unchanged++;
    }
  }

  if (!dryRun && removed > 0) {
    for (const sub of subs) {
      const root = join(targetDir, sub);
      if (existsSync(root)) pruneEmptyDirs(root, root);
    }
    if (!pluginsOnly) {
      const skillsRoot = join(targetDir, "skills");
      if (existsSync(skillsRoot)) pruneEmptyDirs(skillsRoot, skillsRoot);
    }
  }

  writeManifest(
    targetDir,
    {
      version: 1,
      tool: "shan-harness",
      installedAt: new Date().toISOString(),
      scope: pluginsOnly ? "plugins-only" : "full",
      files: nextFiles,
    },
    dryRun,
  );

  console.log(
    `[opencode] ${dryRun ? "(dry-run) " : ""}target=${targetDir} written=${written} unchanged=${unchanged} removed=${removed} kept=${kept}${!dryRun && backupRoot && existsSync(backupRoot) ? ` backup=${backupRoot}` : ""}`,
  );
}

function installAgy(opts) {
  const dryRun = Boolean(opts["dry-run"]);
  const skipMcp = Boolean(opts["skip-mcp"]);
  ensureBrowseInstalled(opts);

  let sourceBundle = AGY_BUNDLE;
  let tempStage = null;
  if (skipMcp) {
    tempStage = mkdtempSync(join(tmpdir(), "shan-agy-stage-"));
    copyTreeClean(AGY_BUNDLE, tempStage);
    rmSync(join(tempStage, "mcp_config.json"), { force: true });
    sourceBundle = tempStage;
  }

  try {
    if (commandExists("agy")) {
      const val = run("agy", ["plugin", "validate", sourceBundle]);
      if (val.status !== 0) {
        throw new Error(`agy plugin validate failed:\n${val.stdout}\n${val.stderr}`);
      }
      if (dryRun) {
        console.log(`[agy] (dry-run) agy plugin validate passed for ${sourceBundle}`);
        return;
      }
      const inst = run("agy", ["plugin", "install", sourceBundle]);
      if (inst.status !== 0) {
        const errOut = `${inst.stdout || ""}\n${inst.stderr || ""}`;
        const installedDst = join(DEFAULT_AGY_PLUGINS_DIR, "shan-harness");
        if (/being used by another process|EBUSY|Access is denied|EPERM/i.test(errOut) && existsSync(installedDst)) {
          // Windows holds a directory watcher lock while agy is running; sync files in-place.
          let written = 0;
          const expected = new Set();
          for (const file of listFiles(sourceBundle)) {
            const rel = relative(sourceBundle, file);
            expected.add(rel.replace(/\\/g, "/"));
            if (installFile(file, join(installedDst, rel), null, installedDst, false) === "written") written++;
          }
          const removed = pruneExtraFiles(installedDst, expected, null, installedDst, false);
          console.log(`[agy] plugin dir locked by running agy; synced ${written} updated, ${removed} removed file(s) in-place to ${installedDst}`);
          return;
        }
        throw new Error(`agy plugin install failed:\n${errOut}`);
      }
      console.log(`[agy] installed via 'agy plugin install ${sourceBundle}'`);
      return;
    }

    const fallbackDst = join(DEFAULT_AGY_PLUGINS_DIR, "shan-harness");
    if (!dryRun) {
      copyTreeClean(sourceBundle, fallbackDst);
    }
    console.log(`[agy] agy CLI not on PATH; ${dryRun ? "(dry-run) would copy" : "copied"} bundle to ${fallbackDst}`);
  } finally {
    if (tempStage) rmSync(tempStage, { recursive: true, force: true });
  }
}

function cmdInstall(opts) {
  const target = String(opts.target || "both").toLowerCase();
  if (!["opencode", "agy", "both"].includes(target)) {
    throw new Error(`Invalid --target "${target}". Use opencode, agy, or both.`);
  }
  if (target === "opencode" || target === "both") installOpenCode(opts);
  if (target === "agy" || target === "both") installAgy(opts);
}

function uninstallOpenCode(opts) {
  const targetDir = resolve(typeof opts.dest === "string" ? opts.dest : DEFAULT_OPENCODE_DIR);
  const dryRun = Boolean(opts["dry-run"]);
  const manifest = readManifest(targetDir);
  if (!manifest) {
    console.log(`[opencode] ${dryRun ? "(dry-run) " : ""}no ${MANIFEST_NAME} in ${targetDir}; nothing to uninstall`);
    return;
  }

  const managed = manifest.files;
  const restored = new Set();
  let restoredCount = 0;
  let removed = 0;
  let kept = 0;

  // Oldest backup first: that is the state before the first harness install.
  // Restore only a file the manifest still owns and whose current content is
  // the installed content; anything the user edited after install stays.
  for (const backupRoot of listBackupRoots(targetDir).reverse()) {
    for (const file of listFiles(backupRoot)) {
      const rel = relative(backupRoot, file).replace(/\\/g, "/");
      if (!isRestorableRel(rel) || !(rel in managed) || restored.has(rel)) continue;
      const dst = join(targetDir, rel);
      if (existsSync(dst) && sha256File(dst) !== managed[rel]) continue;
      if (!dryRun) {
        mkdirSync(dirname(dst), { recursive: true });
        cpSync(file, dst);
        rmSync(file, { force: true });
      }
      restored.add(rel);
      restoredCount++;
    }
    if (!dryRun) pruneEmptyDirs(backupRoot, backupRoot);
    if (!dryRun && existsSync(backupRoot) && readdirSync(backupRoot).length === 0) {
      rmdirSync(backupRoot);
    }
  }

  for (const [rel, hash] of Object.entries(managed)) {
    if (restored.has(rel)) continue;
    const file = join(targetDir, rel);
    if (!existsSync(file)) continue;
    if (sha256File(file) !== hash) {
      kept++;
      console.log(`[opencode] keep modified file ${rel}`);
      continue;
    }
    if (!dryRun) rmSync(file, { force: true });
    removed++;
  }

  if (!dryRun) {
    for (const sub of RESTORE_DIRS) {
      const root = join(targetDir, sub);
      if (existsSync(root)) pruneEmptyDirs(root, root);
    }
    const backupRootDir = join(targetDir, ".harness-backup");
    if (existsSync(backupRootDir) && readdirSync(backupRootDir).length === 0) {
      rmdirSync(backupRootDir);
    }
    rmSync(join(targetDir, MANIFEST_NAME), { force: true });
  }

  console.log(
    `[opencode] ${dryRun ? "(dry-run) " : ""}target=${targetDir} restored=${restoredCount} removed=${removed} kept=${kept}`,
  );
}

function uninstallAgy(opts) {
  const dryRun = Boolean(opts["dry-run"]);
  if (commandExists("agy")) {
    if (dryRun) {
      console.log("[agy] (dry-run) would run 'agy plugin uninstall shan-harness'");
      return;
    }
    const res = run("agy", ["plugin", "uninstall", "shan-harness"]);
    if (res.status !== 0) {
      console.log(`[agy] 'agy plugin uninstall shan-harness' failed; remove the plugin from agy's plugin UI.\n${(res.stderr || res.stdout || "").trim()}`);
      return;
    }
    console.log("[agy] uninstalled shan-harness via 'agy plugin uninstall'");
    return;
  }
  const pluginDir = join(DEFAULT_AGY_PLUGINS_DIR, "shan-harness");
  if (!existsSync(pluginDir)) {
    console.log(`[agy] ${dryRun ? "(dry-run) " : ""}no plugin directory at ${pluginDir}`);
    return;
  }
  if (!dryRun) rmSync(pluginDir, { recursive: true, force: true });
  console.log(`[agy] ${dryRun ? "(dry-run) would remove" : "removed"} ${pluginDir}`);
}

function cmdUninstall(opts) {
  const target = String(opts.target || "both").toLowerCase();
  if (!["opencode", "agy", "both"].includes(target)) {
    throw new Error(`Invalid --target "${target}". Use opencode, agy, or both.`);
  }
  if (target === "opencode" || target === "both") uninstallOpenCode(opts);
  if (target === "agy" || target === "both") uninstallAgy(opts);
}

function cmdDoctor() {
  let failures = 0;
  const check = (label, ok, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures++;
  };

  // 1. JS syntax checks in repo & installed plugins
  const jsFiles = [
    ...allPluginFiles().map((entry) => entry.file),
    ...listFiles(join(AGY_BUNDLE, "hooks")).filter((f) => /\.(m?js)$/.test(f)),
  ];
  for (const f of jsFiles) {
    const res = run(process.execPath, ["--check", f]);
    check(`syntax ${relative(REPO_ROOT, f)}`, res.status === 0, res.stderr?.trim());
  }

  // 2. Check no secrets leaked into repo
  const repoFiles = listFiles(REPO_ROOT, new Set([".git", "node_modules"]));
  const leaked = repoFiles.filter((f) => /[\\/]\.secrets[\\/]|-key$/i.test(f));
  check("no secret files in repo", leaked.length === 0, leaked.join(", "));

  // 3. Check decision API key & browse MCP binary availability
  const hasKey =
    Boolean(process.env.GEMINI_DECISION_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) ||
    existsSync(join(DEFAULT_OPENCODE_DIR, ".secrets", "gemini-decision-key")) ||
    existsSync(join(homedir(), ".gemini", "config", ".secrets", "gemini-decision-key"));
  console.log(`INFO decision-api-key=${hasKey ? "present" : "missing (hooks/plugins will fail open)"}`);
  const browseCmd = resolveBrowseCommand();
  console.log(`INFO browse-mcp=${browseCmd ? browseCmd.join(" ") : "missing (run install or npm i -g @opencode/browse)"}`);

  // 4. OpenCode installed parity
  const opSkills = collectSkillDirs(join(DEFAULT_OPENCODE_DIR, "skills"));
  check("opencode installed skills", opSkills.length > 0, `${opSkills.length} skills`);

  // 5. agy plugin validate
  if (commandExists("agy")) {
    const val = run("agy", ["plugin", "validate", AGY_BUNDLE]);
    check("agy plugin validate", val.status === 0, (val.stderr || val.stdout || "").trim().split(/\r?\n/).pop());
  } else {
    console.log("INFO agy CLI not on PATH; skipped agy plugin validate");
  }

  if (failures > 0) process.exitCode = 1;
}

function printHelp() {
  console.log(`shan-harness <command> [options]

Commands:
  pack      [--source <opencode-dir>] [--agents <AGENTS.md>]
  install   [--target opencode|agy|both] [--dest <opencode-dir>] [--project <dir>] [--plugins-only] [--dry-run] [--no-backup] [--skip-mcp]
  uninstall [--target opencode|agy|both] [--dest <opencode-dir>] [--dry-run]
  doctor

--plugins-only installs only the four OpenCode guardrail plugins and leaves
AGENTS.md, skills/, commands/, agents/, and opencode.json untouched.
`);
}

try {
  const { cmd, opts } = parseArgs(process.argv);
  if (cmd === "pack") cmdPack(opts);
  else if (cmd === "install") cmdInstall(opts);
  else if (cmd === "uninstall") cmdUninstall(opts);
  else if (cmd === "doctor") cmdDoctor();
  else printHelp();
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
}
