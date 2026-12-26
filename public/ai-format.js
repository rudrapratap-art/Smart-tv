(function (root) {
  "use strict";
  var tick = String.fromCharCode(96);
  var fence = tick.repeat(3);

  function decodeEntities(value) {
    return String(value == null ? "" : value).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, function (match, entity) {
      var key = entity.toLowerCase();
      if (key === "amp") return "&";
      if (key === "lt") return "<";
      if (key === "gt") return ">";
      if (key === "quot") return '"';
      if (key === "apos") return "'";
      if (key === "nbsp") return " ";
      if (key.charAt(0) === "#") {
        var code = key.charAt(1) === "x" ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
        if (Number.isFinite(code) && code >= 0 && code <= 0x10ffff) {
          try { return String.fromCodePoint(code); } catch (_) {}
        }
      }
      return match;
    });
  }
  function unescapeMarkdown(value) {
    return decodeEntities(value).replace(/\\([\\*_{}\[\]()#+.!|>~-])/g, "$1").replace(/\r\n?/g, "\n");
  }
  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }
  function safeHref(value) {
    var href = String(value || "").trim();
    return /^(https?:\/\/|mailto:)/i.test(href) ? href : "";
  }
  function inline(value) {
    var text = unescapeMarkdown(value);
    var tokens = [];
    function hold(html) {
      var marker = "\u0000" + tokens.length + "\u0000";
      tokens.push(html);
      return marker;
    }
    var codePattern = new RegExp(tick + "([^" + tick + "\n]+)" + tick, "g");
    text = text.replace(codePattern, function (_, code) {
      return hold("<code>" + escapeHtml(code) + "</code>");
    });
    text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, function (_, label, url) {
      var href = safeHref(url);
      return hold(href ? '<a href="' + escapeHtml(href) + '">' + escapeHtml(label) + "</a>" : escapeHtml(label));
    });
    text = escapeHtml(text);
    text = text.replace(/\*\*(.+?)\*\*|__(.+?)__/g, "<b>$1$2</b>");
    text = text.replace(/~~(.+?)~~/g, "<s>$1</s>");
    text = text.replace(/\*(?!\s)(.+?)(?<!\s)\*|_(?!\s)(.+?)(?<!\s)_/g, "<i>$1$2</i>");
    return text.replace(/\u0000(\d+)\u0000/g, function (_, index) { return tokens[Number(index)] || ""; });
  }
  function splitTableRow(line) {
    return String(line || "").trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map(function (cell) { return cell.trim(); });
  }
  function isTableSeparator(line) {
    var cells = splitTableRow(line);
    return cells.length > 1 && cells.every(function (cell) { return /^:?-{3,}:?$/.test(cell.replace(/\s/g, "")); });
  }
  function renderMarkdown(source, telegramMode) {
    var lines = unescapeMarkdown(source).split("\n");
    var output = [];
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      var trimmed = line.trim();
      if (!trimmed) { i++; continue; }
      if (trimmed.indexOf(fence) === 0) {
        var codeLines = [];
        i++;
        while (i < lines.length && lines[i].trim().indexOf(fence) !== 0) codeLines.push(lines[i++]);
        if (i < lines.length) i++;
        output.push("<pre><code>" + escapeHtml(codeLines.join("\n")) + "</code></pre>");
        continue;
      }
      if (/^([-*_])\1\1+\s*$/.test(trimmed)) {
        output.push(telegramMode ? "──────────" : "<hr>");
        i++;
        continue;
      }
      var heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
      if (heading) {
        var h = inline(heading[2]);
        var level = Math.min(heading[1].length + 1, 6);
        output.push(telegramMode ? "<b>" + h + "</b>" : "<h" + level + ">" + h + "</h" + level + ">");
        i++;
        continue;
      }
      if (trimmed.charAt(0) === "|" && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        var headers = splitTableRow(line);
        i += 2;
        var rows = [];
        while (i < lines.length && lines[i].trim().charAt(0) === "|") rows.push(splitTableRow(lines[i++]));
        if (telegramMode) {
          output.push("<b>" + headers.map(inline).join(" | ") + "</b>");
          rows.forEach(function (row) { output.push(row.map(inline).join(" | ")); });
        } else {
          var table = "<table><thead><tr>" + headers.map(function (cell) { return "<th>" + inline(cell) + "</th>"; }).join("") + "</tr></thead><tbody>";
          rows.forEach(function (row) {
            table += "<tr>" + headers.map(function (_, index) { return "<td>" + inline(row[index] || "") + "</td>"; }).join("") + "</tr>";
          });
          output.push(table + "</tbody></table>");
        }
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        var quote = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ""));
        output.push("<blockquote>" + quote.map(inline).join("\n") + "</blockquote>");
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        var items = [];
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*+]\s+/, ""));
        output.push(telegramMode ? items.map(function (item) { return "• " + inline(item); }).join("\n")
          : "<ul>" + items.map(function (item) { return "<li>" + inline(item) + "</li>"; }).join("") + "</ul>");
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        var ordered = [];
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          var match = lines[i++].match(/^\s*(\d+)[.)]\s+(.+)$/);
          ordered.push({ number: match[1], text: match[2] });
        }
        output.push(telegramMode ? ordered.map(function (item) { return item.number + ". " + inline(item.text); }).join("\n")
          : "<ol>" + ordered.map(function (item) { return "<li>" + inline(item.text) + "</li>"; }).join("") + "</ol>");
        continue;
      }
      var para = [trimmed];
      i++;
      while (i < lines.length && lines[i].trim() &&
        !/^(#{1,6}\s|[-*+]\s+|\d+[.)]\s+|>\s?)/.test(lines[i].trim()) &&
        lines[i].trim().indexOf(fence) !== 0 &&
        !(lines[i].trim().charAt(0) === "|" && i + 1 < lines.length && isTableSeparator(lines[i + 1]))) {
        para.push(lines[i++].trim());
      }
      output.push(telegramMode ? para.map(inline).join(" ") : "<p>" + para.map(inline).join(" ") + "</p>");
    }
    return output.join(telegramMode ? "\n\n" : "\n");
  }
  function toPlainText(source) {
    var text = unescapeMarkdown(source);
    var codePattern = new RegExp(tick + "([^" + tick + "]+)" + tick, "g");
    return text.replace(new RegExp(fence + "[^\\n]*\\n?([\\s\\S]*?)" + fence, "g"), "$1")
      .replace(codePattern, "$1")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
      .replace(/^#{1,6}\s+/gm, "")
      .replace(/\*\*(.+?)\*\*|__(.+?)__/g, "$1$2")
      .replace(/~~(.+?)~~/g, "$1")
      .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|$)/g, "$1$2")
      .replace(/^\s*[-*+]\s+/gm, "• ")
      .replace(/^\s*\d+[.)]\s+/gm, "")
      .replace(/^\s*>\s?/gm, "")
      .replace(/^\s*\|.*\|\s*$/gm, "")
      .trim();
  }
  var api = {
    renderMarkdown: function (source) { return renderMarkdown(source, false); },
    toTelegramHtml: function (source) { return renderMarkdown(source, true); },
    toPlainText: toPlainText
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.SmartClassroomAIFormat = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
