const test = require("node:test");
const assert = require("node:assert/strict");
const { createActionEngine } = require("../lib/action-engine");

test("executes an action and verifies its result", async () => {
  const engine = createActionEngine();
  engine.register("practice.next", {
    handler: async ({ questionId }) => ({ questionId, delivered: true }),
    verify: result => result.delivered === true && Boolean(result.questionId)
  });
  const result = await engine.execute("practice.next", { questionId: "q-1" });
  assert.equal(result.ok, true);
  assert.equal(result.verified, true);
  assert.equal(result.data.questionId, "q-1");
});

test("blocks admin-only actions for unauthorized users", async () => {
  const engine = createActionEngine({ authorize: id => id === "admin-1" });
  let called = false;
  engine.register("question_bank.delete", {
    requiresAdmin: true,
    handler: async () => { called = true; return { deleted: true }; },
    verify: result => result.deleted
  });
  const result = await engine.execute("question_bank.delete", { senderId: "student-1" });
  assert.equal(result.ok, false);
  assert.equal(result.code, "FORBIDDEN");
  assert.equal(called, false);
});

test("does not report success when verification fails", async () => {
  const engine = createActionEngine();
  engine.register("quiz.stop", {
    handler: async () => ({ stopped: false }),
    verify: result => result.stopped === true
  });
  const result = await engine.execute("quiz.stop");
  assert.equal(result.ok, false);
  assert.equal(result.code, "VERIFICATION_FAILED");
});

test("returns a structured failure when a handler throws", async () => {
  const engine = createActionEngine();
  engine.register("db.read", { handler: async () => { throw new Error("database unavailable"); } });
  const result = await engine.execute("db.read");
  assert.equal(result.ok, false);
  assert.equal(result.code, "EXECUTION_FAILED");
  assert.equal(result.message, "database unavailable");
});

test("rejects duplicate and unknown actions", async () => {
  const engine = createActionEngine();
  engine.register("one", { handler: async () => true });
  assert.throws(() => engine.register("one", { handler: async () => true }), /already registered/);
  const result = await engine.execute("missing");
  assert.equal(result.ok, false);
  assert.equal(result.code, "UNKNOWN_ACTION");
});
