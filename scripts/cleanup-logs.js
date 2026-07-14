const fs = require("fs");
const path = require("path");

const args = new Set(process.argv.slice(2));
const daysArg = process.argv.find(arg => /^--days=\d+$/i.test(arg));
const retentionDays = daysArg ? parseInt(daysArg.split("=")[1], 10) : 30;
const dryRun = args.has("--dry-run");
const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;

const targets = [
  { dir: "logs", patterns: [/\.log$/i, /result\.txt$/i, /^gmail-api-auth-/i] },
  { dir: "errors", patterns: [/\.png$/i, /\.txt$/i, /\.log$/i] },
  { dir: ".", patterns: [/^punch-(in|out)-.*\.png$/i, /^login-only-.*\.png$/i, /^profile-logout-failed-.*\.png$/i] }
];

function shouldClean(fileName, patterns) {
  return patterns.some(pattern => pattern.test(fileName));
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dir === "." && entry.name !== "logs" && entry.name !== "errors") continue;
      files.push(...walk(fullPath));
    } else {
      files.push(fullPath);
    }
  }

  return files;
}

let checked = 0;
let removed = 0;

for (const target of targets) {
  const base = path.resolve(process.cwd(), target.dir);
  for (const file of walk(base)) {
    const name = path.basename(file);
    if (!shouldClean(name, target.patterns)) continue;
    checked++;

    const stat = fs.statSync(file);
    if (stat.mtimeMs > cutoff) continue;

    if (dryRun) {
      console.log("[dry-run] remove", file);
    } else {
      fs.unlinkSync(file);
      console.log("removed", file);
    }
    removed++;
  }
}

console.log(`${dryRun ? "would remove" : "removed"} ${removed} file(s), checked ${checked}, retention ${retentionDays} day(s)`);
