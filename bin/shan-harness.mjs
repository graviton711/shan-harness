#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OPENCODE_BUNDLE = join(REPO_ROOT, "opencode");
const AGY_BUNDLE = join(REPO_ROOT, "agy-plugin");
const DEFAULT_OPENCODE_DIR = join(homedir(), ".config", "opencode");
const DEFAULT_AGY_PLUGINS_DIR = join(homedir(), ".gemini", "config", "plugins");
const OPENCODE_DIRS = ["plugins", "agents", "commands", "references", "docs"];
const SHARED_SKILLS = join(AGY_BUNDLE, "skills");

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] && !args[0].startsWith("-") ? args.shift() : "help";
  const opts = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq !== -1) {
      opts[a.slice(2, eq)] = a.slice(eq + 1);
    } else if (args[i + 1] && !args[i + 1].startsWith("--")) {
      opts[a.slice(2)] = args[++i];
    } else {
      opts[a.slice(2)] = true;
    }
  }
  return { cmd, opts };
}

function commandExists(name) {
  const probe = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(probe, [name], { stdio: "ignore" });
  return res.status === 0;
}

function run(cmd, args, cwd = REPO_ROOT) {
  return spawnSync(cmd, args, { cwd, encoding: "utf8" });
}

function listFiles(dir, ignoreNames = new Set([".git", "node_modules", ".secrets"])) {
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

function sanitizeOpencodeConfig(rawText) {
  const home = homedir();
  const escapedHome = home.replace(/\\/g, "\\\\");
  const cfg = JSON.parse(rawText);
  if (cfg.mcp?.servers?.browse) {
    // Replace machine-specific browse binary path with a portable marker resolved on install.
    cfg.mcp.servers.browse = {
      type: "local",
      command: ["{{BROWSE_BIN}}", "mcp"],
      cwd: "{{HOME}}",
      pool: true,
      environment: {
        OPENCODE_BROWSER_RUNTIME: "auto-update",
      },
    };
  }
  const serialized = JSON.stringify(cfg, null, 4)
    .replaceAll(escapedHome, "{{HOME}}")
    .replaceAll(home, "{{HOME}}");
  return serialized + "\n";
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
    join(REPO_ROOT, "..", "Girder", "AGENTS.md"),
    join(process.cwd(), "AGENTS.md"),
    join(sourceOpenCodeDir, "AGENTS.md"),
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

function installOpenCode(opts) {
  const targetDir = resolve(typeof opts.dest === "string" ? opts.dest : DEFAULT_OPENCODE_DIR);
  const dryRun = Boolean(opts["dry-run"]);
  const noBackup = Boolean(opts["no-backup"]);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backupRoot = noBackup ? null : join(targetDir, ".harness-backup", stamp);

  let written = 0;
  let unchanged = 0;

  const syncPair = (src, dst) => {
    const res = installFile(src, dst, backupRoot, targetDir, dryRun);
    if (res === "written") written++;
    else unchanged++;
  };

  const agentsBundle = join(OPENCODE_BUNDLE, "AGENTS.md");
  if (existsSync(agentsBundle)) {
    syncPair(agentsBundle, join(targetDir, "AGENTS.md"));
  }

  for (const sub of OPENCODE_DIRS) {
    const srcSub = join(OPENCODE_BUNDLE, sub);
    if (!existsSync(srcSub)) continue;
    for (const file of listFiles(srcSub)) {
      const rel = relative(srcSub, file);
      syncPair(file, join(targetDir, sub, rel));
    }
  }

  if (existsSync(SHARED_SKILLS)) {
    for (const file of listFiles(SHARED_SKILLS)) {
      const rel = relative(SHARED_SKILLS, file);
      syncPair(file, join(targetDir, "skills", rel));
    }
  }

  const tplPath = join(OPENCODE_BUNDLE, "opencode.template.json");
  const cfgDst = join(targetDir, "opencode.json");
  const browseCmd = ensureBrowseInstalled(opts);
  if (existsSync(tplPath) && !existsSync(cfgDst)) {
    const cfg = JSON.parse(
      readFileSync(tplPath, "utf8").replaceAll("{{HOME}}", homedir().replace(/\\/g, "\\\\")),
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

  console.log(
    `[opencode] ${dryRun ? "(dry-run) " : ""}target=${targetDir} written=${written} unchanged=${unchanged}${!dryRun && backupRoot && existsSync(backupRoot) ? ` backup=${backupRoot}` : ""}`,
  );
}

function installAgy(opts) {
  const dryRun = Boolean(opts["dry-run"]);
  ensureBrowseInstalled(opts);
  if (commandExists("agy")) {
    const val = run("agy", ["plugin", "validate", AGY_BUNDLE]);
    if (val.status !== 0) {
      throw new Error(`agy plugin validate failed:\n${val.stdout}\n${val.stderr}`);
    }
    if (dryRun) {
      console.log(`[agy] (dry-run) agy plugin validate passed for ${AGY_BUNDLE}`);
      return;
    }
    const inst = run("agy", ["plugin", "install", AGY_BUNDLE]);
    if (inst.status !== 0) {
      const errOut = `${inst.stdout || ""}\n${inst.stderr || ""}`;
      const installedDst = join(DEFAULT_AGY_PLUGINS_DIR, "shan-harness");
      if (/being used by another process|EBUSY/i.test(errOut) && existsSync(installedDst)) {
        // Windows holds a directory watcher lock while agy is running; sync files in-place.
        let written = 0;
        for (const file of listFiles(AGY_BUNDLE)) {
          const rel = relative(AGY_BUNDLE, file);
          if (installFile(file, join(installedDst, rel), null, installedDst, false) === "written") written++;
        }
        console.log(`[agy] plugin dir locked by running agy; synced ${written} updated file(s) in-place to ${installedDst}`);
        return;
      }
      throw new Error(`agy plugin install failed:\n${errOut}`);
    }
    console.log(`[agy] installed via 'agy plugin install ${AGY_BUNDLE}'`);
    return;
  }

  const fallbackDst = join(DEFAULT_AGY_PLUGINS_DIR, "shan-harness");
  if (!dryRun) {
    copyTreeClean(AGY_BUNDLE, fallbackDst);
  }
  console.log(`[agy] agy CLI not on PATH; ${dryRun ? "(dry-run) would copy" : "copied"} bundle to ${fallbackDst}`);
}

function cmdInstall(opts) {
  const target = String(opts.target || "both").toLowerCase();
  if (!["opencode", "agy", "both"].includes(target)) {
    throw new Error(`Invalid --target "${target}". Use opencode, agy, or both.`);
  }
  if (target === "opencode" || target === "both") installOpenCode(opts);
  if (target === "agy" || target === "both") installAgy(opts);
}

function cmdDoctor() {
  let failures = 0;
  const check = (label, ok, detail = "") => {
    console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
    if (!ok) failures++;
  };

  // 1. JS syntax checks in repo & installed plugins
  const jsFiles = [
    ...listFiles(join(OPENCODE_BUNDLE, "plugins")).filter((f) => /\.(m?js)$/.test(f)),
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
    existsSync(join(DEFAULT_OPENCODE_DIR, ".secrets", "gemini-decision-key"));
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
  pack    [--source <opencode-dir>] [--agents <AGENTS.md>]
  install [--target opencode|agy|both] [--dest <opencode-dir>] [--project <dir>] [--dry-run] [--no-backup] [--skip-mcp]
  doctor
`);
}

try {
  const { cmd, opts } = parseArgs(process.argv);
  if (cmd === "pack") cmdPack(opts);
  else if (cmd === "install") cmdInstall(opts);
  else if (cmd === "doctor") cmdDoctor();
  else printHelp();
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
}
