const fs = require("fs");
const path = require("path");

function loadConfig(cwd = process.cwd()) {
  try {
    const configPath = path.resolve(cwd, "config.json");
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, "utf-8").replace(/^\uFEFF/, "");
      return JSON.parse(raw);
    }
  } catch { }
  return {};
}

function getRuntimeConfig(cfg, env = process.env) {
  const site = cfg.site || {};
  return {
    baseUrl: env.BASE_URL || site.base_url || "",
    loginButtonText: env.LOGIN_BUTTON_TEXT || site.login_button_text || "",
    dashboardTitle: env.DASHBOARD_TITLE || site.dashboard_title || "",
    email: env.EMAIL || (cfg.account && cfg.account.google_email) || "",
    password: env.GOOGLE_PASSWORD || (cfg.account && cfg.account.google_password) || ""
  };
}

module.exports = {
  getRuntimeConfig,
  loadConfig
};
