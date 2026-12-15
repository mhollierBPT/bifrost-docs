import { useEffect, useRef } from "react";
import "./HtmlSourceView.css";

/**
 * BPT: the editor's Code View surface. A plain, monospace text area (as in the
 * HaloPSA knowledge-base editor) so long articles stay fast to edit and copy.
 */
export function HtmlSourceView({ value, onChange, labelledBy }: { value: string; onChange: (value: string) => void; labelledBy?: string }) {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { area.current?.focus({ preventScroll: true }); }, []);
  return (
    <div className="html-source-view">
      <textarea
        ref={area}
        className="html-source-view__input"
        aria-label="HTML source"
        aria-describedby={labelledBy}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        wrap="soft"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // Tab indents inside the source instead of leaving the field; Shift+Tab still moves focus.
          if (event.key !== "Tab" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
          event.preventDefault();
          const target = event.currentTarget;
          const { selectionStart, selectionEnd } = target;
          const next = `${target.value.slice(0, selectionStart)}  ${target.value.slice(selectionEnd)}`;
          onChange(next);
          requestAnimationFrame(() => { target.selectionStart = target.selectionEnd = selectionStart + 2; });
        }}
      />
    </div>
  );
}
