import { Fragment, useEffect, useRef, useState } from "react";
import { Link as TiptapLink } from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import { Table } from "@tiptap/extension-table";
import { TableCell } from "@tiptap/extension-table-cell";
import { TableHeader } from "@tiptap/extension-table-header";
import { TableRow } from "@tiptap/extension-table-row";
import { useEditor, EditorContent, type Editor } from "@tiptap/react";
import Image from "@tiptap/extension-image";
import { VideoEmbed } from "@/lib/video-embed";
import { sopFormatting } from "@/lib/sop-formatting";
import StarterKit from "@tiptap/starter-kit";
import { files } from "bifrost";
import { tables } from "@/lib/data";
import { htmlFidelityExtensions } from "@/lib/html-fidelity";
import { formatHtmlSource, plainTextToHtml, sameMarkup, sanitizeSourceHtml, type HtmlPurifier } from "@/lib/html-source";
import { looksLikeHtml } from "@/lib/document-content";
import { contentLimitMessage } from "@/lib/content-limits";
import { HtmlSourceView } from "./HtmlSourceView";
import {
  Bold,
  Code,
  CodeXml,
  Columns3,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Highlighter,
  ListChecks,
  MessageSquareText,
  Video,
  ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo,
  Rows3,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo,
  Unlink,
} from "lucide-react";
import { cn } from "@/lib/ds-utils";
import { duplicatesInlineImage, loadPastedImageFile, preparePastedHtml } from "@/lib/pasted-images";
import { richImageError } from "@/lib/rich-image";
import { BfActionMenu } from "./bifrost/BfActionMenu";

