"""User-managed prompt reminders injected into Chat Completions messages (ADR-106).

This module is the single source for role vocabulary, stable short ids, and the
managed-block wire format. It lives in l02_domain and uses only the standard
library so policy parsing (l05) and gateway expression generation (l03) share it.
The old fixed lite/full/ultra presets were removed: every reminder is user-named,
user-edited, targets exactly one role, and is appended only to the first message
of that role after request-body rewrites have completed.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass

#: Roles a reminder may target (exactly one per reminder).
PROMPT_INJECTION_ROLES = ("system", "developer", "user", "assistant")

#: Four lowercase hexadecimal digits identify a reminder inside managed blocks.
PROMPT_INJECTION_ID_PATTERN = r"^[0-9a-f]{4}$"
PROMPT_INJECTION_MARKER_PREFIX = "SLIPSTREAM-REMINDER"


def reminder_open_marker(reminder_id: str) -> str:
    return f"<!-- {PROMPT_INJECTION_MARKER_PREFIX}:{reminder_id} -->"


def reminder_close_marker(reminder_id: str) -> str:
    return f"<!-- /{PROMPT_INJECTION_MARKER_PREFIX}:{reminder_id} -->"


def reminder_block(reminder_id: str, text: str) -> str:
    """One self-delimiting managed block; text is already whitespace-trimmed."""
    return "\n".join((reminder_open_marker(reminder_id), text, reminder_close_marker(reminder_id)))


def normalize_reminder_text(value: str) -> str:
    """Configured prompt text is stored with leading/trailing whitespace removed."""
    return value.strip()


def reminder_text_problem(text: str) -> str | None:
    """Reserved marker syntax cannot appear inside user-edited prompt text."""
    if PROMPT_INJECTION_MARKER_PREFIX in text:
        return (
            "提示词正文不能包含保留的注入边界标识 "
            + PROMPT_INJECTION_MARKER_PREFIX
            + "，请删除后重试"
        )
    return None


@dataclass(frozen=True, slots=True)
class ReminderItem:
    id: str
    name: str
    role: str
    text: str
    enabled: bool = True


def reminder_items(raw: object) -> tuple[ReminderItem, ...]:
    """Read valid persisted items; malformed storage is a document error, not a skip."""
    if raw is None:
        return ()
    if not isinstance(raw, Mapping):
        return ()
    items = raw.get("items")
    if not isinstance(items, list):
        return ()
    parsed: list[ReminderItem] = []
    for entry in items:
        if not isinstance(entry, Mapping):
            continue
        parsed.append(
            ReminderItem(
                id=str(entry.get("id") or ""),
                name=str(entry.get("name") or ""),
                role=str(entry.get("role") or ""),
                text=str(entry.get("text") or ""),
                enabled=bool(entry.get("enabled", False)),
            )
        )
    return tuple(parsed)


def reminder_payload(item: ReminderItem) -> dict[str, object]:
    return {
        "id": item.id,
        "name": item.name,
        "role": item.role,
        "text": item.text,
        "enabled": item.enabled,
    }
