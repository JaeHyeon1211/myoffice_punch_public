const path = require("path");
const { chromium } = require("playwright");
const { getRuntimeConfig, loadConfig } = require("../src/config");

const action = (process.argv[2] || "status").toLowerCase();
const cfg = loadConfig();
const runtime = getRuntimeConfig(cfg);
const baseUrl = String(runtime.baseUrl || "").trim().replace(/\/+$/, "");
if (!baseUrl || /your-office-site\.example\.com/i.test(baseUrl)) {
  throw new Error("config.json site.base_url is required");
}
const dashboardTitle = runtime.dashboardTitle || "";
const profileDir = path.resolve(process.cwd(), ".user-data", "chrome-profile");

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function isVisible(locator, timeout = 500) {
  return await locator.first().isVisible({ timeout }).catch(() => false);
}

async function clickIfVisible(locator, timeout = 800) {
  const item = locator.first();
  if (!(await isVisible(item, timeout))) return false;
  await item.click({ timeout: 1500 }).catch(() => { });
  return true;
}

async function findLogoutText(page) {
  return page.getByText(/\uB85C\uADF8\uC544\uC6C3|logout|sign\s*out/i, { exact: false });
}

async function printStatus(page) {
  const url = page.url();
  const isDashboard = (dashboardTitle && await isVisible(page.getByText(dashboardTitle, { exact: false })))
    || await isVisible(page.getByText("\uB098\uC758 \uCD9C\uD1F4\uADFC \uD604\uD669", { exact: false }))
    || await isVisible(page.getByText("\uB300\uC2DC\uBCF4\uB4DC", { exact: false }));
  const isLogin = await isVisible(page.getByText(/\uB85C\uADF8\uC778|login/i, { exact: false }));
  console.log("[profile-session] url:", url);
  console.log("[profile-session] state:", isDashboard ? "dashboard" : isLogin ? "login" : "unknown");
}

async function logout(page) {
  if (await clickIfVisible(await findLogoutText(page), 500)) {
    console.log("[profile-session] logout clicked directly");
    return true;
  }

  const candidates = [
    page.getByText(runtime.email || "", { exact: false }),
    page.locator("header [class*=profile], header [class*=user], .profile, .user, .user-info, .member-info").first(),
    page.locator("header, .header, .top, .top-wrap").first()
  ];

  for (const locator of candidates) {
    if (!(await clickIfVisible(locator, 800))) continue;
    await sleep(700);
    if (await clickIfVisible(await findLogoutText(page), 1200)) {
      console.log("[profile-session] logout clicked from menu");
      return true;
    }
  }

  await page.mouse.click(1450, 35).catch(() => { });
  await sleep(700);
  if (await clickIfVisible(await findLogoutText(page), 1200)) {
    console.log("[profile-session] logout clicked from top-right menu");
    return true;
  }

  return false;
}

async function main() {
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: process.env.PW_CHANNEL || "chrome",
    headless: false,
    ignoreHTTPSErrors: true,
    locale: "en-US",
    viewport: { width: 1600, height: 900 },
    args: ["--disable-ipv6", "--lang=en-US", "--disable-translate"]
  });

  const page = context.pages()[0] || await context.newPage();

  try {
    await page.goto(`${baseUrl}/login`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => { });
    await sleep(2000);
    await printStatus(page);

    if (action === "logout") {
      const ok = await logout(page);
      if (!ok) {
        const shot = path.resolve(process.cwd(), `profile-logout-failed-${Date.now()}.png`);
        await page.screenshot({ path: shot, fullPage: true }).catch(() => { });
        throw new Error(`Could not find logout button. Screenshot: ${shot}`);
      }

      await sleep(1500);
      await printStatus(page);
    }
  } finally {
    await context.close().catch(() => { });
  }
}

main().catch(err => {
  console.error("[profile-session]", err.message || err);
  process.exitCode = 1;
});