const MANAGED_IMAGE_REFERENCE = /^bifrost-(?:attachment|pending):[^\s"'<>]+$/;
const MANAGED_ATTACHMENT_REFERENCE = /^bifrost-attachment:([^\s"'<>]+)$/;
const MANAGED_IMAGE_ATTRIBUTE = /\b(?:src|data-src)\s*=\s*(["'])(bifrost-(?:attachment|pending):[^\s"'<>]+)\1/gi;
const MANAGED_IMAGE_PLACEHOLDER = "about:blank#bifrost-image-";

function imagePlaceholder(reference: string) {
  return `${MANAGED_IMAGE_PLACEHOLDER}${encodeURIComponent(reference)}`;
}

function managedImageReferences(html: string) {
  const references = new Set<string>();
  for (const match of html.matchAll(MANAGED_IMAGE_ATTRIBUTE)) references.add(match[2]);
  return references;
}

function editorHtmlForManagedImages(source: string, previews: Map<string, string>) {
  // BPT: plain-text bodies become paragraphs and Mermaid blocks instead of one collapsed paragraph.
  const html = source && !looksLikeHtml(source) ? plainTextToHtml(source) : source;
  return html.replace(MANAGED_IMAGE_ATTRIBUTE, (_match, quote: string, reference: string) => {
    const preview = previews.get(reference) ?? imagePlaceholder(reference);
    previews.set(reference, preview);
    return `src=${quote}${preview}${quote}`;
  });
}

function escapedForHtmlPattern(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function serializedManagedImageHtml(html: string, previews: ReadonlyMap<string, string>, transientSources: ReadonlySet<string> = new Set()) {
  let serialized = html;
  for (const [reference, preview] of previews) serialized = serialized.split(preview).join(reference);
  // A save during an asynchronous HTML paste must preserve the text while
  // never persisting this operation's placeholder or preview. Legitimate
  // `bifrost-pending:` references are used by new-document staging and stay.
  for (const source of transientSources) {
    const escaped = escapedForHtmlPattern(source);
    serialized = serialized.replace(new RegExp(`<img\\b(?=[^>]*\\bsrc=(?:"${escaped}"|'${escaped}'))[^>]*>`, "gi"), "");
  }
  return serialized;
}

function unavailableImageAlt(alt: string | null | undefined) {
  const label = alt?.trim() || "Image";
  return label.endsWith(" — image unavailable") ? label : `${label} — image unavailable`;
}

function revokeObjectUrl(url: string) {
  if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
}

function replaceEditorImageSource(editor: Editor, previousSource: string, source: string | null, markUnavailable = false) {
  let transaction = editor.state.tr;
  editor.state.doc.descendants((node, position) => {
    if (node.type.name !== "image" || node.attrs.src !== previousSource) return;
    if (source === null) {
      const start = transaction.mapping.map(position);
      transaction.delete(start, start + node.nodeSize);
      return;
    }
    transaction = transaction.setNodeMarkup(position, node.type, {
      ...node.attrs,
      src: source,
      ...(markUnavailable ? { alt: unavailableImageAlt(node.attrs.alt) } : {}),
    }, node.marks);
  });
  if (transaction.docChanged) editor.view.dispatch(transaction);
}

function ToolButton({
  editor,
  label,
  icon: Icon,
  active,
  disabled,
  onRun,
}: {
  editor: Editor;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  active?: boolean;
  disabled?: boolean;
  onRun: () => void;
}) {
  void editor;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active ? "true" : undefined}
      disabled={disabled}
      onClick={onRun}
      className={cn("rich-toolbar-button", active && "is-active")}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

function Toolbar({ editor, onImageUpload, imageBusy, imageError, onInsertFile, sourceMode = false, onToggleSource }: { editor: Editor; onImageUpload?: (file: File) => Promise<string>; imageBusy: boolean; imageError: string; onInsertFile: (file: File) => void; sourceMode?: boolean; onToggleSource?: () => void }) {
  const toolbar = useRef<HTMLDivElement>(null);
  const [capacity, setCapacity] = useState(() => window.matchMedia?.("(max-width: 640px)").matches ? 5 : Infinity);
  function pickImage() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.onchange = async () => {
      const file = (input.files ?? [])[0];
      if (!file || !onImageUpload) return;
      onInsertFile(file);
    };
    input.click();
  }
  const [videoError, setVideoError] = useState("");
  function insertVideo() {
    setVideoError("");
    const url = window.prompt("YouTube video or Microsoft Stream embed URL");
    if (!url?.trim()) return;
    if (!editor.commands.insertVideoEmbed(url.trim())) {
      setVideoError("Use a YouTube video URL or a Microsoft Stream embed URL. For other videos, use Set link.");
    }
  }
  function setLink() {
    const previous = editor.getAttributes("link").href as string | undefined;
    const url = window.prompt("Link URL", previous ?? "https://");
    if (url === null) return;
    if (url.trim() === "") {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: url.trim() }).run();
  }

  const commands = [
    { label: "Undo", icon: Undo, disabled: !editor.can().undo(), run: () => editor.chain().focus().undo().run() },
    { label: "Redo", icon: Redo, disabled: !editor.can().redo(), run: () => editor.chain().focus().redo().run() },
    { label: "Heading 1", icon: Heading1, separatorBefore: true, active: editor.isActive("heading", { level: 1 }), run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
    { label: "Heading 2", icon: Heading2, active: editor.isActive("heading", { level: 2 }), run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
    { label: "Heading 3", icon: Heading3, active: editor.isActive("heading", { level: 3 }), run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
    { label: "Heading 4", icon: Heading4, active: editor.isActive("heading", { level: 4 }), run: () => editor.chain().focus().toggleHeading({ level: 4 }).run() },
    { label: "Bold", icon: Bold, separatorBefore: true, active: editor.isActive("bold"), run: () => editor.chain().focus().toggleBold().run() },
    { label: "Italic", icon: Italic, active: editor.isActive("italic"), run: () => editor.chain().focus().toggleItalic().run() },
    { label: "Strikethrough", icon: Strikethrough, active: editor.isActive("strike"), run: () => editor.chain().focus().toggleStrike().run() },
    { label: "Highlight", icon: Highlighter, active: editor.isActive("highlight"), run: () => editor.chain().focus().toggleHighlight({ color: "#ffeb80" }).run() },
    { label: "Inline code", icon: Code, active: editor.isActive("code"), run: () => editor.chain().focus().toggleCode().run() },
    { label: "Bulleted list", icon: List, separatorBefore: true, active: editor.isActive("bulletList"), run: () => editor.chain().focus().toggleBulletList().run() },
    { label: "Numbered list", icon: ListOrdered, active: editor.isActive("orderedList"), run: () => editor.chain().focus().toggleOrderedList().run() },
    { label: "Task list", icon: ListChecks, active: editor.isActive("taskList"), run: () => editor.chain().focus().toggleTaskList().run() },
    { label: "Callout", icon: MessageSquareText, active: editor.isActive("callout"), run: () => editor.chain().focus().toggleWrap("callout").run() },
    { label: "Quote", icon: Quote, active: editor.isActive("blockquote"), run: () => editor.chain().focus().toggleBlockquote().run() },
    { label: "Set link", icon: Link2, separatorBefore: true, active: editor.isActive("link"), run: setLink },
    { label: "Insert video", icon: Video, run: insertVideo },
    { label: "Remove link", icon: Unlink, run: () => editor.chain().focus().extendMarkRange("videoEmbed").unsetMark("videoEmbed").unsetLink().run() },
    { label: "Insert table", icon: TableIcon, separatorBefore: true, run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { label: "Add row", icon: Rows3, run: () => editor.chain().focus().addRowAfter().run() },
    { label: "Add column", icon: Columns3, run: () => editor.chain().focus().addColumnAfter().run() },
    { label: "Delete table", icon: Trash2, run: () => editor.chain().focus().deleteTable().run() },
    ...(onImageUpload ? [{ label: imageBusy ? "Uploading image…" : "Insert image", icon: ImageIcon, run: pickImage }] : []),
  ];
  const commandCount = commands.length;
  const dividerCount = commands.filter(command => command.separatorBefore).length;
  useEffect(() => {
    const bar = toolbar.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const update = () => {
      if (!bar.clientWidth) return;
      const style = getComputedStyle(bar);
      const gap = parseFloat(style.columnGap) || 0;
      const width = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const button = bar.querySelector<HTMLElement>(".rich-toolbar-button");
      const color = bar.querySelector<HTMLElement>(".bds-action-menu__trigger");
      const slot = (button?.offsetWidth || 44) + gap;
      const menu = (color?.offsetWidth || 80) + gap;
      // Full size includes group dividers. Reserve both menu triggers
      // when overflowing, including room for the slightly wider label.
      // BPT: one extra slot for the always-visible Code View toggle.
      const full = (commandCount + 1) * slot + dividerCount * (9 + gap) + menu;
      setCapacity(width >= full ? Infinity : Math.max(0, Math.floor((width - 2 * menu - slot - 8) / slot)));
    };
    const observer = new ResizeObserver(update);
    observer.observe(bar);
    window.addEventListener("resize", update);
    update();
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, [commandCount, dividerCount]);
  const priority = ["Bold", "Italic", "Heading 2", "Bulleted list", "Set link", "Insert image",
    "Task list", "Numbered list", "Highlight", "Undo", "Redo", "Heading 3", "Insert table", "Callout",
    "Insert video", "Quote", "Strikethrough", "Inline code", "Heading 1", "Heading 4", "Remove link"];
  const compact = Number.isFinite(capacity);
  const core = new Set(priority.filter(label => commands.some(command => command.label === label)).slice(0, capacity));
  const visible = compact ? commands.filter(command => core.has(command.label)) : commands;
  const advanced = commands.filter(command => !core.has(command.label));

  return <>
    <div ref={toolbar} className="rich-toolbar" role="toolbar" aria-label="Formatting">
      {visible.map(command => <Fragment key={command.label}>
        {!compact && command.separatorBefore && <span className="rich-toolbar-separator" aria-hidden="true" />}
        <ToolButton editor={editor} label={command.label} icon={command.icon} active={!sourceMode && command.active} disabled={sourceMode || command.disabled} onRun={command.run} />
      </Fragment>)}
      <BfActionMenu disabled={sourceMode} label="Text color" triggerLabel="Color" items={[
        { label: "Default", value: "" }, { label: "Red", value: "#dc4646" },
        { label: "Blue", value: "#3478cf" }, { label: "Green", value: "#178455" },
        { label: "Purple", value: "#9654ce" }, { label: "Orange", value: "#bc6218" },
      ].map(item => ({ ...item, icon: <span aria-hidden="true" style={{ color: item.value || "inherit" }}>●</span> }))}
        onSelect={value => value ? editor.chain().focus().setColor(value).run() : editor.chain().focus().unsetColor().run()} />
      {compact && <BfActionMenu disabled={sourceMode} label="More formatting" triggerLabel="More" items={advanced.map(command => ({ value: command.label, label: command.label, icon: <command.icon size={16} />, disabled: command.disabled, separatorBefore: command.separatorBefore }))}
        onSelect={value => {
          const command = advanced.find(item => item.label === value);
          if (!command) return;
          // File pickers keep the user gesture; editor commands restore the saved selection after the menu closes.
          if (value === "Insert image") command.run();
          else requestAnimationFrame(() => { if (!editor.isDestroyed) command.run(); });
        }} />}
      {onToggleSource && <>
        {!compact && <span className="rich-toolbar-separator" aria-hidden="true" />}
        {/* BPT: Code View, as in the HaloPSA editor; the only active control while the source is shown. */}
        <ToolButton editor={editor} label="Code view" icon={CodeXml} active={sourceMode} disabled={!sourceMode && imageBusy} onRun={onToggleSource} />
      </>}
    </div>
    {videoError && <p className="rich-image-error" role="alert">{videoError}</p>}
    {imageError && <p className="rich-image-error" role="alert">{imageError}</p>}
  </>;
}

export function RichEditor({
  label,
  value,
  onChange,
  placeholder = "Start writing...",
  onImageUpload,
  onImageBusyChange,
  organizationId,
}: {
  label: string;
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  onImageUpload?: (file: File) => Promise<string>;
  onImageBusyChange?: (busy: boolean) => void;
  organizationId?: string;
}) {
  const previewMap = useRef(new Map<string, string>());
  const objectUrls = useRef(new Set<string>());
  const hydrationVersion = useRef(0);
  const previousOrganizationId = useRef(organizationId);
  const suppressUpdate = useRef(false);
  const uploadRef = useRef(onImageUpload);
  const editorRef = useRef<Editor | null>(null);
  const pasteSequence = useRef(0);
  const transientPasteSources = useRef(new Set<string>());
  const activeUploadCount = useRef(0);
  const [imageError, setImageError] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  // BPT Code View: the source text, the text shown on entry (to skip no-op toggles), and a notice after leaving.
  const [sourceMode, setSourceMode] = useState(false);
  const [source, setSource] = useState("");
  const [sourceNotice, setSourceNotice] = useState("");
  const sourceEntry = useRef("");
  const sourceModeRef = useRef(false);
  const purifier = useRef<HtmlPurifier | null>(null);
  sourceModeRef.current = sourceMode;
  useEffect(() => { onImageBusyChange?.(imageBusy); }, [imageBusy, onImageBusyChange]);
  uploadRef.current = onImageUpload;
  const beginImageUpload = () => {
    activeUploadCount.current += 1;
    setImageBusy(true);
  };
  const finishImageUpload = () => {
    activeUploadCount.current = Math.max(0, activeUploadCount.current - 1);
    setImageBusy(activeUploadCount.current > 0);
  };
  const rememberPreview = (reference: string, preview: string) => {
    const previous = previewMap.current.get(reference);
    if (previous && objectUrls.current.delete(previous)) revokeObjectUrl(previous);
    previewMap.current.set(reference, preview);
    objectUrls.current.add(preview);
  };
  const releasePreview = (reference: string) => {
    const preview = previewMap.current.get(reference);
    if (preview && objectUrls.current.delete(preview)) revokeObjectUrl(preview);
    previewMap.current.delete(reference);
  };
  const initialContent = editorHtmlForManagedImages(value, previewMap.current);
  const insertImageFiles = async (view: Editor["view"], files: File[]) => {
    const upload = uploadRef.current;
    if (!upload || !files.length) return;
    const validationError = files.map(richImageError).find((error): error is string => Boolean(error));
    if (validationError) { setImageError(validationError); return; }
    setImageError(""); beginImageUpload();
    try {
      for (const file of files) {
        const src = await upload(file);
        if (!MANAGED_IMAGE_REFERENCE.test(src)) throw new Error("The image upload did not return a managed attachment reference.");
        // The DOM renders a local preview; onUpdate replaces it with the
        // attachment reference before draft content is persisted.
        const preview = URL.createObjectURL(file);
        rememberPreview(src, preview);
        view.dispatch(view.state.tr.replaceSelectionWith(view.state.schema.nodes.image.create({ src: preview })));
      }
    } catch (uploadError) {
      setImageError(uploadError instanceof Error ? uploadError.message : String(uploadError));
    } finally {
      finishImageUpload();
    }
  };
  const insertMixedPastedHtml = async (html: string, files: File[]) => {
    const upload = uploadRef.current;
    const activeEditor = editorRef.current;
    if (!upload || !activeEditor) return;
    const pasteId = `paste-${++pasteSequence.current}`;
    const prepared = preparePastedHtml(html, files, pasteId);
    if (prepared.images.length === 0) return;
    prepared.images.forEach((image) => transientPasteSources.current.add(image.placeholder));

    // Insert all textual and structural content synchronously at the native
    // paste selection. Image positions remain as pending nodes until their
    // corresponding managed attachment upload completes.
    activeEditor.chain().insertContent(prepared.html).run();
    setImageError("");
    beginImageUpload();
    try {
      const embedded: File[] = [];
      for (const image of prepared.images) {
        const placeholder = image.placeholder;
        let displayedSource = placeholder;
        try {
          const file = await loadPastedImageFile(image);
          if (image.extra && await duplicatesInlineImage(file, embedded)) {
            replaceEditorImageSource(activeEditor, placeholder, null);
            continue;
          }
          const validationError = richImageError(file);
          if (validationError) throw new Error(validationError);
          const preview = URL.createObjectURL(file);
          objectUrls.current.add(preview);
          transientPasteSources.current.delete(placeholder);
          transientPasteSources.current.add(preview);
          replaceEditorImageSource(activeEditor, placeholder, preview);
          displayedSource = preview;
          const src = await upload(file);
          if (!MANAGED_IMAGE_REFERENCE.test(src)) throw new Error("The image upload did not return a managed attachment reference.");
          transientPasteSources.current.delete(preview);
          rememberPreview(src, preview);
          if (/^data:image/i.test(image.source)) embedded.push(file);
          onChange(serializedManagedImageHtml(activeEditor.getHTML(), previewMap.current, transientPasteSources.current));
        } catch (uploadError) {
          // Keep the failed image at its original position, but omit its local
          // placeholder/preview from serialized content and show the alert.
          replaceEditorImageSource(activeEditor, displayedSource, displayedSource, true);
          const message = uploadError instanceof Error ? uploadError.message : String(uploadError);
          setImageError(`Could not import pasted image: ${message}`);
        }
      }
    } finally {
      finishImageUpload();
    }
  };
  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({ link: false, heading: { levels: [1, 2, 3, 4] } }),
        ...sopFormatting,
        ...htmlFidelityExtensions,
        VideoEmbed,
        TiptapLink.configure({ openOnClick: false }),
        Image.configure({ inline: false }),
        Table.configure({ resizable: true }),
        TableRow,
        TableHeader,
        TableCell,
        Placeholder.configure({ placeholder }),
      ],
      content: initialContent,
      editable: true,
      immediatelyRender: false,
      onUpdate: ({ editor: updated }) => {
        if (!suppressUpdate.current) onChange(serializedManagedImageHtml(updated.getHTML(), previewMap.current, transientPasteSources.current));
      },
      editorProps: {
        attributes: { "aria-label": label },
        handlePaste: (view, event) => {
          if (!uploadRef.current) return false;
          const clipboard = event.clipboardData;
          const files = Array.from(clipboard?.files ?? []).filter((file) => file.type.startsWith("image/"));
          const html = clipboard?.getData("text/html") ?? "";
          if (html && (/<img\b/i.test(html) || files.length > 0)) {
            event.preventDefault();
            void insertMixedPastedHtml(html, files);
            return true;
          }
          if (files.length === 0) return false;
          event.preventDefault();
          void insertImageFiles(view, files);
          return true;
        },
      },
    },
    [],
  );
  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    if (previousOrganizationId.current !== organizationId) {
      for (const reference of [...previewMap.current.keys()]) releasePreview(reference);
      previousOrganizationId.current = organizationId;
    }
    // BPT: while Code View is open the text area owns the content; it is applied when Code View closes.
    if (!sourceModeRef.current && serializedManagedImageHtml(editor.getHTML(), previewMap.current, transientPasteSources.current) !== value && !editor.isFocused) {
      suppressUpdate.current = true;
      editor.commands.setContent(editorHtmlForManagedImages(value, previewMap.current), { emitUpdate: false });
      suppressUpdate.current = false;
    }
    const currentReferences = managedImageReferences(value);
    for (const reference of [...previewMap.current.keys()]) {
      if (!currentReferences.has(reference)) releasePreview(reference);
    }
  }, [editor, organizationId, value]);

  useEffect(() => {
    if (!editor) return;
    const version = hydrationVersion.current + 1;
    hydrationVersion.current = version;
    let active = true;
    const attachmentReferences = [...managedImageReferences(value)].flatMap((reference) => {
      const match = reference.match(MANAGED_ATTACHMENT_REFERENCE);
      return match ? [{ reference, attachmentId: match[1] }] : [];
    });
    const canApply = () => active && hydrationVersion.current === version;
    const unavailable = (reference: string) => {
      if (!canApply()) return;
      const preview = previewMap.current.get(reference);
      if (!preview) return;
      suppressUpdate.current = true;
      replaceEditorImageSource(editor, preview, preview, true);
      suppressUpdate.current = false;
    };
    if (!organizationId) {
      attachmentReferences.forEach(({ reference }) => unavailable(reference));
      return () => { active = false; };
    }
    attachmentReferences.forEach(({ reference, attachmentId }) => {
      const existing = previewMap.current.get(reference);
      if (existing && objectUrls.current.has(existing)) return;
      tables.get("docs-attachments", attachmentId, organizationId).then((row) => {
        const data = row?.data ?? {};
        const path = typeof data.storage_path === "string" ? data.storage_path : "";
        const location = typeof data.storage_location === "string" ? data.storage_location : "";
        if (data.quarantined === true || data.organization_id !== organizationId || !path.startsWith(`${organizationId}/`) || !location) {
          unavailable(reference);
          return undefined;
        }
        return files.download(path, { location, scope: organizationId });
      }).then((blob) => {
        if (!blob || !canApply()) return;
        const previous = previewMap.current.get(reference);
        if (!previous) return;
        const preview = URL.createObjectURL(blob);
        if (!canApply()) { revokeObjectUrl(preview); return; }
        rememberPreview(reference, preview);
        suppressUpdate.current = true;
        replaceEditorImageSource(editor, previous, preview);
        suppressUpdate.current = false;
      }).catch(() => unavailable(reference));
    });
    return () => { active = false; };
  }, [editor, organizationId, value]);

  useEffect(() => {
    if (!editor) return;
    const handleImageDrop = (event: DragEvent) => {
      if (!uploadRef.current) return;
      const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith("image/"));
      if (!files.length) return;
      // Capture before ProseMirror parses the transfer so a local file never
      // becomes a second browser-inserted image alongside the upload result.
      event.preventDefault();
      event.stopImmediatePropagation();
      void insertImageFiles(editor.view, files);
    };
    const dom = editor.view.dom;
    dom.addEventListener("drop", handleImageDrop, true);
    return () => dom.removeEventListener("drop", handleImageDrop, true);
  }, [editor]);

  useEffect(() => {
    return () => {
      hydrationVersion.current += 1;
      objectUrls.current.forEach(revokeObjectUrl);
      objectUrls.current.clear();
      previewMap.current.clear();
    };
  }, []);

  if (!editor) return null;

  // BPT Code View. The source always shows stored references (bifrost-attachment:),
  // never local previews, and is sanitized before it reaches the editor or onChange.
  const storedHtml = () => serializedManagedImageHtml(editor.getHTML(), previewMap.current, transientPasteSources.current);
  const openSource = async () => {
    if (imageBusy) return;
    purifier.current ??= (await import("dompurify")).default as unknown as HtmlPurifier;
    const formatted = formatHtmlSource(storedHtml());
    sourceEntry.current = formatted;
    setSource(formatted);
    setSourceNotice("");
    setSourceMode(true);
  };
  const changeSource = (next: string) => {
    setSource(next);
    // Keep the form's value current so Save works without leaving Code View.
    if (purifier.current) onChange(sanitizeSourceHtml(purifier.current, next));
  };
  const closeSource = () => {
    setSourceMode(false);
    if (source === sourceEntry.current || !purifier.current) return;
    const clean = sanitizeSourceHtml(purifier.current, source);
    suppressUpdate.current = true;
    editor.commands.setContent(editorHtmlForManagedImages(clean, previewMap.current), { emitUpdate: false });
    suppressUpdate.current = false;
    const result = storedHtml();
    onChange(result);
    if (!sameMarkup(source, clean)) setSourceNotice("Unsafe markup was removed (scripts, event handlers, frames, unsafe links or styles).");
    else if (!sameMarkup(clean, result)) setSourceNotice("Some markup isn't supported by the visual editor and was adjusted. Open Code view to review it.");
  };

  return (
    <div className="rich-editor">
      <span className="rich-editor-label" id="rich-editor-label">
        {label}
      </span>
      <Toolbar editor={editor} onImageUpload={onImageUpload} imageBusy={imageBusy} imageError={imageError} onInsertFile={(file) => { void insertImageFiles(editor.view, [file]); }}
        sourceMode={sourceMode} onToggleSource={() => { if (sourceMode) closeSource(); else void openSource(); }} />
      {sourceMode && <HtmlSourceView value={source} onChange={changeSource} labelledBy="rich-editor-label" />}
      <div hidden={sourceMode}><EditorContent editor={editor} aria-labelledby="rich-editor-label" /></div>
      {sourceNotice && !sourceMode && <p className="rich-source-notice" role="status">{sourceNotice}</p>}
      {/* BPT: warn before the server refuses an over-long save. */}
      {contentLimitMessage(value.length) && <p className="rich-image-error" role="alert">{contentLimitMessage(value.length)}</p>}
    </div>
  );
}
