"""Safe, deterministic projection of Bifrost Docs rows into knowledge entries.

Knowledge has organization scoping but no document-row ACL.  This module is
therefore deliberately conservative: only non-restricted, non-archived document
rows with a stable source citation can be indexed, and an indication of secret
material rejects the entire row rather than attempting to redact it.
"""

from __future__ import annotations

import html
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


DOCUMENT_NAMESPACE = "bifrost-docs-documents"
KEY_PREFIX = "bifrost-docs:documents"

_SENSITIVE_KEY_PARTS = frozenset(
    {
        "access_token",
        "api_key",
        "authorization",
        "bearer_token",
        "client_secret",
        "credential",
        "encrypted_client_secret",
        "password",
        "private_key",
        "refresh_token",
        "secret",
        "secret_ciphertext",
        "secret_nonce",
        "token",
        "totp",
        "totp_secret",
    }
)
_SENSITIVE_KEY_FRAGMENTS = (
    "api_key",
    "authorization",
    "credential",
    "password",
    "private_key",
    "secret",
    "token",
    "totp",
)
# Credential formats that are secret wherever they appear.
_SENSITIVE_CONTENT = re.compile(
    r"(?:"
    r"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----"
    r"|\b(?:authorization\s*:\s*bearer|bearer)\s+[A-Za-z0-9._~+/-]{12,}"
    r"|\bAKIA[0-9A-Z]{16}\b"  # AWS access key ID
    r"|\bgh[pousr]_[A-Za-z0-9]{36,}\b"  # GitHub tokens
    r"|\bxox[abprs]-[A-Za-z0-9-]{10,}"  # Slack tokens
    r"|\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}"  # JWT
    r"|\bAccountKey=[A-Za-z0-9+/=]{40,}"  # Azure storage connection string
    r")",
    re.IGNORECASE,
)
# A credential label followed by a value: "password: …", "api_key = …", "the password is …".
# BPT: the value must look like a secret (see _looks_like_secret), so ordinary
# documentation such as "The password is stored in Keeper" or "TOTP is required"
# can be saved and indexed, while "Password: Welcome123" is still caught.
_SECRET_LABEL = re.compile(
    r"(?<![A-Za-z])(?:api[ _-]?key|client[ _-]?secret|password|refresh[ _-]?token|"
    r"access[ _-]?token|totp(?:[ _-]?secret)?)\s*(?P<sep>:|=|\bis\b)\s*[\"'`]?(?P<value>[^\s\"'`<>]+)",
    re.IGNORECASE,
)
_CMDLET = re.compile(r"[A-Z][A-Za-z]*-[A-Z][A-Za-z]+")
_BLOCK_TAGS = re.compile(
    r"</?(?:p|div|br|li|ul|ol|tr|td|th|table|thead|tbody|h[1-6]|pre|blockquote|aside|section|article|hr|figure|figcaption)\b[^>]*>",
    re.IGNORECASE,
)


def html_to_text(value: Any) -> str:
    """Plain-text projection of stored document HTML (plain text is returned trimmed).

    Used for secret checks and for the knowledge index, so markup and inline
    styles neither hide a value nor fill the embeddings.
    """
    text = str(value or "")
    if not re.search(r"<[A-Za-z!/]", text):
        return text.strip()
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.DOTALL)
    text = re.sub(r"<(script|style)\b[^>]*>.*?</\1\s*>", " ", text, flags=re.DOTALL | re.IGNORECASE)
    text = _BLOCK_TAGS.sub("\n", text)
    text = re.sub(r"<[^>]*>", " ", text)
    text = html.unescape(text).replace(" ", " ")
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r" *\n *", "\n", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _looks_like_secret(value: str, separator: str) -> bool:
    candidate = value.rstrip(".,;:!?)]}")
    if len(candidate) < 6:
        return False
    if candidate[0] in "$%{[(#@&*":
        return False  # variables, placeholders, references
    if _CMDLET.fullmatch(candidate) or re.match(r"https?://", candidate, re.IGNORECASE):
        return False  # a PowerShell cmdlet or a location, not a value
    has_digit = any(character.isdigit() for character in candidate)
    has_symbol = any(not character.isalnum() for character in candidate)
    if separator.casefold() == "is":
        # Prose: "the password is stored in Keeper" must pass.
        return has_digit or has_symbol or len(candidate) >= 20
    return has_digit or has_symbol or len(candidate) >= 12


@dataclass(frozen=True)
class KnowledgeEntry:
    """The only safe data shape passed to the Bifrost knowledge SDK."""

    namespace: str
    key: str
    content: str
    metadata: dict[str, str]


@dataclass(frozen=True)
class IndexDecision:
    """A projected entry, or a non-sensitive reason it was rejected."""

    entry: KnowledgeEntry | None
    reason: str | None = None


def contains_secret_like_text(value: Any) -> bool:
    """Return whether text or document HTML has a credential-shaped value."""
    text = html_to_text(value)
    if _SENSITIVE_CONTENT.search(text):
        return True
    return any(_looks_like_secret(match["value"], match["sep"]) for match in _SECRET_LABEL.finditer(text))


