const test = require("node:test");
const assert = require("node:assert/strict");
const { imageQuestionResponseFormat } = require("../lib/gemini");

test("image question generation uses JSON mode supported by each provider", () => {
  const schema = { type: "object", properties: { questions: { type: "array" } } };
  assert.deepEqual(imageQuestionResponseFormat("FreeModel", schema), { type: "json_object" });
  assert.deepEqual(imageQuestionResponseFormat("OpenRouter", schema), {
    type: "json_schema",
    json_schema: { name: "image_questions", strict: true, schema }
  });
});
