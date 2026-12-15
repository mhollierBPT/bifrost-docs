import { describe, expect, it } from "vitest";
import DOMPurify from "dompurify";
import { cleanInlineStyle } from "./html-fidelity";
import { formatHtmlSource, plainTextToHtml, sameMarkup, sanitizeSourceHtml } from "./html-source";

describe("cleanInlineStyle", () => {
  it("keeps ordinary declarations and normalizes their form", () => {
    expect(cleanInlineStyle("BACKGROUND:#1f3a5f;padding : 18px 24px;;color:#fff")).toBe("background: #1f3a5f; padding: 18px 24px; color: #fff");
  });

  it("drops declarations that fetch, script, or overlay the app", () => {
    const style = [
      "background-image:url(https://tracker.example/p.gif)", "width:expression(alert(1))", "color:red",
      "behavior:url(x.htc)", "-moz-binding:url(x.xml#x)", "position:fixed", "position: absolute !important",
      "position:sticky", "position:relative", "background:image-set('x.png' 1x)",
    ].join(";");
    expect(cleanInlineStyle(style)).toBe("color: red; position: relative");
  });

  it("drops declarations hidden with CSS escapes or comments, and other resource functions", () => {
    const style = [
      "position:\\66ixed", "background:\\75rl(https://t.example/x)", "background:u\\rl(x)", "position:/**/fixed",
      "background-image:src(https://t.example/x)", "background:-moz-element(#x)", "p\\osition:fixed", "padding:4px",
    ].join(";");
    expect(cleanInlineStyle(style)).toBe("padding: 4px");
  });

  it("can leave out properties another extension owns", () => {
    expect(cleanInlineStyle("color:#1e6b3c;background:#e3f4ea", ["color"])).toBe("background: #e3f4ea");
  });
});

describe("sanitizeSourceHtml", () => {
  const sanitize = (html: string) => sanitizeSourceHtml(DOMPurify, html);

  it("removes scripts, handlers, frames and unsafe links", () => {
    const clean = sanitize('<p>ok</p><script>alert(1)</script><img src="x.png" onerror="alert(1)"><a href="javascript:alert(1)">x</a><iframe src="https://evil.example"></iframe><style>p{}</style>');
    expect(clean).toContain("<p>ok</p>");
    expect(clean).not.toMatch(/script|onerror|javascript:|iframe|<style/i);
  });

  it("filters unsafe declarations inside style attributes", () => {
    const clean = sanitize('<div style="background:url(https://tracker.example/x.gif);position:fixed;top:0;padding:4px"><p>x</p></div>');
    expect(clean).toContain('style="top: 0; padding: 4px"');
  });

  it("keeps managed image references and staged images", () => {
    expect(sanitize('<img src="bifrost-attachment:att-1" alt="Step 1">')).toContain('src="bifrost-attachment:att-1"');
    expect(sanitize('<img src="bifrost-pending:abc" alt="Staged">')).toContain('src="bifrost-pending:abc"');
  });
});

describe("formatHtmlSource", () => {
  it("puts blocks on their own indented lines and leaves inline runs and pre untouched", () => {
    const html = '<div style="padding:4px"><h2>Title</h2><p>Text with <strong>bold</strong> and <a href="https://x.example">a link</a>.</p></div><pre><code>line 1\n  line 2</code></pre>';
    expect(formatHtmlSource(html)).toBe([
      '<div style="padding:4px">',
      "  <h2>Title</h2>",
      '  <p>Text with <strong>bold</strong> and <a href="https://x.example">a link</a>.</p>',
      "</div>",
      "<pre><code>line 1\n  line 2</code></pre>",
    ].join("\n"));
  });

  it("indents table structure", () => {
    const formatted = formatHtmlSource("<table><tbody><tr><td><p>A</p></td></tr></tbody></table>");
    expect(formatted.split("\n")).toEqual(["<table>", "  <tbody>", "    <tr>", "      <td>", "        <p>A</p>", "      </td>", "    </tr>", "  </tbody>", "</table>"]);
  });

  it("reads back as the same markup", () => {
    const html = '<div style="background:#1f3a5f"><p>x&nbsp;y</p></div><ul><li><p>one</p></li></ul><hr><p>a &lt;tag&gt;</p>';
    expect(sameMarkup(formatHtmlSource(html), html)).toBe(true);
  });
});

describe("sameMarkup", () => {
  it("ignores what the editor always adds", () => {
    const typed = '<table style="width:100%"><tbody><tr><td style="color:#1e6b3c">A</td></tr></tbody></table><p><a href="https://x.example">x</a></p>';
    const editor = '<table style="width: 100%; min-width: 25px"><colgroup><col style="min-width: 25px"></colgroup><tbody><tr><td style="color: rgb(30, 107, 60)"><p>A</p></td></tr></tbody></table><p><a target="_blank" rel="noopener" href="https://x.example">x</a></p><p></p>';
    expect(sameMarkup(typed, editor)).toBe(true);
  });

  it("notices dropped attributes and elements", () => {
    expect(sameMarkup('<p class="lead">x</p>', "<p>x</p>")).toBe(false);
    expect(sameMarkup("<p>x</p><p>y</p>", "<p>x</p>")).toBe(false);
  });
});

describe("plainTextToHtml", () => {
  it("keeps paragraphs, line breaks and Mermaid fences", () => {
    const text = "Intro line\nsecond line\n\n```mermaid\ngraph TD;\n  A-->B\n```\nAfter <b>";
    expect(plainTextToHtml(text)).toBe('<p>Intro line<br>second line</p><pre><code class="language-mermaid">graph TD;\n  A--&gt;B</code></pre><p>After &lt;b&gt;</p>');
  });
});
