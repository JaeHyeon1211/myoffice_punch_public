// Experimental Gmail API OTP reader.
// This does not affect src/punch.js. Run manually to test API-based OTP lookup.

const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const { google } = require("googleapis");
const { getRuntimeConfig, loadConfig } = require("../src/config");

const TOKEN_PATH = path.resolve(process.cwd(), ".user-data", "gmail-api-token.json");
const AUTH_URL_PATH = path.resolve(process.cwd(), "logs", "gmail-api-auth-url.txt");
const AUTH_HTML_PATH = path.resolve(process.cwd(), "logs", "gmail-api-auth.html");
const SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"];
const LOOKBACK_MINUTES = parseInt(process.env.OTP_LOOKBACK_MINUTES || "5", 10);
const WAIT_MS = parseInt(process.env.OTP_WAIT || "120000", 10);

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function openBrowser(url) {
  if (!/^(1|true|yes|on)$/i.test(String(process.env.OPEN_BROWSER || ""))) return;
  try {
    if (process.platform === "win32") {
      spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch { }
}

function copyToClipboard(text) {
  try {
    if (process.platform === "win32") {
      const child = spawn("powershell.exe", ["-NoProfile", "-Command", "Set-Clipboard -Value $args[0]", text], {
        detached: true,
        stdio: "ignore"
      });
      child.unref();
    }
  } catch { }
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function writeAuthLinkPage(authUrl) {
  const safeUrl = escapeHtml(authUrl);
  const html = `<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>Gmail API Auth</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 32px; line-height: 1.5; }
    a { display: inline-block; margin: 12px 0; font-size: 18px; }
    textarea { width: 100%; height: 180px; }
  </style>
</head>
<body>
  <h1>Gmail API authorization</h1>
  <p>Click the link below and approve the Gmail account that receives OTP mail.</p>
  <a href="${safeUrl}">Open Google authorization</a>
  <textarea readonly>${safeUrl}</textarea>
</body>
</html>
`;
  fs.writeFileSync(AUTH_HTML_PATH, html, "utf8");
  console.log("Auth link page saved:", AUTH_HTML_PATH);
}

function pickOtpFromText(text) {
  const near = /(?:인증번호|인증 코드|verification code|security code)[^\d]{0,30}(\d{6})/i.exec(text || "");
  if (near) return near[1];
  const all = String(text || "").match(/\b\d{6}\b/g);
  return all ? all[all.length - 1] : null;
}

function createOAuthClient(config) {
  const gmail = config.gmail || {};
  const redirectUri = (gmail.redirect_uris && gmail.redirect_uris[0]) || "http://localhost:53210";

  if (!gmail.client_id || !gmail.client_secret) {
    throw new Error("config.json gmail.client_id/client_secret is required");
  }
  if (/^Y\d+-/.test(gmail.client_id)) {
    throw new Error("config.json gmail.client_id looks like it has an extra leading 'Y'.");
  }
  if (!/\.apps\.googleusercontent\.com$/.test(gmail.client_id)) {
    throw new Error("config.json gmail.client_id must end with .apps.googleusercontent.com");
  }

  return new google.auth.OAuth2(gmail.client_id, gmail.client_secret, redirectUri);
}

async function waitForAuthCode(authUrl, redirectUri) {
  const url = new URL(redirectUri);
  const port = Number(url.port || 80);
  const host = url.hostname;

  console.log("Open this URL and approve Gmail readonly access:");
  console.log(authUrl);
  ensureDir(path.dirname(AUTH_URL_PATH));
  fs.writeFileSync(AUTH_URL_PATH, authUrl + "\n", "utf8");
  console.log("Auth URL saved:", AUTH_URL_PATH);
  writeAuthLinkPage(authUrl);
  copyToClipboard(authUrl);
  console.log("Auth URL copied to clipboard. Paste it into a browser address bar if needed.");
  openBrowser(authUrl);

  return await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url, redirectUri);
        const code = reqUrl.searchParams.get("code");
        const error = reqUrl.searchParams.get("error");

        if (error) {
          res.end("Authentication failed. You can close this window.");
          reject(new Error(error));
          server.close();
          return;
        }

        if (code) {
          res.end("Authentication complete. You can close this window.");
          resolve(code);
          server.close();
        }
      } catch (e) {
        reject(e);
        server.close();
      }
    });

    server.listen(port, host, () => { });
    server.on("error", reject);
  });
}

