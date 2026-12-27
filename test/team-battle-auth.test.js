const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { hashRoomMemberCredential, verifyRoomMemberCredential } = require("../lib/team-battle-auth");

test("shared room password creates a unique credential for each student", () => {
  const roomPasswordHash = crypto.createHash("sha256").update("classroom-secret").digest("hex");
  const ravi = hashRoomMemberCredential(roomPasswordHash, "Ravi Kumar");
  const priya = hashRoomMemberCredential(roomPasswordHash, "Priya Sharma");
  assert.notEqual(ravi, priya);
  assert.equal(hashRoomMemberCredential(roomPasswordHash, "  RAVI   KUMAR "), ravi);
  assert.equal(verifyRoomMemberCredential(ravi, roomPasswordHash, "Ravi Kumar"), true);
  assert.equal(verifyRoomMemberCredential(priya, roomPasswordHash, "Ravi Kumar"), false);
});

test("room membership accepts legacy shared hashes so existing rooms can rejoin", () => {
  const roomPasswordHash = crypto.createHash("sha256").update("old-room-password").digest("hex");
  assert.equal(verifyRoomMemberCredential(roomPasswordHash, roomPasswordHash, "Existing Student"), true);
});
