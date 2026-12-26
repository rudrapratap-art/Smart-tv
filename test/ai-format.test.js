const test = require("node:test");
const assert = require("node:assert/strict");
const format = require("../public/ai-format");

test("renders headings, bold text, paragraphs and lists for the website", () => {
  const html = format.renderMarkdown("## Heading\n\nThis is **bold**.\n- First\n- Second");
  assert.match(html, /<h2>Heading<\/h2>/);
  assert.match(html, /<b>bold<\/b>/);
  assert.match(html, /<ul><li>First<\/li><li>Second<\/li><\/ul>/);
});

test("normalizes escaped Markdown and encoded HTML entities", () => {
  const html = format.renderMarkdown("\\*\\*Pradhan Mantri\\*\\* &amp; Rashtrapati");
  assert.match(html, /<b>Pradhan Mantri<\/b> &amp; Rashtrapati/);
  assert.doesNotMatch(html, /\\\*\\\*/);
});

test("renders Markdown tables as semantic HTML on the website", () => {
  const html = format.renderMarkdown("| Name | Year |\n|---|---|\n| Nehru | 1947–1964 |");
  assert.match(html, /<table>/);
  assert.match(html, /<th>Name<\/th>/);
  assert.match(html, /<td>Nehru<\/td>/);
});

test("converts Markdown to Telegram-supported HTML only", () => {
  const html = format.toTelegramHtml("## Title\n\n- **One**\n- Two\n\n| A | B |\n|---|---|\n| x | y |");
  assert.match(html, /<b>Title<\/b>/);
  assert.match(html, /• <b>One<\/b>/);
  assert.match(html, /x \| y/);
  assert.doesNotMatch(html, /<(?:h[1-6]|p|ul|ol|li|table|thead|tbody|tr|th|td)\b/i);
});

test("escapes raw HTML and unsafe links", () => {
  const html = format.renderMarkdown("<script>alert(1)</script> [bad](javascript:alert(1))");
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/i);
  assert.doesNotMatch(html, /href="javascript:/i);
});

test("creates readable speech text without Markdown syntax", () => {
  assert.equal(format.toPlainText("## Hello\n**World**\n- One"), "Hello\nWorld\n• One");
});