async function authorize() {
  const config = loadConfig();
  const runtimeConfig = getRuntimeConfig(config);
  const loginHint = process.env.GMAIL_LOGIN_HINT || runtimeConfig.email || "";
  const client = createOAuthClient(config);

  if (fs.existsSync(TOKEN_PATH)) {
    client.setCredentials(JSON.parse(fs.readFileSync(TOKEN_PATH, "utf8")));
    return client;
  }

  if (loginHint) console.log("Using Gmail login hint:", loginHint);

  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    include_granted_scopes: true,
    login_hint: loginHint || undefined,
    prompt: "consent select_account",
    scope: SCOPES
  });

  const redirectUri = (config.gmail.redirect_uris && config.gmail.redirect_uris[0]) || "http://localhost:53210";
  const code = await waitForAuthCode(authUrl, redirectUri);
  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);

  ensureDir(path.dirname(TOKEN_PATH));
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(tokens, null, 2), "utf8");
  console.log("Saved token:", TOKEN_PATH);

  return client;
}

async function getMessageText(gmail, id) {
  const res = await gmail.users.messages.get({
    userId: "me",
    id,
    format: "full"
  });

  const parts = [];
  const walk = (part) => {
    if (!part) return;
    if (part.body && part.body.data) {
      parts.push(Buffer.from(part.body.data, "base64url").toString("utf8"));
    }
    for (const child of part.parts || []) walk(child);
  };

  walk(res.data.payload);
  return parts.join("\n");
}

async function getMailboxEmail(auth) {
  const gmail = google.gmail({ version: "v1", auth });
  const profile = await gmail.users.getProfile({ userId: "me" });
  return profile.data.emailAddress || "";
}

async function verifyMailbox(auth, expectedEmail) {
  if (!expectedEmail) return;
  const actualEmail = await getMailboxEmail(auth);
  console.log("Gmail mailbox:", actualEmail);
  if (actualEmail.toLowerCase() !== expectedEmail.toLowerCase()) {
    throw new Error(
      `Gmail token is for ${actualEmail}, expected ${expectedEmail}. Delete ${TOKEN_PATH} and authorize again.`
    );
  }
}

async function findLatestOtp(auth) {
  const gmail = google.gmail({ version: "v1", auth });
  const query = [
    "(인증 OR 인증번호 OR \"verification code\" OR \"security code\")",
    `newer_than:${LOOKBACK_MINUTES}m`,
    "in:inbox"
  ].join(" ");

  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const list = await gmail.users.messages.list({
      userId: "me",
      q: query,
      maxResults: 5
    });

    for (const message of list.data.messages || []) {
      const text = await getMessageText(gmail, message.id);
      const code = pickOtpFromText(text);
      if (code) return code;
    }

    await new Promise(resolve => setTimeout(resolve, 3000));
  }

  return null;
}

async function main() {
  const expectedEmail = process.env.GMAIL_LOGIN_HINT || getRuntimeConfig(loadConfig()).email || "";
  const auth = await authorize();
  await verifyMailbox(auth, expectedEmail);

  if (process.argv.includes("--auth-only")) {
    console.log("Gmail API auth OK.");
    return;
  }

  const code = await findLatestOtp(auth);

  if (!code) {
    console.error("No OTP found via Gmail API.");
    process.exitCode = 1;
    return;
  }

  console.log("Latest OTP:", code);
}

if (require.main === module) main().catch(err => {
  console.error(err.message || err);
  process.exitCode = 1;
});
