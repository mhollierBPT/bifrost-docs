/**
 * BPT: the largest document body the server accepts (functions/document_mutations.py and
 * functions/authoring.py `_MAX_CONTENT_CHARS`; tests/test_bpt_content_limits.py keeps them
 * equal). It matches Bifrost's knowledge API limit, so every saved document can be indexed.
 */
export const MAX_DOCUMENT_CONTENT_CHARS = 500_000;

/** The editor's message when stored HTML is over the limit, or null when it fits. */
export function contentLimitMessage(length: number, limit = MAX_DOCUMENT_CONTENT_CHARS): string | null {
  if (length <= limit) return null;
  return `This document is ${length.toLocaleString("en-US")} characters of HTML; the limit is ${limit.toLocaleString("en-US")}. `
    + "Shorten it or split it into linked documents before saving.";
}
