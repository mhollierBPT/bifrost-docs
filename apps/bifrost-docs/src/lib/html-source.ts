/**
 * BPT: helpers for the editor's Code View (rendered ⇄ HTML source), modelled
 * on the HaloPSA knowledge-base editor: formatted source in a plain text area,
 * sanitized before it reaches the editor or the saved document.
 */
import { cleanInlineStyle } from "./html-fidelity";
import { splitDocumentContent } from "./document-content";

/** Same element and URI policy as the reader (components/RichContent.tsx), plus staged images. */
export const SOURCE_FORBID_TAGS = ["script", "style", "iframe", "object", "embed", "form", "link", "meta", "base"];
export const SOURCE_ALLOWED_URI = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|bifrost-attachment|bifrost-pending):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i;

export type HtmlPurifier = { sanitize: (html: string, config: Record<string, unknown>) => unknown };

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "caption", "col", "colgroup", "dd", "details", "div", "dl", "dt",
  "figcaption", "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol",
  "p", "pre", "section", "summary", "tbody", "td", "tfoot", "th", "thead", "tr", "ul", "table",
]);
const VOID_TAGS = new Set(["br", "col", "hr", "img", "wbr"]);

function isBlock(node: ChildNode): node is Element {
  return node.nodeType === 1 && BLOCK_TAGS.has((node as Element).tagName.toLowerCase());
}

function openTag(element: Element) {
  const shallow = element.cloneNode(false) as Element;
  const html = shallow.outerHTML;
  const close = html.lastIndexOf("</");
  return close > 0 ? html.slice(0, close) : html;
}

/**
 * Indent block elements, one per line; inline runs and `<pre>` stay exactly as
 * written. Only whitespace between block elements changes, which the editor
 * ignores when it reads the source back.
 */
export function formatHtmlSource(html: string, indentUnit = "  "): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  const lines: string[] = [];
  const walk = (parent: ParentNode, depth: number) => {
    const indent = indentUnit.repeat(depth);
    let inline = "";
    const flush = () => {
      const text = inline.trim();
      if (text) lines.push(indent + text);
      inline = "";
    };
    for (const child of Array.from(parent.childNodes)) {
      if (!isBlock(child)) {
        inline += child.nodeType === 1 ? (child as Element).outerHTML : child.nodeType === 3 ? escapeText(child.textContent ?? "") : "";
        continue;
      }
      flush();
      const tag = child.tagName.toLowerCase();
      if (VOID_TAGS.has(tag)) { lines.push(indent + openTag(child)); continue; }
      if (tag === "pre" || !Array.from(child.childNodes).some(isBlock)) { lines.push(indent + child.outerHTML); continue; }
      lines.push(indent + openTag(child));
      walk(child, depth + 1);
      lines.push(`${indent}</${tag}>`);
    }
    flush();
  };
  walk(template.content, 0);
  return lines.join("\n");
}

function escapeText(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");
}

/** Sanitize typed source with the reader's policy, then filter every inline style. */
export function sanitizeSourceHtml(purifier: HtmlPurifier, html: string): string {
  const clean = String(purifier.sanitize(html, {
    FORBID_TAGS: SOURCE_FORBID_TAGS,
    ALLOWED_URI_REGEXP: SOURCE_ALLOWED_URI,
    RETURN_TRUSTED_TYPE: false,
  }));
  const template = document.createElement("template");
  template.innerHTML = clean;
  template.content.querySelectorAll<HTMLElement>("[style]").forEach((element) => {
    const style = cleanInlineStyle(element.getAttribute("style"));
    if (style) element.setAttribute("style", style);
    else element.removeAttribute("style");
  });
  return template.innerHTML;
}

const TAG_ALIASES: Record<string, string> = { b: "strong", i: "em", strike: "s", del: "s" };
const IGNORED_ATTRIBUTES = new Set(["target", "rel", "data-text-color", "data-color"]);

function canonicalStyle(style: string) {
  const probe = document.createElement("span");
  probe.setAttribute("style", style);
  const text = probe.style.cssText || style;
  return text.split(";").map((part) => part.trim().replace(/\s*:\s*/, ": ")).filter(Boolean)
    .filter((part) => !/^min-width:/i.test(part)).sort().join("; ");
}

function canonical(html: string): string {
  const template = document.createElement("template");
  template.innerHTML = html;
  const root = template.content;
  // Additions the editor always makes and that carry no authored meaning.
  root.querySelectorAll("colgroup").forEach((element) => element.remove());
  root.querySelectorAll("td > p:only-child, th > p:only-child, li > p:only-child").forEach((paragraph) => {
    if (paragraph.attributes.length) return;
    paragraph.replaceWith(...Array.from(paragraph.childNodes));
  });
  for (let last = root.lastElementChild; last && last.tagName === "P" && !last.attributes.length && !last.textContent?.trim() && !last.querySelector("img"); last = root.lastElementChild) last.remove();
  const out: string[] = [];
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) { out.push(escapeText(child.textContent ?? "")); continue; }
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      const tag = TAG_ALIASES[element.tagName.toLowerCase()] ?? element.tagName.toLowerCase();
      const attributes = Array.from(element.attributes)
        .filter((attribute) => !IGNORED_ATTRIBUTES.has(attribute.name))
        .map((attribute) => [attribute.name, attribute.name === "style" ? canonicalStyle(attribute.value) : attribute.value] as const)
        .filter(([name, value]) => !(name === "style" && !value))
        .sort(([a], [b]) => a.localeCompare(b));
      out.push(`<${tag}${attributes.map(([name, value]) => ` ${name}="${value}"`).join("")}>`);
      walk(element);
      if (!VOID_TAGS.has(tag)) out.push(`</${tag}>`);
    }
  };
  walk(root);
  return out.join("").replace(/\s+/g, " ").replace(/>\s+</g, "><").replace(/>\s+/g, ">").replace(/\s+</g, "<").trim();
}

/**
 * True when two HTML strings differ only in whitespace, attribute order, style
 * formatting, or additions the editor always makes (column groups, paragraph
 * wrappers in cells and list items, a trailing empty paragraph, link targets).
 */
export function sameMarkup(a: string, b: string): boolean {
  return canonical(a) === canonical(b);
}

/**
 * Convert a legacy plain-text body to editor HTML: blank-line-separated
 * paragraphs, single newlines as line breaks, and complete ```mermaid fences as
 * Mermaid code blocks. Without this, the editor collapses the whole body into
 * one paragraph and a diagram's source is lost on the next save.
 */
export function plainTextToHtml(text: string): string {
  return splitDocumentContent(text).map((block) => {
    if (block.kind === "mermaid") return `<pre><code class="language-mermaid">${escapeText(block.value)}</code></pre>`;
    return block.value.split(/\r?\n[ \t]*\r?\n/).map((paragraph) => paragraph.replace(/^\r?\n+|\r?\n+$/g, ""))
      .filter((paragraph) => paragraph.trim())
      .map((paragraph) => `<p>${escapeText(paragraph).replace(/\r?\n/g, "<br>")}</p>`).join("");
  }).join("");
}
