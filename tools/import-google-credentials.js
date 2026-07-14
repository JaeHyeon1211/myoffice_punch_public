const fs = require("fs");
const os = require("os");
const path = require("path");

const CONFIG_PATH = path.resolve(process.cwd(), "config.json");
const EXAMPLE_CONFIG_PATH = path.resolve(process.cwd(), "config.example.json");
const DEFAULT_REDIRECT_URIS = ["http://localhost:53210"];
const DEFAULT_FILE_PATTERNS = [
  /^credentials(?:\.\w+)?\.json$/i,
  /^client_secret.*\.json$/i,
  /^oauth.*\.json$/i,
  /^google-credentials.*\.json$/i
];

function usage() {
  console.log([
    "Usage:",
    "  npm.cmd run import:gmail -- <path-to-oauth-json>",
    "  npm.cmd run import:gmail",
    "",
    "If no path is given, this tool looks for credentials.json/client_secret*.json",
    "in the project folder and the user's Downloads folder.",
    "",
    "Options:",
    "  --dry-run   Validate the OAuth JSON without changing config.json"
  ].join("\n"));
}

function hasFlag(name) {
  return process.argv.slice(2).includes(name);
}

function positionalArgs() {
  return process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new Error(`Failed to read JSON: ${file}\n${e.message}`);
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function ensureConfig() {
  if (fs.existsSync(CONFIG_PATH)) return readJson(CONFIG_PATH);
  if (!fs.existsSync(EXAMPLE_CONFIG_PATH)) {
    throw new Error("config.json was not found and config.example.json is missing.");
  }

  const config = readJson(EXAMPLE_CONFIG_PATH);
  writeJson(CONFIG_PATH, config);
  console.log("Created config.json from config.example.json");
  return config;
}

function isCandidateFile(file) {
  return DEFAULT_FILE_PATTERNS.some((pattern) => pattern.test(path.basename(file)));
}

function listCandidateFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((name) => isCandidateFile(name))
    .map((name) => path.join(dir, name))
    .filter((file) => fs.statSync(file).isFile());
}

function latestFile(files) {
  return files
    .map((file) => ({ file, mtimeMs: fs.statSync(file).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.file || null;
}

function findCredentialsFile() {
  const explicit = positionalArgs()[0] || process.env.GOOGLE_CREDENTIALS_JSON;
  if (explicit) {
    const resolved = path.resolve(process.cwd(), explicit);
    if (!fs.existsSync(resolved)) throw new Error(`OAuth JSON file not found: ${resolved}`);
    return resolved;
  }

  const downloads = path.join(os.homedir(), "Downloads");
  const candidates = [
    ...listCandidateFiles(process.cwd()),
    ...listCandidateFiles(downloads)
  ];
  const picked = latestFile(candidates);
  if (!picked) {
    throw new Error("OAuth JSON file was not found. Put credentials.json in this folder or pass the file path.");
  }
  return picked;
}

function extractInstalledClient(raw) {
  if (raw.installed) return raw.installed;
  if (raw.web) {
    throw new Error("This looks like a Web application OAuth client. Create a Desktop app OAuth client instead.");
  }
  if (raw.client_id || raw.client_secret) return raw;
  throw new Error("OAuth JSON must contain an installed.client_id and installed.client_secret value.");
}

function validateClient(client) {
  if (!client.client_id || !client.client_secret) {
    throw new Error("OAuth JSON is missing client_id or client_secret.");
  }
  if (/^Y\d+-/.test(client.client_id)) {
    throw new Error("client_id looks like it has an extra leading 'Y'. Copy the value exactly from Google Cloud.");
  }
  if (!/\.apps\.googleusercontent\.com$/.test(client.client_id)) {
    throw new Error("client_id must end with .apps.googleusercontent.com.");
  }
}

function main() {
  if (hasFlag("--help") || hasFlag("-h")) {
    usage();
    return;
  }

  const dryRun = hasFlag("--dry-run");
  const credentialsFile = findCredentialsFile();
  const raw = readJson(credentialsFile);
  const client = extractInstalledClient(raw);
  validateClient(client);

  const config = ensureConfig();
  config.gmail = config.gmail || {};
  config.gmail.client_id = client.client_id;
  config.gmail.client_secret = client.client_secret;
  config.gmail.redirect_uris = Array.isArray(config.gmail.redirect_uris) && config.gmail.redirect_uris.length
    ? config.gmail.redirect_uris
    : DEFAULT_REDIRECT_URIS;

  if (dryRun) {
    console.log("Dry run OK. OAuth JSON can be imported.");
  } else {
    writeJson(CONFIG_PATH, config);
    console.log("Updated config.json gmail.client_id/client_secret.");
  }

  console.log("Source:", credentialsFile);
  console.log("Redirect URI:", config.gmail.redirect_uris[0]);
  console.log("Next: npm.cmd run auth:gmail");
}

try {
  main();
} catch (e) {
  console.error("[import:gmail] " + e.message);
  process.exit(1);
}
