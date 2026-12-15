import { describe, expect, it } from "vitest";
import { MAX_DOCUMENT_CONTENT_CHARS, contentLimitMessage } from "./content-limits";

describe("content limits (BPT)", () => {
  it("allows documents up to 500,000 characters", () => {
    expect(MAX_DOCUMENT_CONTENT_CHARS).toBe(500_000);
    expect(contentLimitMessage(320_000)).toBeNull();
    expect(contentLimitMessage(500_000)).toBeNull();
  });

  it("explains how far over the limit a document is", () => {
    expect(contentLimitMessage(512_345)).toBe(
      "This document is 512,345 characters of HTML; the limit is 500,000. Shorten it or split it into linked documents before saving.",
    );
  });
});
