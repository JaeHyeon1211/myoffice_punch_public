// src/punch.js — site 자동 로그인 + Gmail OTP + 출/퇴근 버튼 자동 태깅
// deps: npm i playwright

const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");
const { google } = require("googleapis");
const { getRuntimeConfig, loadConfig } = require("./config");
const { ensureDir, initRunLog, timestampForFile } = require("./logger");
const {
  normalizePunchText
} = require("./time-utils");

// 실행 모드: 'in' | 'out' | (없으면 아무 것도 안 함)
const MODE = (process.env.PUNCH_MODE || process.argv[2] || "").toLowerCase();

const CFG = loadConfig();
const SITE_CFG = CFG.site || {};
const SITE_LOGIN_BUTTON_TEXT = process.env.LOGIN_BUTTON_TEXT || SITE_CFG.login_button_text || "";
const SITE_DASHBOARD_TITLE = process.env.DASHBOARD_TITLE || SITE_CFG.dashboard_title || "";
let RUNTIME_BASE_URL = "";

const RUN_LOG_PATH = initRunLog({ mode: MODE, cwd: process.cwd() });
console.log("[punch] log file:", RUN_LOG_PATH);
const OTP_LOOKBACK_MINUTES = parseInt(process.env.OTP_LOOKBACK_MINUTES || "5", 10);
const OTP_NOT_BEFORE_SKEW_MS = parseInt(process.env.OTP_NOT_BEFORE_SKEW_MS || "30000", 10);
const OTP_SOURCE = String(process.env.OTP_SOURCE || "ui").toLowerCase();
const LOGIN_ONLY = /^(1|true|yes|on)$/i.test(String(process.env.LOGIN_ONLY || ""));
const GMAIL_API_TOKEN_PATH = path.resolve(process.cwd(), ".user-data", "gmail-api-token.json");

