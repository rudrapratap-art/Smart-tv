const test = require('node:test');
const assert = require('node:assert/strict');
const { isQuizCreationRequest } = require('../lib/ai-assistant');
for (const input of ['Quiz bana do', 'Quiz bna do', 'Quiz bnad kr do', 'क्विज़ बना दो', 'क्विज बनाइए']) {
  test('recognizes quiz creation: ' + input, () => assert.equal(isQuizCreationRequest(input), true));
}
for (const input of ['Quiz band kr do', 'क्विज़ बंद करो', 'Quiz start kr do']) {
  test('does not misclassify command as creation: ' + input, () => assert.equal(isQuizCreationRequest(input), false));
}
