/**
 * BPT: keep authored inline styles through the TipTap schema.
 *
 * TipTap keeps only the attributes each node or mark declares, so `style` on
 * paragraphs, headings, tables, cells and code blocks, and every `<div>`, is
 * dropped when HTML is loaded. Halo-style knowledge articles depend on those
 * styles (banner blocks, styled metadata tables, status pills, dark code
 * blocks). These extensions declare `style` where articles use it, add a
 * styled `<div>` container, and stop block backgrounds from being re-read as
 * text highlights. Every kept style passes `cleanInlineStyle` first.
 */
import { Extension, Mark, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

/**
 * Paste keeps upstream's behaviour: Word and web typography is not stored, and
 * Word highlights still become highlight marks. Authored styles enter through
 * Code View or stored content only. ProseMirror parses clipboard HTML
 * synchronously right after `transformPastedHTML` (including upstream's mixed
 * image paste, which inserts within the same paste event), so a flag cleared on
 * the next microtask scopes exactly that parse.
 */
let parsingPaste = false;
function beginPasteParse() {
  parsingPaste = true;
  queueMicrotask(() => { parsingPaste = false; });
}

const PasteKeepsUpstreamBehaviour = Extension.create({
  name: "bptPasteKeepsUpstreamBehaviour",
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey("bptPasteKeepsUpstreamBehaviour"), props: { transformPastedHTML: (html) => { beginPasteParse(); return html; } } })];
  },
});

/** Declarations removed from authored styles: network fetches, script-like CSS, and content escaping its column. */
const UNSAFE_DECLARATION = /url\s*\(|src\s*\(|element\s*\(|expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:|@import|image-set\s*\(/i;
/** CSS resolves escapes (`\66ixed`, `\75rl(`) and comments (`/**\/fixed`) before applying a value, so text checks cannot see through them. */
const OBFUSCATION = /\\|\/\*|\*\//;
const UNSAFE_POSITION = /^(fixed|absolute|sticky)$/i;

/**
 * Return `style` with unsafe declarations removed, normalized to `prop: value; …`.
 * Drops `url(...)` and other resource functions (tracking or exfiltration
 * requests), legacy script hooks, `position: fixed|absolute|sticky` (content
 * overlaying the app), and any declaration using CSS escapes or comments, which
 * could hide those. Values that contain `;` inside quotes are rare in articles
 * and are treated as separators.
 */
export function cleanInlineStyle(style: string | null | undefined, dropProperties: readonly string[] = []): string {
  if (!style) return "";
  const drop = new Set(dropProperties.map((property) => property.toLowerCase()));
  const kept: string[] = [];
  for (const part of style.split(";")) {
    const colon = part.indexOf(":");
    if (colon < 1) continue;
    const property = part.slice(0, colon).trim().toLowerCase();
    const value = part.slice(colon + 1).trim();
    if (!/^-?[a-z][a-z0-9-]*$/.test(property) || !value) continue;
    if (drop.has(property)) continue;
    if (OBFUSCATION.test(value) || UNSAFE_DECLARATION.test(value) || UNSAFE_DECLARATION.test(property)) continue;
    if (property === "position" && UNSAFE_POSITION.test(value.replace(/\s*!important\s*$/i, ""))) continue;
    kept.push(`${property}: ${value}`);
  }
  return kept.join("; ");
}

/** Node types whose `style` attribute is kept. Unknown names are ignored by TipTap. */
export const STYLED_NODE_TYPES = [
  "paragraph", "heading", "blockquote", "bulletList", "orderedList", "listItem", "taskList", "taskItem",
  "codeBlock", "horizontalRule", "table", "tableRow", "tableCell", "tableHeader", "image", "callout",
] as const;

const styleAttribute = (dropProperties: readonly string[] = []) => ({
  default: null as string | null,
  parseHTML: (element: HTMLElement) => (parsingPaste ? null : cleanInlineStyle(element.getAttribute("style"), dropProperties) || null),
  renderHTML: (attributes: Record<string, unknown>) =>
    typeof attributes.style === "string" && attributes.style ? { style: attributes.style } : {},
});

const StyleAttributes = Extension.create({
  name: "bptStyleAttributes",
  addGlobalAttributes() {
    return [
      { types: [...STYLED_NODE_TYPES], attributes: { style: styleAttribute() } },
      // Inline spans: the Color extension already owns `color` on textStyle, so it
      // is left out here to keep one source of truth and a stable round trip.
      { types: ["textStyle"], attributes: { style: styleAttribute(["color"]) } },
    ];
  },
});

/** A `<div style>` container, e.g. a banner or footer block. Plain divs still unwrap as before. */
export const StyledBlock = Node.create({
  name: "styledBlock",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return { style: styleAttribute() };
  },
  parseHTML() {
    return [{ tag: "div[style]", getAttrs: (element) => (!parsingPaste && cleanInlineStyle((element as HTMLElement).getAttribute("style")) ? {} : false) }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", HTMLAttributes, 0];
  },
});

/**
 * Upstream's Word paste support turns any `background-color` into a highlight
 * mark. With block styles kept, a banner or cell background would then also
 * paint every text run. This rule claims the style first and adds nothing, so
 * the background stays on the element that declared it. `<mark>` highlights
 * made in the editor are unaffected (they parse by tag).
 */
const BackgroundStaysOnElement = Mark.create({
  name: "bptBackgroundStaysOnElement",
  parseHTML() {
    // While pasting, step aside so upstream's Word highlight rule applies as before.
    return [{ style: "background-color", priority: 100, clearMark: () => false, getAttrs: () => (parsingPaste ? false : null) }];
  },
  renderHTML() {
    return ["span", 0];
  },
});

export const htmlFidelityExtensions = [StyleAttributes, StyledBlock, BackgroundStaysOnElement, PasteKeepsUpstreamBehaviour];
