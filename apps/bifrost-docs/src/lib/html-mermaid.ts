/**
 * BPT: render Mermaid code blocks (`<pre><code class="language-mermaid">`) in
 * stored HTML as diagrams, with the same settings as the plain-text reader
 * (components/RichContent.tsx MermaidDiagram): strict security level and a
 * DOMPurify SVG profile without scripts or foreignObject. A block that fails
 * to render keeps showing its source. Returns a cleanup function.
 */
let sequence = 0;

export function renderMermaidBlocks(root: HTMLElement): () => void {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>("pre > code.language-mermaid"));
  if (!blocks.length) return () => {};
  let active = true;
  Promise.all([import("mermaid"), import("dompurify")]).then(async ([mermaidModule, purifierModule]) => {
    const renderer = mermaidModule.default;
    // Same settings as upstream's MermaidDiagram. Known issue (both renderers, headless
    // Edge, mermaid 12.1.0): node labels can render empty after sanitizing; see proposal.
    renderer.initialize({ startOnLoad: false, securityLevel: "strict" });
    for (const code of blocks) {
      if (!active) return;
      const pre = code.parentElement;
      if (!pre?.isConnected) continue;
      try {
        const { svg } = await renderer.render(`bifrost-docs-html-${++sequence}`, code.textContent ?? "");
        const clean = purifierModule.default.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
          FORBID_TAGS: ["script", "foreignObject"],
          RETURN_TRUSTED_TYPE: false,
        }) as unknown as string;
        if (!active || !clean.includes("<svg")) continue;
        const diagram = document.createElement("div");
        diagram.className = "mermaid-diagram";
        diagram.setAttribute("role", "img");
        diagram.setAttribute("aria-label", "Mermaid diagram");
        diagram.innerHTML = clean;
        pre.replaceWith(diagram);
      } catch {
        // Leave the source in place; it remains readable.
      }
    }
  }).catch(() => { /* Mermaid unavailable: the source stays visible. */ });
  return () => { active = false; };
}
