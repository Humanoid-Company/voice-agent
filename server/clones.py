"""Clones of characters, made and deleted on the page: the same character for another event at the same time.

A clone copies a prime character's whole tab (Степан with all four variants) under new ids — same manner, voice
and rules — and gets its own tab, its own «Знання» (a set made for its tab), its own memory and history. Its tab
reads «<original> <name>»: «Степан» + «Драйв» → «Степан Драйв»; the character still calls itself «Степан».

The clones live in the database (table character_clones) and are put into voice.options.VOICE_PERSONAS at start
and after every change (sync). A deleted clone keeps its row (deleted = 1), so its id is never given out again
and the clones that were in the code before (CLONES_SEED) are not brought back after a deploy.
The four prime characters (PRIME) can be cloned and are never deleted; a clone is not cloned again.
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
from dataclasses import replace
from typing import Any

from server.db import SqlStore
from voice.blessings import WAKE_LINES, character_note
from voice.options import VOICE_PERSONAS, VoicePersona

logger = logging.getLogger(__name__)

# The picker's characters, by tab: Тарас, Степан (four variants), Леся, Кішка. Only these are cloned.
PRIME = ("meridian", "blunt", "lesia", "kit")
MAX_NAME_CHARS = 40
MAX_NOTE_CHARS = 300
MAX_CLONES = 40
# The clones made before they could be made on the page (the ids their «Знання» already points at).
CLONES_SEED = (
    ("meridian_vadym", "meridian", "vadym", "Вадим", "Виставка SSG, Київ"),
    ("blunt_vadym", "blunt", "vadym", "Вадим", "Виставка SSG, Київ"),
    ("blunt_drive", "blunt", "drive", "Драйв", "ДН Кароліни, Драйв Сіті"),
    ("kit_drive", "kit", "drive", "Драйв", "ДН Кароліни, Драйв Сіті"),
    ("blunt_koliadnyk", "blunt", "koliadnyk", "Колядник", "Віншує після паузи й колядки"),
)

_SCHEMA = {
    kind: [
        f"""CREATE TABLE IF NOT EXISTS character_clones (
            id TEXT PRIMARY KEY, source TEXT NOT NULL, suffix TEXT NOT NULL, name TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '', created_at {real} NOT NULL, deleted INTEGER NOT NULL DEFAULT 0)""",
        *[f"INSERT INTO character_clones (id, source, suffix, name, note, created_at) VALUES "
          f"('{i}', '{s}', '{x}', '{n}', '{note}', 0) ON CONFLICT (id) DO NOTHING" for i, s, x, n, note in CLONES_SEED],
    ]
    for kind, real in (("postgres", "DOUBLE PRECISION"), ("sqlite", "REAL"))
}

_LATIN = {"а": "a", "б": "b", "в": "v", "г": "h", "ґ": "g", "д": "d", "е": "e", "є": "ie", "ж": "zh", "з": "z",
          "и": "y", "і": "i", "ї": "i", "й": "i", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p",
          "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh",
          "щ": "shch", "ь": "", "ю": "iu", "я": "ia", "ё": "e", "ы": "y", "э": "e", "ъ": ""}


def slug(name: str) -> str:
    """«Драйв Сіті» → «draiv_siti»: the part of the clone's ids after the original's."""
    text = "".join(_LATIN.get(ch, ch) for ch in name.lower())
    return re.sub(r"[^a-z0-9]+", "_", text).strip("_")[:24] or "clone"


def clean_name(name: str) -> str:
    return " ".join((name or "").split())[:MAX_NAME_CHARS]


def prime_label(source: str) -> str:
    """The original's name on its tab: «Степан» for the Степан tab."""
    return next(p.label for p in VOICE_PERSONAS.values() if not p.clone_of and (p.group or p.id) == source)


