const fs = require("fs");
const path = require("path");

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function timestampForFile(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  const hh = String(date.getHours()).padStart(2, "0");
  const min = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}_${hh}-${min}-${ss}`;
}

function initRunLog({ mode, cwd = process.cwd() }) {
  const logDir = path.resolve(cwd, "logs");
  ensureDir(logDir);
  const logPath = path.join(logDir, `${timestampForFile()}-${mode || "manual"}.log`);
  const stream = fs.createWriteStream(logPath, { flags: "a" });

  const write = (level, args) => {
    const line = `[${new Date().toISOString()}] [${level}] ${args.map(v => {
      if (v instanceof Error) return v.stack || v.message;
      if (typeof v === "string") return v;
      try { return JSON.stringify(v); } catch { return String(v); }
    }).join(" ")}`;
    stream.write(line + "\n");
  };

  const originalLog = console.log.bind(console);
  const originalError = console.error.bind(console);
  console.log = (...args) => { originalLog(...args); write("info", args); };
  console.error = (...args) => { originalError(...args); write("error", args); };
  process.on("exit", () => stream.end());

  return logPath;
}

module.exports = {
  ensureDir,
  initRunLog,
  timestampForFile
};
