const test = require("node:test");
const assert = require("node:assert/strict");

const app = require("./server");

test("app module loads", () => {
  assert.equal(typeof app, "function");
});
