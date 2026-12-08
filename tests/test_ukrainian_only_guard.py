"""She answers in any language spoken to her except Russian (Russian → Ukrainian): the guards behind UKRAINIAN_ONLY_RULE."""
import asyncio
from types import SimpleNamespace

from prompts.backend_prompt import build_backend_prompt
from server.live_bridge import SidebandToolBridge
from voice.conversation import ConversationLog
from voice.options import looks_russian


def test_looks_russian_tells_russian_from_ukrainian():
    assert looks_russian("Привет! Я здесь, что ты хочешь?")
    assert looks_russian("Это очень интересный вопрос, давай разберёмся.")
    assert not looks_russian("Привіт! Я тут, що ти хочеш?")
    assert not looks_russian("Сьогодні я на турнірі «Роботи в дії», дуже радий тебе бачити!")
    assert not looks_russian("Мене звати Степан, а це — Эльдорадо.")  # one stray letter in a name is not Russian


def test_backend_never_writes_russian():
    prompt = build_backend_prompt(today="Tuesday", language_name="Ukrainian", camera=True)
    assert "never write Russian" in prompt and "in Ukrainian (translate them)" in prompt
    assert prompt.count("the user's language") == prompt.count("the user's language (Russian → Ukrainian)")


def test_her_russian_line_is_not_replayed_into_a_new_session():
    log = ConversationLog()
    log.add("user", "расскажи как ИИ работает")
    log.add("assistant", "Привет! Это очень просто, сейчас расскажу.")
    texts = [i["content"][0]["text"] for i in log.live_input()]
    assert not any(looks_russian(t) and "Привет" in t for t in texts)


class _Conn:
    def __init__(self):
        self.appended = []
        self.session = SimpleNamespace(instructions=SimpleNamespace(append=self._append))

    async def _append(self, **kw):
        self.appended.append(kw["content"])


def test_bridge_steers_her_back_to_ukrainian_once():
    async def run():
        bridge = SidebandToolBridge(client=None, session_id="s", executor=None)
        bridge._connection = _Conn()
        for delta in ["Привет! ", "Это очень ", "интересно, ", "что ты ", "спросил. ", "Сейчас расскажу."]:
            await bridge._handle_event(SimpleNamespace(type="session.output_transcript.delta", delta=delta))
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        return bridge._connection.appended

    appended = asyncio.run(run())
    assert len(appended) == 1 and "Ukrainian" in appended[0]


def test_bridge_leaves_ukrainian_alone():
    async def run():
        bridge = SidebandToolBridge(client=None, session_id="s", executor=None)
        bridge._connection = _Conn()
        for delta in ["Привіт! ", "Це дуже ", "цікаво, ", "що ти ", "спитав. ", "Зараз розповім."]:
            await bridge._handle_event(SimpleNamespace(type="session.output_transcript.delta", delta=delta))
        await asyncio.sleep(0)
        return bridge._connection.appended

    assert asyncio.run(run()) == []


def test_other_languages_are_welcome_only_russian_is_not():
    from voice.options import UKRAINIAN_ONLY_RULE

    assert "answer in that language" in UKRAINIAN_ONLY_RULE and "NEVER say a single Russian word" in UKRAINIAN_ONLY_RULE
    assert not looks_russian("Hi! I'm Stepan, nice to meet you. What brings you to the tournament?")
    assert not looks_russian("Dzień dobry! Jestem Stepan, miło mi.")
