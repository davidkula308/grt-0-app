const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { extractManifest, readManifestLabel, sanitizeLabel, setManifestLabel } = require("./android-apk");

const templateApk = fs.readFileSync(path.join(__dirname, "..", "public", "downloads", "grt0-android.apk"));

test("patches the launcher label in the binary Android manifest", () => {
  const manifest = extractManifest(templateApk);
  assert.equal(readManifestLabel(manifest), "GRT. 0");

  const patched = setManifestLabel(manifest, "LUX bottt");
  assert.equal(readManifestLabel(patched), "LUX bottt");
  assert.equal(readManifestLabel(manifest), "GRT. 0", "the original manifest is left untouched");
});

test("patches non-ASCII launcher labels", () => {
  const patched = setManifestLabel(extractManifest(templateApk), "मेरा ट्रेडिंग बॉट 🚀");
  assert.equal(readManifestLabel(patched), "मेरा ट्रेडिंग बॉट 🚀");
});

test("sanitizeLabel trims, caps length and falls back to Bot", () => {
  assert.equal(sanitizeLabel("  LUX bottt  "), "LUX bottt");
  assert.equal(sanitizeLabel(""), "Bot");
  assert.equal(sanitizeLabel("a\u0000b\u001fc"), "a b c");
  assert.equal(sanitizeLabel("x".repeat(60)).length, 40);
});
