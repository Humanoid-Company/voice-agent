"""«Степан Колядник» says a Christmas blessing instead of «Так, слухаю»; everyone else is as before."""
from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

import server.app as web
from tests.test_eva_phrases_js import _run_js
from voice.blessings import CHRISTMAS
from voice.options import VOICE_PERSONAS

_APP = Path(__file__).resolve().parents[1] / "web" / "app.js"


def test_only_the_caroler_has_blessings():
    voices = {v["id"]: v for v in TestClient(web.app).get("/api/voices").json()["voices"]}
    assert voices["blunt_koliadnyk"]["tab_label"] == "Степан Колядник"
    assert {k for k, v in voices.items() if v["wake_lines"]} == {
        "blunt_koliadnyk", "blunt_rough_koliadnyk", "blunt_unsafe_koliadnyk", "blunt_lovelace_koliadnyk"}
    assert voices["blunt_koliadnyk"]["wake_lines"] == list(CHRISTMAS)
    for line in CHRISTMAS:
        assert line in VOICE_PERSONAS["blunt_koliadnyk"].instructions()
        assert line not in VOICE_PERSONAS["blunt"].instructions()


def test_page_says_every_blessing_before_repeating():
    src = _APP.read_text(encoding="utf-8")
    block = src[src.index("  const wakeLines = {"):src.index("  const lineGreeting =")].replace("const ", "var ")
    code = block + """
var bad = 0, prev = "";
for (var i = 0; i < 300; i++) {
  var x = nextWakeLine(["a", "b", "c"]);
  if (!x || x === prev) bad++;
  prev = x;
}
wakeLines.left = []; wakeLines.last = "";
var first = [1, 2, 3].map(function () { return nextWakeLine(["a", "b", "c"]); }).sort().join("");
var one = [nextWakeLine(["z"]), nextWakeLine(["z"])].join("");
var OUT = JSON.stringify([bad, first, one]);
"""
    assert json.loads(_run_js(code)) == [0, "abc", "zz"]
