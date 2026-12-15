import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RichEditor } from "./RichEditor";
import { RichContent } from "./RichContent";
import { sameMarkup } from "@/lib/html-source";

const mocks = vi.hoisted(() => ({ get: vi.fn(), download: vi.fn(), render: vi.fn() }));
vi.mock("bifrost", () => ({ tables: { get: mocks.get }, files: { download: mocks.download } }));
vi.mock("mermaid", () => ({ default: { initialize: vi.fn(), render: mocks.render } }));

if (!Range.prototype.getClientRects) {
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
}

/** A synthetic article in the Bastionpoint KB house style (banner, metadata table, pill, styled heading, dark code). */
const HOUSE_STYLE = [
  '<div style="background:#1f3a5f;color:#ffffff;padding:18px 24px;border-radius:6px">',
  '<p style="margin:0;font-size:12px;color:#bcd0e8">BASTIONPOINT TECHNOLOGY · SAMPLE KB</p>',
  '<h2 style="margin:6px 0 4px;color:#ffffff">Sample article</h2></div>',
  '<table style="border-collapse:collapse;width:100%"><tbody><tr>',
  '<td style="border:1px solid #d9e2ec;padding:7px 12px;background:#f5f7fa">Status</td>',
  '<td style="border:1px solid #d9e2ec;padding:7px 12px"><span style="background:#e3f4ea;border:1px solid #b5dfc4;border-radius:3px;padding:1px 6px">Validated</span> In production.</td>',
  "</tr></tbody></table>",
  '<h2 style="color:#1f3a5f;border-bottom:2px solid #2b6cb0">1. Prerequisites</h2>',
  '<pre style="background:#1e293b;color:#e2e8f0;padding:12px"><code>Get-Service -Name IAS</code></pre>',
].join("");

type EditorElement = HTMLElement & { editor: { getHTML(): string; commands: { setContent(html: string): boolean } } };
const editorOf = () => document.querySelector(".ProseMirror") as EditorElement;

function Harness({ initial, onChange }: { initial: string; onChange?: (html: string) => void }) {
  const [value, setValue] = useState(initial);
  return <RichEditor label="Content" value={value} onChange={(html) => { setValue(html); onChange?.(html); }} />;
}

async function openCodeView() {
  fireEvent.click(await screen.findByRole("button", { name: "Code view" }));
  return await screen.findByRole("textbox", { name: "HTML source" }) as HTMLTextAreaElement;
}