class CloneStore(SqlStore):
    SCHEMA = _SCHEMA
    UNAVAILABLE = "Клони недоступні"
    FAILED = "Помилка клонів"

    def rows(self) -> list[dict[str, Any]]:
        with self._conn() as conn:
            rows = conn.execute("SELECT id, source, suffix, name, note, created_at FROM character_clones "
                                "WHERE deleted = 0 ORDER BY created_at, id").fetchall()
        return [{"id": r[0], "source": r[1], "suffix": r[2], "name": r[3], "note": r[4], "created_at": r[5]}
                for r in rows]

    def create(self, source: str, name: str, note: str = "") -> dict[str, Any]:
        name, note = clean_name(name), " ".join((note or "").split())[:MAX_NOTE_CHARS]
        with self._conn() as conn:
            taken = {r[0] for r in conn.execute("SELECT id FROM character_clones").fetchall()}
            base = slug(name)
            ids = [(p.id, p.group) for p in VOICE_PERSONAS.values() if not p.clone_of and (p.group or p.id) == source]
            suffix, n = base, 2
            while f"{source}_{suffix}" in taken or any(f"{i}_{suffix}" in VOICE_PERSONAS for i, _ in ids):
                suffix, n = f"{base}{n}", n + 1
            row = {"id": f"{source}_{suffix}", "source": source, "suffix": suffix, "name": name, "note": note,
                   "created_at": time.time()}
            conn.execute(self._q("INSERT INTO character_clones (id, source, suffix, name, note, created_at) "
                                 "VALUES (%s, %s, %s, %s, %s, %s)"),
                         (row["id"], source, suffix, name, note, row["created_at"]))
        return row

    def delete(self, clone_id: str) -> bool:
        with self._conn() as conn:
            gone = conn.execute(self._q("UPDATE character_clones SET deleted = 1 WHERE id = %s AND deleted = 0"),
                                (clone_id,)).rowcount
        return bool(gone)


_SYNC_LOCK = threading.Lock()
_SYNCED: dict[str, Any] = {"at": 0.0}
SYNC_EVERY_S = 30.0  # another server process may have made or deleted one: looked at again after this long


def personas_for(row: dict[str, Any]) -> dict[str, VoicePersona]:
    """The clone's personas: every persona of the original's tab under «<id>_<suffix>»."""
    tab = f"{prime_label(row['source'])} {row['name']}"
    note = f" {row['note']}." if row["note"] else ""
    lines = WAKE_LINES.get(row["suffix"], ())
    made = {}
    for p in VOICE_PERSONAS.values():
        if p.clone_of or (p.group or p.id) != row["source"]:
            continue
        clone = replace(p, key=f"{p.id}_{row['suffix']}", group=f"{p.group}_{row['suffix']}" if p.group else "",
                        clone_of=p.id, tab_label=tab, description=f"Клон: {tab}.{note} {p.description}",
                        character=p.character + (character_note(lines) if lines else ""), wake_lines=lines)
        made[clone.id] = clone
    return made


def sync(force: bool = False) -> None:
    """VOICE_PERSONAS gets the clones in the database (and loses the deleted ones). Changed in place: the dict is
    imported everywhere."""
    if not force and time.monotonic() - _SYNCED["at"] < SYNC_EVERY_S:
        return
    with _SYNC_LOCK:
        try:
            rows = store.rows()
        except Exception:
            logger.exception("clones.sync_failed")
            return
        wanted: dict[str, VoicePersona] = {}
        for row in rows:
            if row["source"] in PRIME:
                wanted.update(personas_for(row))
        for key in [k for k, p in VOICE_PERSONAS.items() if p.clone_of and k not in wanted]:
            VOICE_PERSONAS.pop(key, None)
        for key, persona in wanted.items():
            if VOICE_PERSONAS.get(key) != persona:
                VOICE_PERSONAS[key] = persona
        _SYNCED["at"] = time.monotonic()


def listing() -> list[dict[str, Any]]:
    return [{"id": r["id"], "source": r["source"], "name": r["name"], "note": r["note"],
             "label": f"{prime_label(r['source'])} {r['name']}"} for r in store.rows() if r["source"] in PRIME]


# The team's store. Tests swap it for a temporary one (monkeypatch server.clones.store).
store = CloneStore(os.getenv("DATABASE_URL", ""), os.getenv("CLONES_SQLITE", "data/clones.db"))
