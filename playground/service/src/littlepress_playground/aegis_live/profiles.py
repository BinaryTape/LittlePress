"""Customer scenarios ("profiles"): one folder each in playground/service/aegis-live-profiles/<id>/.

``profile.toml`` says who the user is (``[user]``, any facts as key = value), the customer's
business data the agent may look up (``[data]``, any table), how the voice
front desk should talk (``[voice]``), what the agent behind it does (``[agent]``), extra rules for
generated screens (``[ui]``, added after the main prompt, which stays untouched), and the page's
name, description and starter questions. There is no hand-written knowledge file: public facts
(how a phone works) the agent looks up with web search; the customer's own facts go in [data]. Folders are read again whenever a session starts: edit a
file, reload the page, and the change applies.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import logging
import os
from pathlib import Path
import re
import tomllib
from typing import Any

PROFILES_DIR = Path(os.environ.get("VOICE_UI_PROFILES", Path(__file__).resolve().parents[3] / "aegis-live-profiles"))
DEFAULT_ID = "default"
_ID = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
log = logging.getLogger("uvicorn.error")


class ProfileError(ValueError):
    pass


@dataclass(frozen=True)
class Profile:
    id: str
    name: str
    description: str = ""
    starters: tuple[str, ...] = ()
    user: dict[str, Any] = field(default_factory=dict)
    voice: str = ""
    agent: str = ""
    ui: str = ""
    knowledge: str = ""  # no longer read from files; kept so older callers keep working
    # Business data the agent may look up (bills, device layouts, orders): any TOML table.
    data: dict[str, Any] = field(default_factory=dict)
    # The page itself starts with larger text and higher contrast.
    large: bool = False
    # Machine checks on generated programs: min_font_px, max_steps.
    checks: dict[str, Any] = field(default_factory=dict)
    # Sample documents preloaded into the page's local knowledge base ([local] text).
    local_text: str = ""
    # Optional Chinese localization loaded from sibling profile.zh.toml.
    name_zh: str = ""
    description_zh: str = ""
    starters_zh: tuple[str, ...] = ()
    local_text_zh: str = ""

    def summary(self, lang: str = "en") -> dict[str, Any]:
        zh = lang.lower().startswith("zh")
        name = (self.name_zh or self.name) if zh else self.name
        description = (self.description_zh or self.description) if zh else self.description
        starters = (self.starters_zh or self.starters) if zh else self.starters
        return {
            "id": self.id,
            "name": name,
            "description": description,
            "starters": list(starters),
            "large": self.large,
            "has_local": bool(self.local_text or self.local_text_zh),
        }

    def default_local_text(self, lang: str = "en") -> str:
        if lang.lower().startswith("zh") and self.local_text_zh:
            return self.local_text_zh
        return self.local_text

    def alternate_local_text(self, current_text: str) -> str:
        """Paired alternate-language built-in knowledge text for cross-language queries."""
        if current_text == self.local_text and self.local_text_zh:
            return self.local_text_zh
        if current_text == self.local_text_zh and self.local_text:
            return self.local_text
        return ""

    def user_facts(self) -> str:
        """The [user] table as plain lines, for prompts."""
        return "\n".join(f"- {key}: {value}" for key, value in self.user.items())


def _instructions(raw: dict[str, Any], section: str, source: str) -> str:
    table = raw.get(section)
    if table is None:
        return ""
    if not isinstance(table, dict) or not isinstance(table.get("instructions", ""), str):
        raise ProfileError(f"{source}: [{section}] needs instructions = \"\"\"...\"\"\"")
    return str(table.get("instructions", "")).strip()


def parse_profile(
    profile_id: str,
    raw: dict[str, Any],
    *,
    source: str = "",
    zh_raw: dict[str, Any] | None = None,
) -> Profile:
    if not _ID.match(profile_id):
        raise ProfileError(f"{source}: folder name must be lowercase letters, digits and '-'")
    name = raw.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ProfileError(f"{source}: name is required")
    user = raw.get("user", {})
    if not isinstance(user, dict):
        raise ProfileError(f"{source}: [user] must be a table of facts")
    starters = raw.get("starters", [])
    if not isinstance(starters, list) or not all(isinstance(item, str) for item in starters):
        raise ProfileError(f"{source}: starters must be a list of text")
    description = raw.get("description", "")
    data = raw.get("data", {})
    if not isinstance(data, dict):
        raise ProfileError(f"{source}: [data] must be a table")
    zh = zh_raw or {}
    zh_name = zh.get("name", "")
    zh_desc = zh.get("description", "")
    zh_starters = zh.get("starters", [])
    if not isinstance(zh_starters, list) or not all(isinstance(item, str) for item in zh_starters):
        zh_starters = []
    zh_local = str((zh.get("local") or {}).get("text", "")).strip() if isinstance(zh.get("local") or {}, dict) else ""
    return Profile(
        id=profile_id,
        name=name.strip(),
        description=description.strip() if isinstance(description, str) else "",
        starters=tuple(item.strip() for item in starters if item.strip())[:8],
        user=user,
        voice=_instructions(raw, "voice", source),
        agent=_instructions(raw, "agent", source),
        ui=_instructions(raw, "ui", source),
        data=data,
        large=raw.get("large") is True,
        checks=raw.get("checks", {}) if isinstance(raw.get("checks", {}), dict) else {},
        local_text=str((raw.get("local") or {}).get("text", "")).strip() if isinstance(raw.get("local") or {}, dict) else "",
        name_zh=zh_name.strip() if isinstance(zh_name, str) else "",
        description_zh=zh_desc.strip() if isinstance(zh_desc, str) else "",
        starters_zh=tuple(item.strip() for item in zh_starters if item.strip())[:8],
        local_text_zh=zh_local,
    )


def load_profiles(directory: Path = PROFILES_DIR) -> dict[str, Profile]:
    """Every valid profile, by id. A broken folder is logged and skipped, not fatal."""
    found: dict[str, Profile] = {}
    if directory.is_dir():
        for folder in sorted(path for path in directory.iterdir() if path.is_dir()):
            toml = folder / "profile.toml"
            if not toml.is_file():
                continue
            zh_toml = folder / "profile.zh.toml"
            zh_raw: dict[str, Any] | None = None
            if zh_toml.is_file():
                try:
                    zh_raw = tomllib.loads(zh_toml.read_text(encoding="utf-8"))
                except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError) as error:
                    log.warning("profile %s zh overlay skipped: %s", folder.name, error)
            try:
                profile = parse_profile(
                    folder.name,
                    tomllib.loads(toml.read_text(encoding="utf-8")),
                    source=str(toml),
                    zh_raw=zh_raw,
                )
            except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError, ProfileError) as error:
                log.warning("profile %s skipped: %s", folder.name, error)
                continue
            found[profile.id] = profile
    if DEFAULT_ID not in found:
        found[DEFAULT_ID] = Profile(id=DEFAULT_ID, name="General")
    return found


def voice_addendum(profile: Profile) -> str:
    """Added after the voice front desk's main instructions."""
    parts = []
    if profile.user:
        parts.append(f"## Who you are talking to\n{profile.user_facts()}")
    if profile.voice:
        parts.append(f"## How to talk in this scenario\n{profile.voice}")
    return ("\n\n" + "\n\n".join(parts)) if parts else ""


def ui_addendum(profile: Profile) -> str:
    """Added after the main authoring guide and demo rules; those stay untouched."""
    parts = []
    if profile.user:
        parts.append(f"### Who will use the screen\n{profile.user_facts()}")
    if profile.ui:
        parts.append(f"### Rules for this scenario\n{profile.ui}")
    return ("\n\n## This customer\n\n" + "\n\n".join(parts)) if parts else ""
