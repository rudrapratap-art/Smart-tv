const crypto = require("crypto");

function hashRoomMemberCredential(roomPasswordHash, studentName) {
  const passwordHash = String(roomPasswordHash || "");
  const name = String(studentName || "").trim().normalize("NFKC").replace(/\s+/g, " ").toLocaleLowerCase();
  if (!/^[a-f0-9]{64}$/i.test(passwordHash) || !name) {
    throw new Error("Valid room password hash and student name are required.");
  }
  return crypto.createHash("sha256").update(passwordHash + ":" + name).digest("hex");
}

function verifyRoomMemberCredential(storedHash, roomPasswordHash, studentName) {
  const stored = Buffer.from(String(storedHash || ""));
  const candidates = [
    hashRoomMemberCredential(roomPasswordHash, studentName),
    String(roomPasswordHash || "") // Legacy room records stored the shared password hash directly.
  ];
  return candidates.some(candidate => {
    const expected = Buffer.from(candidate);
    return stored.length === expected.length && stored.length > 0 && crypto.timingSafeEqual(stored, expected);
  });
}

module.exports = { hashRoomMemberCredential, verifyRoomMemberCredential };
