const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const checks = [];

function exists(relativePath) {
  return fs.existsSync(path.join(root, relativePath));
}

function add(status, label, detail = "") {
  checks.push({ status, label, detail });
}

function readJson(relativePath) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8").replace(/^\uFEFF/, ""));
  } catch (err) {
    return { __error: err.message || String(err) };
  }
}

function commandVersion(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: false });
  if (result.status !== 0) return "";
  return String(result.stdout || result.stderr || "").trim();
}

const nodeVersion = commandVersion("node", ["-v"]);
add(Boolean(nodeVersion), "Node.js installed", nodeVersion || "node command not found");

add(exists("node_modules"), "npm packages installed", exists("node_modules") ? "node_modules found" : "run setup.bat or npm.cmd install");
add(exists("in.bat") && exists("out.bat"), "punch batch files", "in.bat / out.bat");

if (!exists("config.json")) {
  add(false, "config.json", "copy config.example.json to config.json and fill it in");
} else {
  const config = readJson("config.json");
  if (config.__error) {
    add(false, "config.json parse", config.__error);
  } else {
    const email = config.account && config.account.google_email;
    const password = config.account && config.account.google_password;
    const clientId = config.gmail && config.gmail.client_id;
    const clientSecret = config.gmail && config.gmail.client_secret;
    const redirectUris = config.gmail && config.gmail.redirect_uris;
    const baseUrl = config.site && config.site.base_url;
    const loginButtonText = config.site && config.site.login_button_text;
    const dashboardTitle = config.site && config.site.dashboard_title;

    add(Boolean(email && !/^your\./i.test(email)), "config account email", email ? "present" : "missing");
    add(Boolean(password && !/^YOUR_/i.test(password)), "config Google password", password ? "present" : "missing");
    add(Boolean(baseUrl && !/your-office-site\.example\.com/i.test(baseUrl)), "config site base_url", baseUrl || "missing");
    add(Boolean(loginButtonText && !/^YOUR_/i.test(loginButtonText)), "config site login_button_text", loginButtonText ? "present" : "missing");
    add(Boolean(dashboardTitle && !/^YOUR_/i.test(dashboardTitle)), "config site dashboard_title", dashboardTitle ? "present" : "missing");
    add(Boolean(clientId && /\.apps\.googleusercontent\.com$/.test(clientId) && !/^Y\d+-/.test(clientId)), "Gmail OAuth client_id", clientId ? "format checked" : "missing");
    add(Boolean(clientSecret && !/^YOUR_/i.test(clientSecret)), "Gmail OAuth client_secret", clientSecret ? "present" : "missing");
    add(Array.isArray(redirectUris) && redirectUris.includes("http://localhost:53210"), "Gmail OAuth redirect URI", "http://localhost:53210");
  }
}

add(exists(".user-data/gmail-api-token.json"), "Gmail API token", exists(".user-data/gmail-api-token.json") ? "authorized" : "run npm.cmd run auth:gmail");
add(exists(".user-data/chrome-profile"), "persistent Chrome profile", exists(".user-data/chrome-profile") ? "profile folder found" : "run profile-login-test.bat");
add(exists("assets/icons/punch-in.ico") && exists("assets/icons/punch-out.ico"), "desktop shortcut icons", "assets/icons");

let failed = 0;
for (const check of checks) {
  const mark = check.status ? "[OK]" : "[NEED]";
  if (!check.status) failed += 1;
  console.log(`${mark} ${check.label}${check.detail ? ` - ${check.detail}` : ""}`);
}

if (failed) {
  console.log("");
  console.log(`Setup check finished with ${failed} item(s) to fix.`);
  process.exitCode = 1;
} else {
  console.log("");
  console.log("Setup check passed.");
}
