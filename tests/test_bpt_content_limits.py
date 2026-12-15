"""BPT: content cap, narrowed secret-like detection, text projection for knowledge, agent write-back guard."""

from __future__ import annotations

import asyncio
import re
from pathlib import Path

import pytest

from functions import agent_tools, authoring, document_mutations
from modules import docs_access
from modules.indexing_core import contains_secret_like_text, html_to_text, project_document

ROOT = Path(__file__).resolve().parent.parent


def test_server_and_app_share_one_500000_character_cap() -> None:
    limits = (ROOT / "apps" / "bifrost-docs" / "src" / "lib" / "content-limits.ts").read_text(encoding="utf-8")
    app_limit = int(re.search(r"MAX_DOCUMENT_CONTENT_CHARS = ([\d_]+);", limits).group(1).replace("_", ""))
    assert app_limit == 500_000
    assert document_mutations._MAX_CONTENT_CHARS == app_limit
    assert authoring._MAX_CONTENT_CHARS == app_limit


def test_a_large_styled_article_fits_and_one_over_the_cap_is_refused() -> None:
    cell = '<td style="border:1px solid #d9e2ec;padding:7px 12px;background:#f5f7fa">Applies to</td>'
    article = "<table><tbody>" + "<tr>" + cell * 4 + "</tr>" * 1 + "</tbody></table>"
    article = article * (320_000 // len(article))  # about the size of the largest Halo article
    assert 300_000 < len(article) <= 500_000
    assert document_mutations._require_text(article, "content", document_mutations._MAX_CONTENT_CHARS) == article
    assert authoring._safe_text(article, "content", authoring._MAX_CONTENT_CHARS) == article
    with pytest.raises(document_mutations.UserError, match="at most 500000"):
        document_mutations._require_text("x" * 500_001, "content", document_mutations._MAX_CONTENT_CHARS)


@pytest.mark.parametrize("text", [
    "The password is stored in Keeper.",
    "A password is required for the admin account.",
    "API key is created in the portal",
    "TOTP is required on sign-in",
    "Set the client secret is rotated yearly",
    "access token: expires after 60 minutes",
    "<p>Password: <code>see Keeper</code></p>",
    "<p><strong>Password:</strong> stored in the Keeper record <em>NPS RADIUS</em>.</p>",
    "The password is at least 14 characters long.",
    "Reset the user's password is done from the portal.",
    "$password = Read-Host -AsSecureString",
    "password = $env:SERVICE_PASSWORD",
    "API key: https://portal.azure.com/#view/keys",
    "Authorization: Bearer <token>",
    "<td>Password</td><td>Stored in Keeper</td>",
])
def test_ordinary_it_documentation_is_not_secret_like(text: str) -> None:
    assert contains_secret_like_text(text) is False


@pytest.mark.parametrize("text", [
    "Password: Welcome123",
    "<p>Password: <code>Summer2024!</code></p>",
    "The password is P@ssw0rd",
    "password=hunter22",
    'password = "correcthorsebattery"',
    "api_key = abcdefghijklmnop",
    "Password is must-not-index",
    "TOTP secret: JBSWY3DPEHPK3PXP",
    "client_secret: 8Q~aZ1bC2dE3fG4hI5jK6lM7nO8pQ9rS0tU",
    "Authorization: Bearer abcdefghijklmnop",
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "Key AKIAIOSFODNN7EXAMPLE for the backup bucket",
    "token ghp_" + "a" * 36,
    "DefaultEndpointsProtocol=https;AccountName=x;AccountKey=" + "A" * 44 + "==",
])
def test_real_secrets_are_still_caught(text: str) -> None:
    assert contains_secret_like_text(text) is True


def test_native_draft_with_ordinary_password_wording_saves() -> None:
    content = "<p>The password is stored in Keeper. A TOTP is required on sign-in.</p>"
    assert authoring._safe_text(content, "content", authoring._MAX_CONTENT_CHARS) == content
    with pytest.raises(authoring.UserError, match="secret-like"):
        authoring._safe_text("<p>Password: Welcome123</p>", "content", authoring._MAX_CONTENT_CHARS)


def test_html_to_text_drops_markup_and_styles_and_keeps_the_words() -> None:
    html = ('<div style="background:#1f3a5f;padding:18px"><h2 style="color:#fff">Set up NPS</h2>'
            '<p>Open <strong>NPS</strong> &amp; check&nbsp;policy.</p></div><style>p{margin:0}</style>'
            '<table><tbody><tr><td style="padding:7px">Applies to</td><td>Windows 11</td></tr></tbody></table>')
    text = html_to_text(html)
    assert "style" not in text and "#1f3a5f" not in text and "margin" not in text
    assert "Set up NPS" in text and "Open NPS & check policy." in text
    assert "Applies to" in text and "Windows 11" in text
    assert html_to_text("Plain text stays as written.  ") == "Plain text stays as written."


def test_knowledge_entry_holds_the_text_projection() -> None:
    decision = project_document(
        {"organization_id": "org-a", "source_system": "bifrost", "status": "published", "source_id": "doc-1",
         "name": "Styled", "restricted": False, "archived": False,
         "content": '<div style="padding:18px;background:#1f3a5f"><p>Use the managed VPN client.</p></div>'},
        organization_id="org-a", document_id="doc-1",
    )
    assert decision.entry is not None
    assert decision.entry.content == "Use the managed VPN client."


def test_image_only_document_is_not_indexed() -> None:
    decision = project_document(
        {"organization_id": "org-a", "source_system": "itglue", "source_id": "s-1", "name": "Diagram",
         "restricted": False, "archived": False, "content": '<p><img src="bifrost-attachment:a1" alt=""></p>'},
        organization_id="org-a", document_id="doc-1",
    )
    assert decision.entry is None and decision.reason == "missing_content"


@pytest.fixture
def agent(monkeypatch):
    calls: list[tuple[str, dict]] = []
    stored = {"doc-short": "<p>" + "x" * 1_000 + "</p>", "doc-long": "<p>" + "x" * 60_001 + "</p>"}

    async def noop(*_args, **_kwargs):
        return None

    async def authorized(kind, record_id, *, write):
        assert kind == "documents" and write is True
        return record_id, {"organization_id": "org-a", "content": stored[record_id]}, "org-a"

    async def update(record_id, **kwargs):
        calls.append((record_id, kwargs))

    monkeypatch.setattr(agent_tools, "_require_provider_staff", noop)
    monkeypatch.setattr(docs_access, "require_editor", noop)
    monkeypatch.setattr(agent_tools, "_authorized_record", authorized)
    monkeypatch.setattr(agent_tools, "docs_update_document", update)
    return calls


def test_agent_cannot_replace_content_it_could_only_read_truncated(agent) -> None:
    result = asyncio.run(agent_tools.docs_agent_update_records("documents", [
        {"record_id": "doc-long", "values": {"content": "<p>shortened</p>"}},
        {"record_id": "doc-short", "values": {"content": "<p>edited</p>"}},
    ]))
    assert result["updated"] == 1 and result["failed"] == 1
    failed = next(item for item in result["results"] if item["status"] == "failed")
    assert failed["record_id"] == "doc-long" and "Edit it in the Docs app" in failed["error"]
    assert agent == [("doc-short", {"content": "<p>edited</p>"})]


def test_agent_can_still_rename_a_long_document(agent) -> None:
    result = asyncio.run(agent_tools.docs_agent_update_records("documents", [
        {"record_id": "doc-long", "values": {"name": "Renamed"}},
    ]))
    assert result["updated"] == 1
    assert agent == [("doc-long", {"title": "Renamed"})]