/* ---------------- Speed tuning ------------------ */
const TUNE = {
  settleShort: parseInt(process.env.WAIT_SHORT || "80"),
  settleMed: parseInt(process.env.WAIT_MED || "700"),
  navTimeout: parseInt(process.env.NAV_TIMEOUT || "4000"),
  otpWait: parseInt(process.env.OTP_WAIT || "90000"),
  otpRetryMax: parseInt(process.env.OTP_RETRY || "6"),
  searchDwell: parseInt(process.env.OTP_SEARCH_DWELL || "2500"),
  searchAppear: parseInt(process.env.OTP_SEARCH_APPEAR || "15000"),
  rowsTry: parseInt(process.env.OTP_ROWS_TRY || "3")
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const DEBUG = /^(1|true|yes|on)$/i.test(String(process.env.DEBUG || ""));
const log = (...a) => console.log("[punch]", ...a);
const debug = (...a) => { if (DEBUG) console.log("[punch][debug]", ...a); };
const left = (deadline) => Math.max(1000, deadline - Date.now());
function cssEscape(s) { return String(s).replace(/["\\]/g, "\\$&"); }
function maskOtp(code) {
  const s = String(code || "");
  return s.length >= 2 ? `${s.slice(0, 2)}****` : "******";
}

function codedError(code, message) {
  const err = new Error(`[${code}] ${message}`);
  err.code = code;
  return err;
}

function isGoogleAccountsUrl(raw) {
  try {
    const u = new URL(String(raw));
    return /(^|\.)accounts\.google\./i.test(u.hostname);
  } catch {
    return /accounts\.google\./i.test(String(raw));
  }
}

function getRuntimeBaseUrl(value) {
  const baseUrl = String(value || "").trim().replace(/\/+$/, "");
  if (!baseUrl || /your-office-site\.example\.com/i.test(baseUrl)) {
    throw codedError("ERR_CONFIG_BASE_URL", "config.json site.base_url is required");
  }
  return baseUrl;
}

function isRuntimeSiteUrl(raw, baseUrl = RUNTIME_BASE_URL) {
  if (!baseUrl) return false;
  try {
    const current = new URL(String(raw));
    const base = new URL(String(baseUrl));
    return current.hostname === base.hostname || current.hostname.endsWith(`.${base.hostname}`);
  } catch {
    return false;
  }
}

async function reallyVisible(locator) {
  try {
    const el = locator.first();
    if (!(await el.isVisible())) return false;
    const box = await el.boundingBox();
    return !!box && box.width > 0 && box.height > 0;
  } catch { return false; }
}

/* ---------------- Robust goto ------------------- */
async function robustGoto(page, url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  page.setDefaultNavigationTimeout(Math.max(15000, timeoutMs / 2 | 0));
  const tryGoto = async (u) => {
    log("goto:", u);
    await page.goto(u, { waitUntil: "domcontentloaded", timeout: Math.max(8000, timeoutMs / 3 | 0) });
    if (page.url().startsWith("chrome-error://")) throw new Error("chrome-error");
  };
  try { await tryGoto(url); }
  catch (e1) {
    log("goto #1 failed:", e1?.message || e1);
    const toggled = url.startsWith("https:") ? url.replace(/^https:/i, "http:") : url.replace(/^http:/i, "https:");
    try { await tryGoto(toggled); }
    catch (e2) {
      log("goto #2 failed:", e2?.message || e2);
      for (let i = 0; i < 3 && Date.now() < deadline; i++) {
        log(`reload retry ${i + 1}/3`);
        await page.reload({ waitUntil: "domcontentloaded", timeout: Math.max(6000, timeoutMs / 3 | 0) }).catch(() => { });
        await sleep(600);
        if (!page.url().startsWith("chrome-error://")) return;
      }
      throw e2;
    }
  }
}

/* ---------------- Google helpers ---------------- */
function continueLocator(root) {
  return root.locator([
    'button:has-text("Continue")',
    'button span:has-text("Continue")',
    'div[role="button"]:has-text("Continue")',
    '[id="submit"]',
    '#submit',
    'button:has-text("동의")',
    'div[role="button"]:has-text("동의")',
    'button:has-text("계속")',
    'div[role="button"]:has-text("계속")',
    'button:has-text("계속하기")',
    'div[role="button"]:has-text("계속하기")'
  ].join(",")).first();
}


function getLatestGooglePage(context) {
  const pages = context.pages().filter(
    p => !p.isClosed?.() && isGoogleAccountsUrl(p.url())
  );

  if (!pages.length) return null;

  // 1순위: consent/consentsummary/oath id 페이지
  for (let i = pages.length - 1; i >= 0; i--) {
    const u = pages[i].url();
    if (/consentsummary|oauth\/id|oauth\/consent/i.test(u)) {
      return pages[i];
    }
  }

  // 2순위: password 페이지
  for (let i = pages.length - 1; i >= 0; i--) {
    const u = pages[i].url();
    if (/challenge\/pwd/i.test(u)) {
      return pages[i];
    }
  }

  // 3순위: 그냥 최신 Google 페이지
  return pages[pages.length - 1];
}

async function waitConsentProgress(page, beforeUrl, timeoutMs = 2200) {
  const start = Date.now();

  while (Date.now() - start < timeoutMs) {
    if (page.isClosed?.()) return "closed";

    const nowUrl = page.url();
    if (nowUrl !== beforeUrl) return "url-changed";

    const btn = continueLocator(page).first();

    const visible = await btn.isVisible().catch(() => false);
    if (!visible) return "button-hidden";

    const enabled = await btn.isEnabled?.().catch(() => true);
    if (!enabled) return "button-disabled";

    await sleep(120);
  }

  return "timeout";
}


async function sweepContinueCtx(context, googlePage, openerPage, maxClicks, timeoutMs) {
  let clicks = 0;
  const end = Date.now() + timeoutMs;

  const resultState = (state) => ({ clicks, state });

  async function tryClickOnce(pageRef, btnRef) {
    const waitClose = pageRef.waitForEvent("close", { timeout: 1500 })
      .then(() => "closed")
      .catch(() => null);

    const waitGUrl = pageRef.waitForURL(
      /consentsummary|oauth\/id|oauth\/consent|accountchooser|challenge|unknownerror|SetSID/i,
      { timeout: 1500 }
    ).then(() => "url").catch(() => null);

    const waitOpener = openerPage?.waitForURL?.(
      /^https?:\/\/[^/]+\/(?!login$).+/i,
      { timeout: 1500 }
    ).then(() => "opener").catch(() => null);

    await btnRef.scrollIntoViewIfNeeded().catch(() => { });

    let clicked = false;

    try {
      await btnRef.click({ timeout: 600 });
      clicked = true;
    } catch { }

    if (!clicked) {
      try {
        await btnRef.evaluate(el => el.click());
        clicked = true;
      } catch { }
    }

    if (!clicked) {
      await btnRef.focus().catch(() => { });
      await pageRef.keyboard.press("Enter").catch(() => { });
    }

    return Promise.race([waitClose, waitGUrl, waitOpener]);
  }

  while (clicks < maxClicks && Date.now() < end) {
    let g = getLatestGooglePage(context) || googlePage;

    if (!g || g.isClosed?.() || !isGoogleAccountsUrl(g.url())) {
      debug("No valid Google page → break");
      break;
    }

    await g.bringToFront().catch(() => { });

    // consent summary는 아래쪽에 Continue가 있는 경우가 많음
    await g.mouse.wheel(0, 1200).catch(() => { });
    await sleep(120);

    let btn = continueLocator(g).first();
    let visible = await btn.isVisible().catch(() => false);

    if (!visible) {
      await g.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
      await sleep(150);
      btn = continueLocator(g).first();
      visible = await btn.isVisible().catch(() => false);
    }

    if (!visible) {
      debug("continue button not visible");
      break;
    }

    const beforeUrl = g.url();
    const beforePath = shortUrl(beforeUrl);

    log("continue/consent → click");
    await tryClickOnce(g, btn);

    clicks++;

    const progress1 = await waitConsentProgress(g, beforeUrl, 2200).catch(() => "timeout");
    debug("consent progress #1:", progress1);

    const currentGoogle = getLatestGooglePage(context);
    if (!currentGoogle) {
      const openerUrl = openerPage?.url?.() || "";
      if (isRuntimeSiteUrl(openerUrl)) {
        debug("No Google page remains and opener is site");
        return resultState("returned");
      }
      return resultState("closed");
    }

    const afterPath1 = shortUrl(currentGoogle.url());

    if (afterPath1 !== beforePath) {
      debug("continue path changed:", beforePath, "→", afterPath1);
      continue;
    }

    // 변화가 감지되면 재클릭 안 함
    if (progress1 !== "timeout") {
      debug("progress detected without retry:", progress1);
      break;
    }

    debug("continue path unchanged and no progress detected, retry once:", beforePath);

    await currentGoogle.bringToFront().catch(() => { });
    await currentGoogle.mouse.wheel(0, 1200).catch(() => { });
    await sleep(120);

    let btn2 = continueLocator(currentGoogle).first();
    let visible2 = await btn2.isVisible().catch(() => false);

    if (!visible2) {
      await currentGoogle.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
      await sleep(150);
      btn2 = continueLocator(currentGoogle).first();
      visible2 = await btn2.isVisible().catch(() => false);
    }

    if (!visible2) {
      debug("retry button not visible");
      break;
    }

    const beforeUrl2 = currentGoogle.url();
    const beforePath2 = shortUrl(beforeUrl2);

    log("continue/consent → click");
    await tryClickOnce(currentGoogle, btn2);

    clicks++;

    const progress2 = await waitConsentProgress(currentGoogle, beforeUrl2, 2200).catch(() => "timeout");
    debug("consent progress #2:", progress2);

    const currentGoogle2 = getLatestGooglePage(context);
    if (!currentGoogle2) {
      const openerUrl2 = openerPage?.url?.() || "";
      if (isRuntimeSiteUrl(openerUrl2)) {
        return resultState("returned");
      }
      return resultState("closed");
    }

    const afterPath2 = shortUrl(currentGoogle2.url());
    if (afterPath2 === beforePath2) {
      debug("same consent path after retry → break:", afterPath2);
      break;
    }
  }

  return { clicks, state: getLatestGooglePage(context) ? "stayed" : "closed" };
}

/* -------------- Stage detection ----------------- */
async function detectStage(page) {
  const url = page.url();

  if (/\/signin\/challenge\/pwd|\/challenge\/pwd/i.test(url)) return "password";

  const pw = page.locator('#password input[name="Passwd"], input[name="Passwd"]').first();
  try {
    if (await pw.isVisible({ timeout: 80 }).catch(() => false)) return "password";
  } catch { }

  const idIn = page.locator('#identifierId').first();
  const idNext = page.locator('#identifierNext').first();
  if (
    await idIn.isVisible().catch(() => false) &&
    await idNext.isVisible().catch(() => false)
  ) return "identifier";

  if (/oauthchooseaccount|accountchooser/i.test(url)) return "choose";

  if (/consentsummary|oauth\/id|oauth\/consent|oauth2\/v2\/auth/i.test(url)) return "consent";

  if (
    /info\/unknownerror|signin\/v2\/disabled|signin\/v2\/challenge|signin\/rejected|\/accounts\/SetSID/i.test(url)
  ) return "transitional";

  if (/\/signin\/identifier|ServiceLogin/i.test(url)) return "identifier";

  return "unknown";
}


async function waitForEditableInput(input, timeout = 12000) {
  const start = Date.now();

  while (Date.now() - start < timeout) {
    const visible = await input.isVisible().catch(() => false);
    const enabled = await input.isEnabled().catch(() => false);
    const editable = await input.isEditable().catch(() => false);
    const box = await input.boundingBox().catch(() => null);

    if (visible && enabled && editable && box && box.width > 0 && box.height > 0) {
      return true;
    }

    await sleep(250);
  }

  return false;
}

async function setInputValueVerified(input, value, opts = {}) {
  const expected = String(value);
  const timeout = opts.timeout || 12000;
  const attempts = opts.attempts || 4;
  const typeDelay = opts.typeDelay || 20;

  if (!(await waitForEditableInput(input, timeout))) return false;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    await input.scrollIntoViewIfNeeded().catch(() => { });
    await input.click({ clickCount: 3, timeout: 1000 }).catch(() => { });
    await input.focus().catch(() => { });

    if (attempt === 1) {
      await input.fill(expected, { timeout: 2500 }).catch(() => { });
    } else if (attempt === 2) {
      await input.evaluate((el, val) => {
        const nativeSetter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value"
        )?.set;
        nativeSetter?.call(el, String(val));
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, expected).catch(() => { });
    } else {
      const selAll = process.platform === "darwin" ? "Meta+A" : "Control+A";
      await input.press(selAll).catch(() => { });
      await input.press("Backspace").catch(() => { });
      await input.type(expected, { delay: typeDelay }).catch(() => { });
    }

    await sleep(250);
    const actual = await input.inputValue().catch(() => "");
    if (actual === expected) return true;

    log(`input verify retry ${attempt}/${attempts}`);
    await sleep(500);
  }

  return false;
}

async function clickWhenReadyOrEnter(next, page, timeout = 6000) {
  const start = Date.now();

  while (Date.now() - start < timeout) {
    const visible = await next.isVisible().catch(() => false);
    const enabled = await next.isEnabled().catch(() => false);

    if (visible && enabled) {
      await next.click({ timeout: 1000 }).catch(() => { });
      return true;
    }

    await sleep(200);
  }

  await page.keyboard.press("Enter").catch(() => { });
  return false;
}

async function doIdentifier(page, email) {
  const input = page.locator('#identifierId').first();
  const next = page.locator('#identifierNext, #identifierNext button').first();
  const pw = page.locator('input[name="Passwd"][type="password"]').first();

  if (!(await waitForEditableInput(input, 15000))) return false;

  const current = (await input.inputValue().catch(() => "")).trim().toLowerCase();
  const target = String(email).trim().toLowerCase();

  if (current !== target) {
    log("identifier → fill");
    const filled = await setInputValueVerified(input, email, { timeout: 15000, attempts: 5 });
    if (!filled) {
      log("identifier fill failed");
      return false;
    }
    log("identifier filled OK");
  } else {
    log("identifier already filled");
  }

  await clickWhenReadyOrEnter(next, page, 6000);

  // 핵심: 클릭 직후 바로 재입력하지 말고 전환 대기
  const t0 = Date.now();
  while (Date.now() - t0 < 7000) {
    const url = page.url();

    // 1) 패스워드 화면 도착
    if (/\/signin\/challenge\/pwd|\/challenge\/pwd/i.test(url)) {
      log("identifier → password url detected");
      return "password";
    }

    // 2) consent/continue 화면 도착
    if (/oauth\/id|consentsummary/i.test(url)) {
      log("identifier → consent url detected");
      return "consent";
    }

    // 3) 비번 입력칸이 실제로 보이면 성공
    if (await pw.isVisible().catch(() => false)) {
      log("identifier → password field visible");
      return "password";
    }

    // 4) 아직 identifier인데 로딩 중이면 잠깐 더 기다림
    // Google은 버튼 클릭 직후 잠깐 정지된 것처럼 보일 수 있음
    await page.waitForTimeout(100);
  }

  // timeout이어도 일단 다음 루프에서 다시 판단하게 함
  log("identifier submitted → waiting transition");
  return "waiting";
}

async function doPassword(page, password) {
  const input = page.locator('input[name="Passwd"][type="password"]').first();

  if (!(await waitForEditableInput(input, 15000))) return false;

  log("password → fill (verified)");

  const filled = await setInputValueVerified(input, password, {
    timeout: 15000,
    attempts: 5,
    typeDelay: 30
  });
  if (!filled) {
    log("password fill failed");
    return false;
  }

  log("password filled OK");
  return true;
}

// 새 헬퍼 추가
async function fastFillGooglePassword(anyPage, password) {
  const frames = anyPage.frames();

  for (const f of frames) {
    const input = f.locator('input[name="Passwd"][type="password"]').first();

    if (!(await waitForEditableInput(input, 6000))) continue;

    try {
      if (await setInputValueVerified(input, password, { timeout: 6000, attempts: 3, typeDelay: 20 })) {
        return true;
      }
    } catch { }
  }

  return false;
}

/* -------------- Site login button ---------------- */
async function getSiteLoginButton(page) {
  if (SITE_LOGIN_BUTTON_TEXT) {
    const exact = new RegExp(SITE_LOGIN_BUTTON_TEXT.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const configuredRole = page.getByRole("button", { name: exact });
    if (await configuredRole.count()) return configuredRole.first();
    const configuredText = page.getByText(exact);
    if (await configuredText.count()) return configuredText.first();
    const configuredFilter = page.locator('button, [role="button"]').filter({ hasText: exact });
    if (await configuredFilter.count()) return configuredFilter.first();
  }

  const genericLogin = /계정으로\s*로그인|Google\s*계정|Google.*로그인|로그인/i;
  const byRole = page.getByRole('button', { name: genericLogin });
  if (await byRole.count()) return byRole.first();
  const byText = page.getByText(genericLogin);
  if (await byText.count()) return byText.first();
  const byFilter = page.locator('button, [role="button"]').filter({ hasText: genericLogin });
  if (await byFilter.count()) return byFilter.first();
  return page.locator('button, [role="button"]').filter({ hasText: /로그인/i }).first();
}
async function isSiteLoginStartPage(page) {
  if (!/\/login(?:$|[?#])/i.test(page.url())) return false;
  const codeSel = 'input[placeholder*="?몄쬆肄붾뱶"], input[name*="code" i], input[id*="code" i], .form-input.isEssential';
  const codeVisible = await page.locator(codeSel).first().isVisible().catch(() => false);
  const modalVisible = await page.getByText("濡쒓렇??2李??몄쬆", { exact: false }).first().isVisible().catch(() => false);
  if (codeVisible || modalVisible) return false;

  const btn = await getSiteLoginButton(page);
  return await btn.isVisible({ timeout: 600 }).catch(() => false);
}

async function isDashboardVisible(page) {
  const locators = [
    page.locator(".co-btn-wrap, button.commute-btn, .main-wrap, .dashboard").first(),
    page.getByText("\uB098\uC758 \uCD9C\uD1F4\uADFC \uD604\uD669", { exact: false }).first(),
    page.getByText("\uB300\uC2DC\uBCF4\uB4DC", { exact: false }).first()
  ];
  if (SITE_DASHBOARD_TITLE) {
    locators.unshift(page.getByText(SITE_DASHBOARD_TITLE, { exact: false }).first());
  }

  for (const locator of locators) {
    if (await locator.isVisible({ timeout: 150 }).catch(() => false)) return true;
  }

  return false;
}

function normalizeEmailAddress(value) {
  return String(value || "").replace(/\s+/g, "").toLowerCase();
}

async function readDashboardEmail(page) {
  const bodyText = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
  const compact = bodyText.replace(/\s+/g, "");
  const matches = compact.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig) || [];
  return matches[0] || "";
}

async function isExpectedDashboardAccount(page, expectedEmail) {
  if (!expectedEmail) return true;

  const actualEmail = await readDashboardEmail(page);
  if (!actualEmail) {
    log("dashboard account email not found");
    return false;
  }

  const ok = normalizeEmailAddress(actualEmail) === normalizeEmailAddress(expectedEmail);
  log(`dashboard account email: ${actualEmail} (${ok ? "matched" : "mismatch"})`);
  return ok;
}

async function clickVisible(locator, timeout = 800) {
  const item = locator.first();
  if (!(await item.isVisible({ timeout }).catch(() => false))) return false;
  await item.click({ timeout: 1500 }).catch(() => { });
  return true;
}

async function clickLogoutIfVisible(page, timeout = 1000) {
  return await clickVisible(page.getByText(/\uB85C\uADF8\uC544\uC6C3|logout|sign\s*out/i, { exact: false }), timeout);
}

async function logoutSite(page, expectedEmail) {
  if (await clickLogoutIfVisible(page, 500)) return true;

  const candidates = [
    expectedEmail ? page.getByText(expectedEmail, { exact: false }) : null,
    page.locator("header [class*=profile], header [class*=user], .profile, .user, .user-info, .member-info").first(),
    page.locator("header, .header, .top, .top-wrap").first()
  ].filter(Boolean);

  for (const locator of candidates) {
    if (!(await clickVisible(locator, 800))) continue;
    await sleep(700);
    if (await clickLogoutIfVisible(page, 1200)) return true;
  }

  await page.mouse.click(1450, 35).catch(() => { });
  await sleep(700);
  return await clickLogoutIfVisible(page, 1200);
}

async function openAccountChooser(context, page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const btn = await getSiteLoginButton(page);
  const initialDialog = await readAndCloseSwalIfAny(page, 1500);
  if (initialDialog) log("closed pre-login dialog:", normalizePunchText(initialDialog));

  while (Date.now() < deadline) {
    const dialogText = await readAndCloseSwalIfAny(page, 500);
    if (dialogText) {
      log("closed login blocking dialog:", normalizePunchText(dialogText));
      await sleep(300);
      continue;
    }

    if (await isLoggedIn(page)) {
      log("site session visible; skip Google login button");
      return "already";
    }
    if (await btn.isVisible({ timeout: 500 }).catch(() => false)) break;
    await sleep(250);
  }

  await btn.waitFor({ state: "visible", timeout: Math.max(5000, left(deadline) / 3 | 0) });
  log("Click site login button");

  const waitPopup = context.waitForEvent("page", { timeout: Math.max(5000, left(deadline) / 3 | 0) }).catch(() => null);
  const waitUrl = page.waitForURL(/accounts\.google\.com|oauth|signin|identity|auth/i, { timeout: Math.max(7000, left(deadline) / 2 | 0) }).catch(() => null);
  const waitNav = page.waitForNavigation({ timeout: Math.max(7000, left(deadline) / 2 | 0) }).catch(() => null);

  await Promise.all([btn.click({ timeout: 5000 }).catch(() => { }),
  Promise.race([waitPopup, waitUrl, waitNav]).catch(() => null)]);
  return "clicked";
}

function shortUrl(raw) {
  try {
    const u = new URL(raw);
    return `${u.hostname}${u.pathname}`;
  } catch {
    return String(raw);
  }
}

function pageLabel(raw) {
  const s = String(raw);

  if (/\/v3\/signin\/identifier/i.test(s) || /\/signin\/identifier/i.test(s)) return "google_identifier";
  if (/\/v3\/signin\/challenge\/pwd/i.test(s) || /\/challenge\/pwd/i.test(s)) return "google_password";

  if (/\/signin\/oauth\/id/i.test(s)) return "google_oauth_id";
  if (/\/signin\/oauth\/v2\/consentsummary/i.test(s)) return "google_consent_summary";
  if (/\/signin\/oauth\/consent/i.test(s)) return "google_oauth_consent";
  if (/\/accounts\/SetSID/i.test(s)) return "google_setsid";

  if (/\/info\/unknownerror/i.test(s)) return "google_unknownerror";
  if (/mail\.google\.com/i.test(s)) return "gmail";
  if (isRuntimeSiteUrl(s)) return "site";

  return "other";
}
async function handleGoogle(context, basePage, { email, password, timeoutMs }) {
  const deadline = Date.now() + timeoutMs;
  let page = basePage;
  let lastStage = "";
  let identifierSubmitted = false;
  let identifierWaitingLogged = false;
  let passwordSubmitted = false;

  for (let step = 0; step < 14; step++) {
    const pages = context.pages().filter(
      p => !p.isClosed?.() && isGoogleAccountsUrl(p.url())
    );
    let picked = null;

    // 1순위: password 페이지
    for (let i = pages.length - 1; i >= 0; i--) {
      const u = pages[i].url();
      if (/\/signin\/challenge\/pwd|\/challenge\/pwd/i.test(u)) {
        picked = pages[i];
        break;
      }
    }

    // 2순위: 최신 Google 페이지
    if (!picked && pages.length > 0) {
      picked = pages[pages.length - 1];
    }

    if (picked) page = picked;
    await page.bringToFront().catch(() => { });

    const currentUrl = page.url();
    if (!isGoogleAccountsUrl(currentUrl)) {
      const backOnSite =
        isRuntimeSiteUrl(currentUrl) ||
        isRuntimeSiteUrl(basePage?.url?.() || "");

      if (backOnSite) {
        log("Left Google:", currentUrl);
        return;
      }

      debug("temporary non-google page, keep waiting:", currentUrl);
      await sleep(150);
      continue;
    }
    const stage = await detectStage(page);
    debug("stage:", stage, "| page:", pageLabel(currentUrl), "| path:", shortUrl(currentUrl));

    if (stage === lastStage) await sleep(20);
    lastStage = stage;

    if (stage === "password") {
      identifierSubmitted = false;
      identifierWaitingLogged = false;

      if (passwordSubmitted) {
        debug("password already submitted → wait transition");
        await sleep(300);
        continue;
      }

      if (!password) {
        await sleep(120);
        continue;
      }

      await page.bringToFront().catch(() => { });

      let filled = await fastFillGooglePassword(page, password);
      if (!filled) {
        filled = await doPassword(page, password);
      }

      if (!filled) {
        debug("password stage detected, but fill not completed");
        await sleep(120);
        continue;
      }

      passwordSubmitted = true;

      const next = page.locator(
        '#passwordNext, #passwordNext button,' +
        'button:has-text("다음"), div[role="button"]:has-text("다음"), ' +
        'button:has-text("Next"), div[role="button"]:has-text("Next")'
      ).first();

      await clickWhenReadyOrEnter(next, page, 6000);

      const t0 = Date.now();
      while (Date.now() - t0 < 7000) {
        const url = page.url();

        if (/oauth\/id|consentsummary|oauth\/consent/i.test(url)) {
          log("password → consent detected");
          break;
        }

        if (!/challenge\/pwd/i.test(url)) {
          log("password page left");
          break;
        }

        await page.waitForTimeout(120).catch(() => { });
      }

      continue;
    }

    if (stage === "consent") {
      passwordSubmitted = false;
      identifierSubmitted = false;

      log("consent page detected:", pageLabel(page.url()), "|", shortUrl(page.url()));

      const pathNow = page.url();
      const maxConsentClicks = /consentsummary|oauth\/consent/i.test(pathNow) ? 2 : 3;
      const sweep = await sweepContinueCtx(context, page, basePage, maxConsentClicks, left(deadline));

      if (sweep.clicks) log(`continue x${sweep.clicks}`);

      const stillGoogle = context.pages().some(
        p => !p.isClosed?.() && isGoogleAccountsUrl(p.url())
      );

      if (!stillGoogle) {
        log("consent flow finished → leave Google handler");
        return;
      }

      // 아직 Google 페이지가 남아 있으면 종료하지 말고 다음 루프에서 계속 처리
      debug("Google consent page still remains → continue handling");
      await sleep(120);
      continue;
    }

    if (stage === "transitional") {
      passwordSubmitted = false;

      debug("transitional page:", pageLabel(page.url()), "|", shortUrl(page.url()));

      const t0 = Date.now();
      while (Date.now() - t0 < 2500) {
        if (page.isClosed?.()) {
          debug("transitional page closed");
          break;
        }

        const u = page.url();

        if (/oauth\/id|consentsummary|oauth\/consent/i.test(u)) {
          log("transitional → consent detected");
          break;
        }

        if (isRuntimeSiteUrl(u)) {
          const stillGoogle = context.pages().some(
            p => !p.isClosed?.() && isGoogleAccountsUrl(p.url())
          );
          if (!stillGoogle) {
            log("transitional → returned to site");
            return;
          }
          break;
        }

        await sleep(120);
      }

      const sweep = await sweepContinueCtx(context, page, basePage, 1, Math.min(1500, left(deadline)));
      if (sweep.clicks) log(`continue x${sweep.clicks}`);

      const stillGoogle = context.pages().some(
        p => !p.isClosed?.() && isGoogleAccountsUrl(p.url())
      );

      if (!stillGoogle && (sweep.state === "returned" || sweep.state === "closed")) {
        log("transitional flow finished → leave Google handler");
        return;
      }

      await sleep(120);
      continue;
    }

    if (stage === "choose") {
      identifierSubmitted = false;
      identifierWaitingLogged = false;
      passwordSubmitted = false;

      const byData = page.locator(`[data-email="${cssEscape(email)}"], [data-identifier="${cssEscape(email)}"]`).first();
      const byText = page.getByText(email, { exact: false });
      const byRole = page.locator('[role="link"],[role="button"],[role="option"],[role="listitem"]')
        .filter({ hasText: email }).first();

      let clickedExpectedAccount = false;
      for (const loc of [byData, byText, byRole]) {
        if (await loc.count()) {
          await loc.click({ timeout: 2000 }).catch(() => { });
          clickedExpectedAccount = true;
          await sleep(TUNE.settleShort);
          break;
        }
      }

      if (!clickedExpectedAccount) {
        clickedExpectedAccount = await page.evaluate((expectedEmail) => {
          const normalize = (value) => String(value || "").replace(/\s+/g, "").toLowerCase();
          const expected = normalize(expectedEmail);
          const elements = Array.from(document.querySelectorAll(
            '[data-email], [data-identifier], [role="link"], [role="button"], [role="option"], [role="listitem"]'
          ));
          const found = elements.find((el) => {
            const text = normalize(el.textContent);
            const dataEmail = normalize(el.getAttribute("data-email"));
            const dataIdentifier = normalize(el.getAttribute("data-identifier"));
            return text.includes(expected) || dataEmail === expected || dataIdentifier === expected;
          });

          if (!found) return false;
          found.click();
          return true;
        }, email).catch(() => false);

        if (clickedExpectedAccount) {
          log("Expected Google account selected by stored profile text");
          await sleep(TUNE.settleShort);
        }
      }

      if (!clickedExpectedAccount) {
        log("Expected Google account not selected from chooser; trying fallback");
        const useAnotherLocators = [
          page.getByText(/Use another account/i, { exact: false }),
          page.getByText(/\uB2E4\uB978\s*\uACC4\uC815\s*\uC0AC\uC6A9/i, { exact: false }),
          page.locator('[role="link"],[role="button"],[role="option"],[role="listitem"]')
            .filter({ hasText: /Use another account|\uB2E4\uB978\s*\uACC4\uC815\s*\uC0AC\uC6A9/i }).first()
        ];

        for (const useAnother of useAnotherLocators) {
          if (await clickVisible(useAnother, 1500)) {
            await sleep(500);
            break;
          }
        }
      } else {
        await sweepContinueCtx(context, page, basePage, 2, left(deadline));
      }
      continue;
    }

    if (stage === "identifier") {
      passwordSubmitted = false;

      if (identifierSubmitted) {
        if (!identifierWaitingLogged) {
          debug("identifier already submitted → wait transition");
          identifierWaitingLogged = true;
        }
        await sleep(300);
        continue;
      }

      const result = await doIdentifier(page, email);

      if (result === "password" || result === "consent") {
        identifierSubmitted = false;
        identifierWaitingLogged = false;
        await sleep(50);
        continue;
      }

      if (result === "waiting") {
        identifierSubmitted = true;
        identifierWaitingLogged = false;
        await sleep(300);
        continue;
      }
    }

    if (stage === "unknown") {
      debug("unknown stage:", pageLabel(page.url()), "|", shortUrl(page.url()));
      await sleep(120);
      continue;
    }

    await sleep(60);
  }
}

/* ============ Gmail UI: OTP 수집 유틸 ============ */
async function waitSitePostGoogleState(page, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  const codeSel = 'input[placeholder*="?몄쬆肄붾뱶"], input[name*="code" i], input[id*="code" i], .form-input.isEssential';

  while (Date.now() < deadline) {
    if (await isDashboardVisible(page)) return "dashboard";
    if (await isSiteLoginStartPage(page)) return "login";
    if (await page.locator(codeSel).first().isVisible().catch(() => false)) return "otp";
    if (await page.getByText("濡쒓렇??2李??몄쬆", { exact: false }).first().isVisible().catch(() => false)) return "otp";
    if (!/\/login(?:$|[?#])/i.test(page.url())) return "other-site";
    await sleep(250);
  }

  return await isSiteLoginStartPage(page) ? "login" : "unknown";
}

async function performGoogleLogin(context, page, { email, password, timeoutMs, attempts = 2 }) {
  const deadline = Date.now() + timeoutMs;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const chooserState = await openAccountChooser(context, page, left(deadline));
    if (chooserState === "already") return "dashboard";
    await handleGoogle(context, page, { email, password, timeoutMs: left(deadline) });

    const state = await waitSitePostGoogleState(page, Math.min(8000, left(deadline)));
    log(`site post-Google state #${attempt}: ${state}`);

    if (state !== "login") return state;
    if (attempt < attempts) {
      log("Returned to site login page; retry Google login");
      await sleep(1000);
    }
  }

  throw codedError("ERR_SITE_LOGIN_RETURNED", "Returned to site login page after Google login");
}

async function waitForGmailSearchRows(page, rowSelector, {
  minDwellMs = TUNE.searchDwell,
  appearTimeout = TUNE.searchAppear
} = {}) {
  await page.waitForTimeout(minDwellMs);
  try {
    await page.waitForSelector(rowSelector, { state: "visible", timeout: appearTimeout });
    return "rows";
  } catch {
    const bodyText = await page.locator("body").innerText().catch(() => "");
    if (/No results|No conversations matched|검색 결과 없음|일치하는 결과가 없습니다|일치하는 메일이 없습니다/i.test(bodyText)) {
      return "empty";
    }
    return "timeout";
  }
}
function pickOtpFromText(txt) {
  const near = /(?:인증번호|인증 코드|verification code|security code)[^\d]{0,20}(\d{6})/i.exec(txt);
  if (near) return near[1];
  const all = txt.match(/\b\d{6}\b/g);
  return all ? all[all.length - 1] : null;
}
function pickOtpFromApiText(txt) {
  const text = String(txt || "");
  const otpWords = [
    "\uC778\uC99D\uBC88\uD638",
    "\uC778\uC99D \uCF54\uB4DC",
    "verification code",
    "security code"
  ];
  const near = new RegExp(`(?:${otpWords.join("|")})[^\\d]{0,30}(\\d{6})`, "i").exec(text);
  if (near) return near[1];
  const all = text.match(/\b\d{6}\b/g);
  return all ? all[all.length - 1] : null;
}

function createGmailApiOAuthClient() {
  const gmailConfig = CFG.gmail || {};
  const redirectUri = (gmailConfig.redirect_uris && gmailConfig.redirect_uris[0]) || "http://localhost:53210";

  if (!gmailConfig.client_id || !gmailConfig.client_secret) {
    throw codedError("ERR_GMAIL_API_CONFIG", "config.json gmail.client_id/client_secret is required for OTP_SOURCE=api");
  }
  if (/^Y\d+-/.test(gmailConfig.client_id)) {
    throw codedError("ERR_GMAIL_API_CONFIG", "config.json gmail.client_id looks like it has an extra leading 'Y'");
  }
  if (!fs.existsSync(GMAIL_API_TOKEN_PATH)) {
    throw codedError("ERR_GMAIL_API_TOKEN", `Gmail API token missing: run npm.cmd run auth:gmail first (${GMAIL_API_TOKEN_PATH})`);
  }

  const client = new google.auth.OAuth2(gmailConfig.client_id, gmailConfig.client_secret, redirectUri);
  client.setCredentials(JSON.parse(fs.readFileSync(GMAIL_API_TOKEN_PATH, "utf8")));
  return client;
}

async function verifyGmailApiMailbox(auth, expectedEmail) {
  if (!expectedEmail) return;
  const gmail = google.gmail({ version: "v1", auth });
  const profile = await gmail.users.getProfile({ userId: "me" });
  const actualEmail = profile.data.emailAddress || "";
  log("Gmail API mailbox:", actualEmail);
  if (actualEmail.toLowerCase() !== expectedEmail.toLowerCase()) {
    throw codedError(
      "ERR_GMAIL_API_MAILBOX",
      `Gmail API token is for ${actualEmail}, expected ${expectedEmail}`
    );
  }
}

async function readGmailApiMessageText(gmail, id) {
  const res = await gmail.users.messages.get({
    userId: "me",
    id,
    format: "full"
  });

  const parts = [res.data.snippet || ""];
  const walk = (part) => {
    if (!part) return;
    if (part.body && part.body.data) {
      parts.push(Buffer.from(part.body.data, "base64url").toString("utf8"));
    }
    for (const child of part.parts || []) walk(child);
  };

  walk(res.data.payload);
  return {
    internalDate: Number(res.data.internalDate || 0),
    text: parts.join("\n")
  };
}

async function makeGmailApiOtpGetter({ email, lookbackMinutes = OTP_LOOKBACK_MINUTES, unreadOnly = false, notBeforeMs = 0 }) {
  const auth = createGmailApiOAuthClient();
  await verifyGmailApiMailbox(auth, email);
  const gmail = google.gmail({ version: "v1", auth });

  return async (waitMs = TUNE.otpWait) => {
    const deadline = Date.now() + waitMs;
    const sinceMs = Math.max(Date.now() - lookbackMinutes * 60 * 1000, Number(notBeforeMs) || 0);
    const query = [
      email ? `to:${email}` : "",
      `(\uC778\uC99D OR \uC778\uC99D\uBC88\uD638 OR "verification code" OR "security code")`,
      "newer_than:1d",
      unreadOnly ? "is:unread" : "",
      "in:inbox"
    ].filter(Boolean).join(" ");

    while (Date.now() < deadline) {
      const list = await gmail.users.messages.list({
        userId: "me",
        q: query,
        maxResults: 10
      });

      for (const message of list.data.messages || []) {
        const full = await readGmailApiMessageText(gmail, message.id);
        if (full.internalDate && full.internalDate < sinceMs) {
          debug("Gmail API OTP candidate skipped by age:", new Date(full.internalDate).toISOString());
          continue;
        }
        const code = pickOtpFromApiText(full.text);
        if (code) return code;
      }

      await sleep(3000);
    }

    return null;
  };
}

async function extractLatestOtpFromThread(p) {
  try {
    const expandAll = p.locator('div.ajR a, span.aH3');
    const cnt = await expandAll.count();
    for (let i = 0; i < Math.min(cnt, 6); i++) {
      await expandAll.nth(i).click().catch(() => { });
      await p.waitForTimeout(150);
    }
  } catch { }
  await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => { });
  await p.waitForTimeout(300);

  const bodies = p.locator('div.a3s.aiL, div.a3s');
  const n = await bodies.count();
  for (let i = n - 1; i >= 0; i--) {
    try {
      const body = bodies.nth(i);
      await body.waitFor({ state: "visible", timeout: 4000 }).catch(() => { });
      const txt = await body.innerText().catch(() => "");
      const code = pickOtpFromText(txt || "");
      if (code) return code;
    } catch { }
  }
  return null;
}
async function makeGmailUiOtpGetter(context, {
  email,
  lookbackMinutes = OTP_LOOKBACK_MINUTES,
  unreadOnly = true,
  maxRowsToTry = TUNE.rowsTry
}) {
  return async (waitMs = TUNE.otpWait) => {
    const deadline = Date.now() + waitMs;
    const q = [
      `to:${email}`,
      `(인증 OR 인증번호 OR "verification code" OR "security code")`,
      `newer_than:${lookbackMinutes}m`,
      unreadOnly ? `is:unread` : ``,
      `in:inbox`
    ].filter(Boolean).join(" ");

    const url = `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(q)}`;
    const p = await context.newPage();

    // 빠른 폴링: 초기 600ms, +400, 최대 4000ms
    let backoff = 600;

    try {
      while (Date.now() < deadline) {
        await p.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => { });

        const rowSel = unreadOnly ? "tr.zA.zE" : "tr.zA";
        const state = await waitForGmailSearchRows(p, rowSel);

        if (state === "rows") {
          const rows = p.locator(rowSel);
          const count = await rows.count();
          const tryN = Math.min(count, Math.max(1, maxRowsToTry));

          for (let i = 0; i < tryN; i++) {
            await rows.nth(i).click().catch(() => { });
            await p.locator("div.a3s.aiL, div.a3s").first().waitFor({ state: "visible", timeout: 15000 }).catch(() => { });

            const code = await extractLatestOtpFromThread(p);
            if (code) return code;

            await p.goBack().catch(() => { });
            await p.waitForTimeout(500);
          }

          await p.waitForTimeout(backoff);
          backoff = Math.min(backoff + 400, 4000);
          continue;
        }

        if (state === "empty") {
          await p.waitForTimeout(backoff);
          backoff = Math.min(backoff + 400, 4000);
          continue;
        }

        await p.waitForTimeout(backoff);
        backoff = Math.min(backoff + 400, 4000);
        await p.reload({ waitUntil: "domcontentloaded" }).catch(() => { });
      }
      throw new Error("Gmail UI에서 최신 OTP를 찾지 못했습니다.");
    } finally {
      await p.close().catch(() => { });
    }
  };
}

/* ============ 입력 보정 ============ */
async function forceClearInput(input) {
  try { await input.scrollIntoViewIfNeeded().catch(() => { }); } catch { }
  await input.click({ clickCount: 3 }).catch(() => { });
  const selAll = process.platform === "darwin" ? "Meta+A" : "Control+A";
  await input.press(selAll).catch(() => { });
  await input.press("Backspace").catch(() => { });
  await input.fill("").catch(() => { });
  try {
    await input.evaluate((el) => {
      el.value = "";
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  } catch { }
}

// ★ 속도최적화 버전: evaluate로 즉시 값 주입 + 최소 이벤트 + blur
async function forceSetInput(input, text) {
  const val = String(text);

  try { await input.scrollIntoViewIfNeeded().catch(() => { }); } catch { }
  await input.evaluate((el, value) => {
    // 완전 초기화
    el.value = "";
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));

    // 값 주입
    el.focus();
    el.value = value;

    // 프레임워크 디바운스 우회용 최소 이벤트 세트
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: "Enter" }));
    el.blur(); // blur 트리거 (검증 로직이 blur 기반인 경우 대응)
  }, val).catch(() => { });
}

async function setOtpInstantIfSplitBoxes(page, code) {
  const boxes = page.locator(
    'input[maxlength="1"], input[aria-label*="인증"], input[autocomplete="one-time-code"]'
  ).filter({ hasNot: page.locator('[type="password"]') });

  const n = await boxes.count().catch(() => 0);
  if (n >= 6) {
    const digits = String(code).slice(0, n).split("");
    for (let i = 0; i < digits.length; i++) {
      const box = boxes.nth(i);
      await box.evaluate((el, d) => {
        el.value = d;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, digits[i]).catch(() => { });
    }
    // 마지막 칸 포커스아웃 + change 이벤트로 검증 트리거 강화
    await boxes.nth(n - 1).evaluate(el => {
      el.blur();
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }).catch(() => { });
    return true;
  }
  return false;
}

/* ============ site OTP/알럿/대시보드/버튼 ============ */
async function readAndCloseSwalIfAny(page, timeout = 5000) {
  try {
    const swal = page.locator("div.swal2-container").first();
    await swal.waitFor({ state: "visible", timeout });
    const txt = (await swal.innerText().catch(() => "")) || "";
    const okBtn = page.locator('div.swal2-container button.swal2-confirm, .swal2-actions button').first();
    if (await okBtn.count()) await okBtn.click({ timeout: 2000 }).catch(() => { });
    await swal.waitFor({ state: "hidden", timeout: 4000 }).catch(() => { });
    return txt;
  } catch { return null; }
}
async function confirmSwalIfAny(page, timeout = 4000) {
  try {
    const swal = page.locator("div.swal2-container").first();
    await swal.waitFor({ state: "visible", timeout });
    const okBtn = page.locator('div.swal2-container button.swal2-confirm, .swal2-actions button').first();
    if (await okBtn.count()) await okBtn.click({ timeout: 1500 }).catch(() => { });
    await swal.waitFor({ state: "hidden", timeout: 5000 }).catch(() => { });
  } catch { }
}

async function closePunchDonePopup(page, kind, timeout = 7000) {
  const label = kind === "out" ? "퇴근" : "출근";
  const doneText = page.getByText(
    new RegExp(`${label}.*(되었|완료|처리|성공)|${label}\\s*처리\\s*되었`, "i")
  ).first();

  await Promise.race([
    doneText.waitFor({ state: "visible", timeout }).catch(() => { }),
    page.locator("div.swal2-container, .v-dialog, .v-overlay, .modal, [role='dialog']")
      .first()
      .waitFor({ state: "visible", timeout })
      .catch(() => { })
  ]);

  const okTry = [
    page.locator("div.swal2-container button.swal2-confirm"),
    page.getByRole("button", { name: /^확인$/ }),
    page.locator('button:has-text("확인")'),
    page.locator('.v-dialog button:has-text("확인")'),
    page.locator('.v-overlay button:has-text("확인")'),
    page.locator('.modal button:has-text("확인")'),
    page.locator('[role="dialog"] button:has-text("확인")')
  ];

  let clicked = false;
  for (const loc of okTry) {
    const first = loc.first();
    if (await first.isVisible().catch(() => false)) {
      await first.click({ timeout: 1500 }).catch(() => { });
      clicked = true;
      break;
    }
  }

  if (!clicked) {
    await page.keyboard.press("Enter").catch(() => { });
  }

  await Promise.race([
    doneText.waitFor({ state: "hidden", timeout: 3000 }).catch(() => { }),
    page.locator(".swal2-container, .v-overlay, .modal, [role='dialog']")
      .first()
      .waitFor({ state: "hidden", timeout: 3000 })
      .catch(() => { })
  ]);
}
async function isLoggedIn(page) {
  if (await isDashboardVisible(page)) return true;
  if (!/\/login(?:$|[?#])/i.test(page.url())) return true;
  const codeSel = 'input[placeholder*="인증코드"], input[name*="code" i], input[id*="code" i], .form-input.isEssential';
  const codeVisible = await page.locator(codeSel).first().isVisible().catch(() => false);
  const modalVisible = await page.getByText("로그인 2차 인증", { exact: false }).first().isVisible().catch(() => false);
  if (!codeVisible && !modalVisible) {
    const dash = page.locator(".co-btn-wrap, .commute-btn, .dashboard, .main-wrap").first();
    if (await dash.isVisible().catch(() => false)) return true;
  }
  return false;
}
async function getOtpRemainingSeconds(page) {
  try {
    const t = await page.locator('.input-wrap .notice-txt', { hasText: ":" }).last().innerText();
    const m = /(\d+)\s*:\s*(\d+)/.exec(t);
    if (!m) return null;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  } catch { return null; }
}
async function waitLoginSuccess(page, timeout = 6000) {
  const start = Date.now();
  const dash = page.locator(".co-btn-wrap, button.commute-btn, .main-wrap, .dashboard").first();
  const codeSel = 'input[placeholder*="인증코드"], input[name*="code" i], input[id*="code" i], .form-input.isEssential';
  while (Date.now() - start < timeout) {
    const notLoginUrl = !/\/login(?:$|[?#])/i.test(page.url());
    const codeVisible = await page.locator(codeSel).first().isVisible().catch(() => false);
    const modalVisible = await page.getByText("로그인 2차 인증", { exact: false }).first().isVisible().catch(() => false);
    if (notLoginUrl || await dash.isVisible().catch(() => false)) return true;
    if (await isSiteLoginStartPage(page)) return false;
    if (!codeVisible && !modalVisible) return false;
    await sleep(200);
  }
  return false;
}
async function closeGmailTabs(context) {
  const closes = [];
  for (const p of context.pages()) {
    const url = p.url();
    if (/^https?:\/\/mail\.google\.com\//i.test(url)) {
      closes.push(Promise.race([
        p.close().catch(() => { }),
        sleep(1500)
      ]));
    }
  }
  await Promise.all(closes).catch(() => { });
}
async function handleSiteOtpUi(context, page, email, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const otpNotBeforeMs = Date.now() - OTP_NOT_BEFORE_SKEW_MS;

  const codeInput = page.locator(
    'input[placeholder*="인증코드"], input[name*="code" i], input[id*="code" i], .form-input.isEssential'
  ).first();

  try {
    const modal = page.getByText("로그인 2차 인증", { exact: false }).first();
    await Promise.race([
      modal.waitFor({ state: "visible", timeout: 12000 }).catch(() => { }),
      codeInput.waitFor({ state: "visible", timeout: 12000 }).catch(() => { })
    ]);
  } catch { }

  await readAndCloseSwalIfAny(page, 2000);
  if (await isSiteLoginStartPage(page)) {
    throw codedError("ERR_SITE_LOGIN_RETURNED", "Returned to site login page before OTP prompt");
  }
  if (await isLoggedIn(page)) {
    log("Already logged in before OTP input");
    await closeGmailTabs(context);
    return;
  }

  const resendBtn = page.locator('button:has-text("재전송")').first();
  const submitBtn = page.locator(
    'button:has-text("인증코드 확인"), .btn_search:has-text("인증코드 확인"), button:has-text("확인"), button:has-text("인증")'
  ).first();

  const useGmailApi = OTP_SOURCE === "api";
  const getUnreadOtp = useGmailApi
    ? await makeGmailApiOtpGetter({ email, lookbackMinutes: OTP_LOOKBACK_MINUTES, unreadOnly: true, notBeforeMs: otpNotBeforeMs })
    : await makeGmailUiOtpGetter(context, { email, lookbackMinutes: OTP_LOOKBACK_MINUTES, unreadOnly: true });
  const getAnyOtp = useGmailApi
    ? await makeGmailApiOtpGetter({ email, lookbackMinutes: OTP_LOOKBACK_MINUTES, unreadOnly: false, notBeforeMs: otpNotBeforeMs })
    : await makeGmailUiOtpGetter(context, { email, lookbackMinutes: OTP_LOOKBACK_MINUTES, unreadOnly: false });
  log(`OTP Gmail source: ${useGmailApi ? "api" : "ui"}, lookback: ${OTP_LOOKBACK_MINUTES}m, not-before: ${new Date(otpNotBeforeMs).toLocaleTimeString()}`);

  let lastUsedCode = null;

  for (let attempt = 1; attempt <= TUNE.otpRetryMax && Date.now() < deadline; attempt++) {
    if (await isLoggedIn(page)) {
      log("이미 로그인된 상태 감지 → OTP 루프 종료");
      await closeGmailTabs(context);
      log("OTP flow finished; Gmail tabs closed/skipped");
      return;
    }

    const remain = await getOtpRemainingSeconds(page);

    let code = null;
    try { code = await getUnreadOtp(Math.min(15000, left(deadline))); } catch { }
    if (!code) { try { code = await getAnyOtp(Math.min(12000, left(deadline))); } catch { } }

    if (!code) {
      if (remain !== null && remain <= 0) {
        if (await resendBtn.count()) {
          log("OTP 만료 → 재전송 클릭");
          await resendBtn.click().catch(() => { });
          await readAndCloseSwalIfAny(page, 5000);
          await forceClearInput(codeInput);
          lastUsedCode = null;
          continue;
        }
      } else { await sleep(1000); continue; }
    }

    if (code && code === lastUsedCode) { await sleep(600); continue; }

    // === 빠른 입력 + 제출 레이스 + 빠른 판별 ===
    log(`OTP 입력 시도 #${attempt} → ${maskOtp(code)}`);
    const usedSplit = await setOtpInstantIfSplitBoxes(page, code);
    if (!usedSplit) {
      await forceSetInput(codeInput, code);
    }

    // 제출: 버튼 클릭 vs Enter 를 동시에 시도 (더 빠른 쪽 채택)
    await Promise.race([
      (async () => {
        if (await submitBtn.count()) {
          return submitBtn.click({ timeout: 500 }).catch(() => { });
        }
      })(),
      page.keyboard.press("Enter").catch(() => { })
    ]);

    if (await isLoggedIn(page) || await waitLoginSuccess(page, 1000)) {
      log("OTP 검증 성공(즉시)");
      await closeGmailTabs(context);
      log("OTP flow finished; Gmail tabs closed/skipped");
      return;
    }

    let result = await Promise.race([
      page.locator('text=/인증코드가.*않습니다|유효하지|만료|잘못/i')
        .waitFor({ timeout: 1200 }).then(() => "invalid").catch(() => null),
      (async () => {
        const txt = await readAndCloseSwalIfAny(page, 1200);
        if (!txt) return null;
        if (/완료|성공|인증되었습니다|인증이 완료되었습니다/i.test(txt)) return "success";
        if (/만료|expired/i.test(txt)) return "expired";
        if (/유효하지|잘못|불일치/i.test(txt)) return "invalid";
        return "other";
      })()
    ]);

    if (result === "success" || await isLoggedIn(page) || await waitLoginSuccess(page, 1000)) {
      log("OTP 검증 성공");
      await closeGmailTabs(context);
      log("OTP flow finished; Gmail tabs closed/skipped");
      return;
    }

    lastUsedCode = code;

    if (result === "expired") {
      if (await resendBtn.count()) {
        log("OTP 만료 → 재전송");
        await resendBtn.click().catch(() => { });
        await readAndCloseSwalIfAny(page, 5000);
        await forceClearInput(codeInput);
      }
      continue;
    }

    if (result === "invalid") {
      const r2 = await getOtpRemainingSeconds(page);
      if (r2 !== null && r2 > 0) { log("OTP 불일치 → 재확인"); await sleep(800); continue; }
      if (await resendBtn.count()) {
        log("시간 경과/불확실 → 재전송");
        await resendBtn.click().catch(() => { });
        await readAndCloseSwalIfAny(page, 5000);
        await forceClearInput(codeInput);
      }
      continue;
    }

    await sleep(800);
  }

  throw new Error("OTP 검증 실패 또는 타임아웃");
}

// 대시보드 로딩 대기
async function waitDashboard(page, timeout = 20000) {
  const start = Date.now();

  while (Date.now() - start < timeout) {
    if (await isDashboardVisible(page)) {
      log("dashboard visible:", page.url());
      return true;
    }

    await page.waitForTimeout(300).catch(() => { });
  }

  throw codedError("ERR_DASHBOARD_TIMEOUT", `Dashboard was not visible after ${timeout}ms. url=${page.url()}`);
}

function normalizePunchTime(value) {
  return normalizePunchText(value);
}

function isPunchTimeSet(value) {
  const text = normalizePunchTime(value);
  if (!text) return false;
  if (/\uBBF8\s*\uD0DC\uADF8|\uBBF8\uD0DC\uADF8|not\s*tagged|\uBBF8\s*\uCC98\uB9AC|\uBBF8\uCC98\uB9AC/i.test(text)) return false;
  return /\d{1,2}\s*:\s*\d{2}/.test(text) || /\uC624\uC804|\uC624\uD6C4|AM|PM/i.test(text);
}

async function saveDiagnosticScreenshot(page, prefix) {
  const ts = getTimestamp();
  ensureDir(path.resolve(process.cwd(), "errors"));
  const file = path.resolve(process.cwd(), "errors", `${prefix}-${MODE || "manual"}-${ts}.png`);
  await page.screenshot({ path: file, fullPage: true }).catch(() => { });
  return file;
}

async function readPunchTime(page, label) {
  return normalizePunchTime(await page
    .locator(`button.commute-btn:has(span:has-text("${label}")) span.co-time`)
    .first()
    .innerText()
    .catch(() => ""));
}

async function waitPunchResult(page, label, beforeTime, timeout = 8000) {
  const start = Date.now();
  let lastTime = "";

  while (Date.now() - start < timeout) {
    lastTime = await readPunchTime(page, label);
    if (isPunchTimeSet(lastTime) && lastTime !== normalizePunchTime(beforeTime)) {
      return lastTime;
    }
    await page.waitForTimeout(400);
  }

  if (isPunchTimeSet(lastTime)) return lastTime;
  throw new Error(`${kindLabel(label)} result was not confirmed. Last displayed time: ${lastTime || "(empty)"}`);
}

async function logDashboardPunchSummary(page) {
  const buttons = page.locator("button.commute-btn");
  const count = await buttons.count().catch(() => 0);
  const rows = [];

  for (let i = 0; i < count; i++) {
    const text = normalizePunchTime(await buttons.nth(i).innerText().catch(() => ""));
    if (text) rows.push(text);
  }

  if (rows.length) {
    log("dashboard punch summary:", rows.join(" | "));
  } else {
    log("dashboard punch summary: no commute button text found");
  }
}

function kindLabel(label) {
  return label || "punch";
}

async function clickPunch(page, kind) {
  const label = kind === "out" ? "퇴근" : "출근";
  const btn = page.locator(`button.commute-btn:has(span:has-text("${label}"))`).first();
  await btn.waitFor({ state: "visible", timeout: 15000 });

  const coTime = (await btn.locator("span.co-time").innerText().catch(() => "")).trim();
  const classes = (await btn.getAttribute("class").catch(() => "")) || "";
  let resultTime = coTime;

  if (kind === "out") {
    // === 퇴근 ===
    if (/미\s*태그|미태그/i.test(coTime)) {
      await btn.click().catch(() => { });
      console.log("퇴근 버튼 클릭");

      // 1) "퇴근하시겠습니까?" 확인
      await confirmSwalIfAny(page, 5000);

      // 2) "퇴근이 되었습니다/퇴근처리 되었습니다" 팝업 닫기
      await closePunchDonePopup(page, kind);

      console.log("퇴근 완료 팝업 닫힘");
    } else {
      console.log(`이미 퇴근 처리됨 (${coTime || "시간 표기 없음"})`);
      return { kind, status: "already", time: coTime };
    }

  } else {
    // === 출근 ===
    const alreadyIn = classes.includes("commute-off") || (!!coTime && !/미\s*태그|미태그/i.test(coTime));
    if (alreadyIn) {
      console.log(`이미 출근 처리됨 (${coTime || "처리됨"})`);
      await logDashboardPunchSummary(page);
      return { kind, status: "already", time: coTime };
    }

    await btn.click().catch(() => { });
    console.log("출근 버튼 클릭");

    // 1) "출근하시겠습니까?" 확인
    await confirmSwalIfAny(page, 5000);

    // 2) "출근이 되었습니다/출근처리 되었습니다" 팝업 닫기
    await closePunchDonePopup(page, kind);

    console.log("출근 완료 팝업 닫힘");
  }

  const verifiedTime = await waitPunchResult(page, label, coTime);
  resultTime = verifiedTime;
  console.log(`${kind} punch confirmed time:`, verifiedTime);
  console.log("Punch result checked on the current dashboard without refresh.");
  await logDashboardPunchSummary(page);

  const ts = getTimestamp();
  await page.screenshot({ path: `punch-${kind}-${ts}.png` });
  return { kind, status: "clicked", time: resultTime };
}

function getTimestamp() {
  return timestampForFile();
}


/* ------------------- Launch --------------------- */
async function launch() {
  if (/^(1|true|yes|on)$/i.test(String(process.env.PERSISTENT_PROFILE || ""))) {
    const userDataDir = path.resolve(process.cwd(), ".user-data", "chrome-profile");
    ensureDir(userDataDir);
    log("persistent Chrome profile:", userDataDir);

    const launchOptions = {
      channel: process.env.PW_CHANNEL || "chrome",
      headless: (process.env.HEADLESS || "0") !== "0",
      args: [
        "--disable-ipv6",
        "--lang=en-US",
        "--disable-translate",
        "--disable-features=Translate,TranslateUI,AutofillServerCommunication,PasswordImport,PasswordManagerOnboarding,AutofillKeyboardAccessoryView",
        "--password-store=basic"
      ],
      ignoreHTTPSErrors: true,
      locale: "en-US",
      viewport: { width: 1600, height: 900 }
    };

    try {
      const context = await chromium.launchPersistentContext(userDataDir, launchOptions);
      return { browser: context.browser(), context };
    } catch (e) {
      log("persistent chrome channel failed, fallback:", e?.message || e);
      const { channel, ...fallbackOptions } = launchOptions;
      const context = await chromium.launchPersistentContext(userDataDir, fallbackOptions);
      return { browser: context.browser(), context };
    }
  }

  try {
    const browser = await chromium.launch({
      channel: process.env.PW_CHANNEL || "chrome",
      headless: (process.env.HEADLESS || "0") !== "0",
      args: [
        "--disable-ipv6",
        "--lang=en-US",
        "--disable-translate",
        "--disable-features=Translate,TranslateUI,AutofillServerCommunication,PasswordImport,PasswordManagerOnboarding,AutofillKeyboardAccessoryView",
        "--password-store=basic"
      ]
    });
    // ✅ 기본 창 크기 확대 (예: 1600×900)
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      locale: "en-US",
      viewport: { width: 1600, height: 900 }
    });
    return { browser, context };
  } catch (e) {
    log("chrome channel failed, fallback:", e?.message || e);
    const browser = await chromium.launch({
      headless: (process.env.HEADLESS || "0") !== "0",
      args: [
        "--disable-ipv6",
        "--lang=en-US",
        "--disable-translate",
        "--disable-features=Translate,TranslateUI"
      ]
    });
    // ✅ fallback 시에도 동일하게
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      locale: "en-US",
      viewport: { width: 1600, height: 900 }
    });
    return { browser, context };
  }
}


/* -------------------- Main ---------------------- */
async function main() {
  const runtimeConfig = getRuntimeConfig(CFG);
  const BASE = getRuntimeBaseUrl(runtimeConfig.baseUrl);
  RUNTIME_BASE_URL = BASE;
  const START_URL = `${BASE}/login`;
  const EMAIL = runtimeConfig.email;
  const PASSWORD = runtimeConfig.password;

  const { browser, context } = await launch();
  const page = await context.newPage();
  let punchResult = null;

  try {
    const deadline = Date.now() + 180000;

    await robustGoto(page, START_URL, left(deadline));
    const startDialog = await readAndCloseSwalIfAny(page, 2000);
    if (startDialog) log("closed startup dialog:", normalizePunchText(startDialog));

    let authComplete = false;

    for (let authAttempt = 1; authAttempt <= 2 && !authComplete; authAttempt++) {
      if (await isLoggedIn(page)) {
        if (await isExpectedDashboardAccount(page, EMAIL)) {
          log("existing site session detected; Google login and OTP skipped");
          authComplete = true;
          break;
        }

        log(`site session account mismatch on auth attempt #${authAttempt}; logout and retry Google login`);
        if (!(await logoutSite(page, EMAIL))) {
          const shot = await saveDiagnosticScreenshot(page, "logout-failed");
          throw codedError("ERR_SITE_LOGOUT_FAILED", `Could not logout mismatched site session. screenshot=${shot}`);
        }
        await sleep(1200);
        await robustGoto(page, START_URL, left(deadline));
        continue;
      }

      const loginState = await performGoogleLogin(context, page, { email: EMAIL, password: PASSWORD, timeoutMs: left(deadline) });
      if (loginState === "dashboard") {
        if (await isExpectedDashboardAccount(page, EMAIL)) {
          log("site dashboard reached during Google login; OTP skipped");
          authComplete = true;
          break;
        }

        log(`site dashboard account mismatch after Google login #${authAttempt}; logout and retry`);
        if (!(await logoutSite(page, EMAIL))) {
          const shot = await saveDiagnosticScreenshot(page, "logout-failed");
          throw codedError("ERR_SITE_LOGOUT_FAILED", `Could not logout mismatched site session. screenshot=${shot}`);
        }
        await sleep(1200);
        await robustGoto(page, START_URL, left(deadline));
        continue;
      }

      await handleSiteOtpUi(context, page, EMAIL, left(deadline));
      authComplete = true;
    }

    if (!authComplete) {
      throw codedError("ERR_SITE_AUTH_RETRY_EXHAUSTED", "Could not authenticate with the expected site account after retries");
    }

    // 대시보드 보일 때까지 대기 후, 모드에 따라 태깅
    await waitDashboard(page, 20000);
    if (!(await isExpectedDashboardAccount(page, EMAIL))) {
      const actualEmail = await readDashboardEmail(page);
      const shot = await saveDiagnosticScreenshot(page, "account-mismatch");
      throw codedError(
        "ERR_SITE_ACCOUNT_MISMATCH",
        `Dashboard account ${actualEmail || "(unknown)"} does not match config email ${EMAIL}. screenshot=${shot}`
      );
    }

    if (LOGIN_ONLY) {
      const ts = getTimestamp();
      const shot = path.resolve(process.cwd(), `login-only-${ts}.png`);
      await page.screenshot({ path: shot, fullPage: true }).catch(() => { });
      log("LOGIN_ONLY=1 -> login confirmed; punch buttons skipped");
      log("login-only screenshot:", shot);
      return;
    }

    if (MODE === "in" || MODE === "out") {
      punchResult = await clickPunch(page, MODE);
    }

    await closeGmailTabs(context).catch(() => { });
    log("✅ 전체 플로우 완료");
  } catch (e) {
    const ts = getTimestamp();
    ensureDir(path.resolve(process.cwd(), "errors"));
    const errorShot = path.resolve(process.cwd(), "errors", `error-${MODE || "manual"}-${ts}.png`);
    await page.screenshot({ path: errorShot, fullPage: true }).catch(() => { });
    if (e?.code) console.error("[src/punch.js] error code:", e.code);
    console.error("[src/punch.js] 실패:", e?.message || e);
    console.error("[src/punch.js] error screenshot:", errorShot);
    console.error("[src/punch.js] log file:", RUN_LOG_PATH);
    process.exitCode = 1;
  } finally {
    await context.close().catch(() => { });
    await browser.close().catch(() => { });
  }
}

if (require.main === module) main();