def document_key(organization_id: str, document_id: str) -> str:
    """Return the durable key for one ``docs-documents`` row.

    ``document_id`` is the solution's stable destination ID, so migration
    upserts and deletes can address the exact same knowledge document without
    relying on mutable titles or source metadata.
    """
    org = str(organization_id or "").strip()
    document = str(document_id or "").strip()
    if not org or not document:
        raise ValueError("organization_id and document_id are required")
    return f"{KEY_PREFIX}:{org}:{document}"


def _is_truthy(value: Any) -> bool:
    return value is True or (
        isinstance(value, str) and value.strip().casefold() in {"true", "1", "yes"}
    )


def _contains_sensitive_data(value: Any, depth: int = 0) -> bool:
    """Reject nested row data containing a secret-shaped key or value.

    A deep/unexpected payload is rejected rather than trusted. ``raw`` is not
    indexed, but is still inspected so a future projection change cannot make a
    known sensitive source row indexable by accident.
    """
    if depth > 12:
        return True
    if isinstance(value, Mapping):
        for key, nested in value.items():
            normalized = str(key).casefold().replace("-", "_").replace(" ", "_")
            if (
                normalized in _SENSITIVE_KEY_PARTS
                or any(fragment in normalized for fragment in _SENSITIVE_KEY_FRAGMENTS)
            ):
                return True
            if _contains_sensitive_data(nested, depth + 1):
                return True
        return False
    if isinstance(value, (list, tuple, set)):
        return any(_contains_sensitive_data(item, depth + 1) for item in value)
    return False


def _display_source_system(source_system: str) -> str:
    if source_system.casefold() == "itglue":
        return "IT Glue"
    if source_system.casefold() == "bifrost":
        return "Bifrost"
    return source_system


def _native_ticket_citation(source_refs: Any) -> str:
    """Return a bounded, citation-only rendering of trusted native ticket refs."""
    if not isinstance(source_refs, (list, tuple)):
        return ""
    citations: list[str] = []
    for ref in source_refs[:3]:
        if not isinstance(ref, Mapping):
            continue
        ticket_id = str(ref.get("ticket_id") or "").strip()
        ticket_url = str(ref.get("ticket_url") or "").strip()
        if (
            not ticket_id
            or not ticket_url
            or contains_secret_like_text(ticket_id)
            or contains_secret_like_text(ticket_url)
        ):
            continue
        citations.append(f"ticket {ticket_id[:200]}: {ticket_url[:500]}")
    return "; ".join(citations)


def project_document(
    data: Mapping[str, Any], *, organization_id: str, document_id: str
) -> IndexDecision:
    """Return a safe index entry for one scoped document row, or reject it."""
    target_org = str(organization_id or "").strip()
    row_org = str(data.get("organization_id") or "").strip()
    if not target_org or row_org != target_org:
        return IndexDecision(None, "organization_mismatch")
    # Matches the table policies: only an explicit ``restricted: false`` is open.
    if data.get("restricted") is not False:
        return IndexDecision(None, "restricted")
    if _is_truthy(data.get("archived")):
        return IndexDecision(None, "archived")
    source_system = str(data.get("source_system") or "itglue").strip() or "itglue"
    status = str(data.get("status") or "").casefold()
    if status in {"draft", "archived", "restricted"}:
        return IndexDecision(None, "not_published")
    # Native material stays outside knowledge until a Docs Admin explicitly
    # publishes it.  Imported rows predate native publication lifecycle and
    # retain their established eligibility behavior.
    if source_system.casefold() == "bifrost" and status != "published":
        return IndexDecision(None, "not_published")
    source_id = str(data.get("source_id") or "").strip()
    if not source_id:
        return IndexDecision(None, "missing_source_id")
    if _contains_sensitive_data(data):
        return IndexDecision(None, "sensitive_data")

    # BPT: index the text, not the markup. Styled HTML is mostly CSS, and the
    # projection is never longer than the stored content (capped at 500,000,
    # the knowledge API's own limit).
    content = html_to_text(data.get("content"))
    if not content:
        return IndexDecision(None, "missing_content")
    title = str(data.get("name") or "Untitled document").strip() or "Untitled document"
    if contains_secret_like_text(content) or contains_secret_like_text(title):
        return IndexDecision(None, "sensitive_content")
    citation = f"{_display_source_system(source_system)} document {source_id}: {title}"
    if source_system.casefold() == "bifrost":
        ticket_citation = _native_ticket_citation(data.get("source_refs"))
        if ticket_citation:
            citation = f"{citation}; {ticket_citation}"
    metadata = {
        "product": "bifrost-docs",
        "resource_type": "document",
        "organization_id": target_org,
        "document_id": str(document_id),
        "source_system": source_system,
        "source_id": source_id,
        "source_updated_at": str(data.get("source_updated_at") or ""),
        "title": title,
        "citation": citation,
    }
    return IndexDecision(
        KnowledgeEntry(
            namespace=DOCUMENT_NAMESPACE,
            key=document_key(target_org, document_id),
            content=content,
            metadata=metadata,
        )
    )
