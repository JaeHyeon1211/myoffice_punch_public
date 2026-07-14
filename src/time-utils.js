function normalizePunchText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

module.exports = {
  normalizePunchText
};