describe("RichEditor Code View (BPT)", () => {
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
  beforeEach(() => { mocks.get.mockReset(); mocks.download.mockReset(); mocks.render.mockReset(); });

  it("shows formatted source and disables formatting until it is closed, as in the Halo editor", async () => {
    render(<Harness initial='<p>Hello <strong>world</strong></p><table><tbody><tr><td><p>A</p></td></tr></tbody></table>' />);
    const source = await openCodeView();
    expect(source.value).toContain("<p>Hello <strong>world</strong></p>");
    expect(source.value).toMatch(/\n {6}<td>\n {8}<p>A<\/p>/);
    expect(screen.getByRole("button", { name: "Code view" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Bold" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Insert table" })).toBeDisabled();
    expect(editorOf().closest("[hidden]")).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Code view" }));
    expect(screen.queryByRole("textbox", { name: "HTML source" })).toBeNull();
    expect(screen.getByRole("button", { name: "Bold" })).toBeEnabled();
    expect(editorOf().closest("[hidden]")).toBeNull();
  });

  it("keeps house-style inline styles through the editor schema", async () => {
    render(<Harness initial={HOUSE_STYLE} />);
    await screen.findByRole("toolbar", { name: "Formatting" });
    const html = editorOf().editor.getHTML();
    expect(html).toMatch(/<div style="background: rgb\(31, 58, 95\); color: rgb\(255, 255, 255\); padding: 18px 24px; border-radius: 6px;?">/);
    expect(html).toMatch(/<td style="[^"]*background: rgb\(245, 247, 250\)/);
    // Upstream's ColoredText adds data-text-color to every styled span (empty when no color is set).
    expect(html).toMatch(/<span style="[^"]*border-radius: 3px[^"]*"[^>]*>Validated<\/span>/);
    expect(html).toMatch(/<pre style="[^"]*background: rgb\(30, 41, 59\)/);
    expect(html).not.toContain("<mark"); // backgrounds stay on their element, not repainted as text highlights
    expect(sameMarkup(HOUSE_STYLE, html)).toBe(true);
  });

  it("is stable when the editor reads its own output again", async () => {
    render(<Harness initial={HOUSE_STYLE} />);
    await screen.findByRole("toolbar", { name: "Formatting" });
    const first = editorOf().editor.getHTML();
    editorOf().editor.commands.setContent(first);
    expect(editorOf().editor.getHTML()).toBe(first);
  });

  it("applies edited source when Code View closes and keeps the form value current while it is open", async () => {
    const onChange = vi.fn();
    render(<Harness initial="<p>Before</p>" onChange={onChange} />);
    const source = await openCodeView();
    fireEvent.change(source, { target: { value: '<div style="padding:8px;background:#f5f7fa">\n  <p>After</p>\n</div>' } });
    // Saving now would store the sanitized source.
    expect(onChange.mock.lastCall?.[0]).toContain('<div style="padding: 8px; background: #f5f7fa">');
    fireEvent.click(screen.getByRole("button", { name: "Code view" }));
    await waitFor(() => expect(editorOf().editor.getHTML()).toMatch(/<div style="padding: 8px; background: rgb\(245, 247, 250\);?"><p>After<\/p><\/div>/));
    expect(onChange.mock.lastCall?.[0]).toBe(editorOf().editor.getHTML());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not mark the document changed when Code View is opened and closed without edits", async () => {
    const onChange = vi.fn();
    render(<Harness initial={HOUSE_STYLE} onChange={onChange} />);
    await openCodeView();
    fireEvent.click(screen.getByRole("button", { name: "Code view" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("removes unsafe markup typed in Code View and says so", async () => {
    const onChange = vi.fn();
    render(<Harness initial="<p>x</p>" onChange={onChange} />);
    const source = await openCodeView();
    fireEvent.change(source, { target: { value: [
      "<p>Safe</p>", "<script>alert(1)</script>", '<p><img src="x.png" onerror="alert(1)"></p>',
      '<p><a href="javascript:alert(1)">link</a></p>', '<p style="position:fixed;background:url(https://t.example/x)">overlay</p>',
    ].join("\n") } });
    fireEvent.click(screen.getByRole("button", { name: "Code view" }));
    const saved = onChange.mock.lastCall?.[0] as string;
    expect(saved).toContain("Safe");
    expect(saved).not.toMatch(/<script|onerror|javascript:|position|url\(/i);
    expect(await screen.findByRole("status")).toHaveTextContent("Unsafe markup was removed");
  });

  it("warns when the visual editor cannot keep typed markup", async () => {
    render(<Harness initial="<p>x</p>" />);
    const source = await openCodeView();
    fireEvent.change(source, { target: { value: '<p class="lead">Lead paragraph</p>' } });
    fireEvent.click(screen.getByRole("button", { name: "Code view" }));
    expect(await screen.findByRole("status")).toHaveTextContent("isn't supported by the visual editor");
    expect(editorOf().editor.getHTML()).toContain("Lead paragraph");
  });

  it("keeps upstream SOP formatting through an edited Code View round trip", async () => {
    const sop = [
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>Done step</p></li></ul>',
      '<aside data-callout="note"><p>Callout text</p></aside>',
      '<p><mark data-color="#ffeb80" style="background-color: #ffeb80">Highlighted</mark> and <span style="color: #dc4646" data-text-color="#dc4646">red</span></p>',
      '<p><a data-video-embed="" href="https://youtu.be/dQw4w9WgXcQ">Training video</a></p>',
    ].join("");
    render(<Harness initial={sop} />);
    await screen.findByRole("toolbar", { name: "Formatting" });
    const before = editorOf().editor.getHTML();
    const source = await openCodeView();
    fireEvent.change(source, { target: { value: `${source.value}\n<p>Added in Code View</p>` } });
    fireEvent.click(screen.getByRole("button", { name: "Code view" }));
    const after = editorOf().editor.getHTML();
    // Upstream's Color extension reads the colour through CSSOM, so it is stored as rgb().
    for (const marker of ['data-type="taskList"', 'data-checked="true"', "<aside data-callout", "<mark", 'data-text-color="rgb(220, 70, 70)"', "data-video-embed"]) {
      expect(after).toContain(marker);
    }
    expect(after).toContain("Added in Code View");
    expect(sameMarkup(before.replace(/(<p><\/p>)?$/, "<p>Added in Code View</p>"), after)).toBe(true);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("pastes Word HTML exactly as upstream does: no stored typography, highlights stay marks", async () => {
    vi.stubGlobal("ClipboardEvent", class extends Event { clipboardData: unknown = null; });
    render(<Harness initial="<p></p>" />);
    await screen.findByRole("toolbar", { name: "Formatting" });
    const view = (editorOf().editor as unknown as { view: { pasteHTML(html: string): void } }).view;
    view.pasteHTML('<div class="WordSection1" style="mso-element:para-border-div"><p class="MsoNormal" style="margin:0in;font-family:Calibri,sans-serif;font-size:11pt">Word <span style="background:yellow">highlighted</span> <span style="color:#C00000">red</span></p></div>');
    const html = editorOf().editor.getHTML();
    expect(html).not.toMatch(/font-family|margin|font-size|<div/);
    expect(html).toContain('<mark data-color="yellow"');
    expect(html).toContain('data-text-color="#C00000"');
    // Styles from loaded content are still kept after a paste.
    await Promise.resolve();
    editorOf().editor.commands.setContent('<div style="padding: 4px"><p>Loaded</p></div>');
    expect(editorOf().editor.getHTML()).toContain('<div style="padding: 4px');
  });

  it("warns when a document is over the 500,000-character limit, and not before", async () => {
    const { rerender } = render(<RichEditor label="Content" value={`<p>${"x".repeat(1_000)}</p>`} onChange={vi.fn()} />);
    await screen.findByRole("toolbar", { name: "Formatting" });
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(<RichEditor label="Content" value={`<p>${"x".repeat(500_001)}</p>`} onChange={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("the limit is 500,000");
  });

  it("shows stored attachment references in the source, never local previews", async () => {
    mocks.get.mockResolvedValue({ id: "att-1", data: { organization_id: "org-1", storage_path: "org-1/a.png", storage_location: "docs-attachments" } });
    mocks.download.mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    const original = URL.createObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:preview-1") });
    try {
      render(<RichEditor label="Content" organizationId="org-1" value='<p>Step</p><img src="bifrost-attachment:att-1" alt="Step 1">' onChange={vi.fn()} />);
      await waitFor(() => expect(document.querySelector(".ProseMirror img")?.getAttribute("src")).toBe("blob:preview-1"));
      const source = await openCodeView();
      expect(source.value).toContain('src="bifrost-attachment:att-1"');
      expect(source.value).not.toMatch(/blob:|about:blank/);
    } finally {
      Object.defineProperty(URL, "createObjectURL", { configurable: true, value: original });
    }
  });
});

describe("RichContent with authored styles (BPT)", () => {
  afterEach(cleanup);
  beforeEach(() => { mocks.render.mockReset(); });

  it("keeps authored styles for native documents and still cleans imported ones", async () => {
    const { container, unmount } = render(<RichContent html={HOUSE_STYLE} organizationId="org-1" keepAuthoredStyles />);
    await waitFor(() => expect(container.querySelector(".rich-content")).not.toBeNull());
    const banner = container.querySelector(".rich-content > div") as HTMLElement;
    expect(banner.getAttribute("style")).toContain("background: #1f3a5f");
    expect(banner.getAttribute("style")).toContain("padding: 18px 24px");
    expect(container.querySelector("pre")?.getAttribute("style")).toContain("background: #1e293b");
    unmount();

    const imported = render(<RichContent html={HOUSE_STYLE} organizationId="org-1" />);
    await waitFor(() => expect(imported.container.querySelector(".rich-content")).not.toBeNull());
    expect(imported.container.querySelector(".rich-content > div")?.getAttribute("style") ?? "").not.toContain("background");
  });

  it("filters unsafe declarations even when authored styles are kept", async () => {
    const { container } = render(<RichContent html={'<p style="position:fixed;inset:0;background:url(https://t.example/x);color:#1f3a5f">x</p>'} organizationId="org-1" keepAuthoredStyles />);
    await waitFor(() => expect(container.querySelector(".rich-content")).not.toBeNull());
    expect(container.querySelector(".rich-content p")?.getAttribute("style")).toBe("inset: 0; color: #1f3a5f");
  });

  it("renders Mermaid code blocks in HTML documents as diagrams", async () => {
    mocks.render.mockResolvedValue({ svg: '<svg xmlns="http://www.w3.org/2000/svg"><text>A</text><script>alert(1)</script></svg>' });
    const { container } = render(<RichContent html={'<p>Flow</p><pre><code class="language-mermaid">graph TD; A--&gt;B</code></pre>'} organizationId="org-1" />);
    await waitFor(() => expect(container.querySelector(".mermaid-diagram svg")).not.toBeNull());
    expect(mocks.render.mock.lastCall?.[1]).toBe("graph TD; A-->B");
    expect(container.querySelector(".mermaid-diagram script")).toBeNull();
    expect(container.querySelector("pre")).toBeNull();
  });
});
