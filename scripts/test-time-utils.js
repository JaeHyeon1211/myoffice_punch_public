const assert = require("assert");
const { normalizePunchText } = require("../src/time-utils");

assert.strictEqual(normalizePunchText("  출근   09:05  "), "출근 09:05");
assert.strictEqual(normalizePunchText(null), "");

console.log("time-utils tests passed");
