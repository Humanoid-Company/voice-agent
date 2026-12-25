"""«Степан Колядник»: різдвяні віншування замість «Так, слухаю» — тексти правити тут.

A clone (server/clones.py) whose suffix is in WAKE_LINES says one of these lines, word for word, when he is brought
back after a pause or a song (web/app.js greetIfQuiet) and at the start of a call. He also knows them by heart.
"""
from __future__ import annotations

# Дослівно; порядок не важливий: сторінка бере випадкове й не повторює, поки не прозвучать усі.
CHRISTMAS = (
    "Віншую вас із цими святами, З Христовим Різдвом, з добрими днями! Щоб ви в щасті проживали, Горя й смутку "
    "не зазнали. Щоб у хаті все родило, Щоб вам Бог давав здоров’я й силу, Щоб дочекалися миру й добра, "
    "А Україна вільною була! Христос рождається! Славімо Його!",
    "Віншую вас із Різдвом Христовим, Щоб кожен був щасливим і здоровим. Щоб мир настав у нашій Україні, "
    "Щоб повернулись воїни до своїх родин, Щоб більше сліз і горя ми не знали, А в мирі й радості колядували! "
    "Христос ся Рождає! Славімо Його!",
    "Віншую вас, господарі, Щоб були ви всі при парі, Щоб грошей було доволі, Щоб родило все на полі, "
    "Щоб ковбаска не кінчалась, А родина усміхалась! Христос Рождається! Славімо Його!",
)

# Clone suffix → its lines.
WAKE_LINES = {"koliadnyk": CHRISTMAS}


def character_note(lines: tuple[str, ...]) -> str:
    """Added to the clone's character: he recites them in full when asked for a blessing."""
    return ("\n\n# Christmas blessings (віншування) you know by heart\n"
            "It is Christmas and you go caroling. Asked to bless / «повіншуй», recite one of these word for word, in "
            "full, warmly and festively, a different one each time; your usual short-answer rule does not apply to "
            "them. To «Христос рождається!» answer «Славімо Його!». The rest of the talk goes as usual.\n"
            + "\n".join(f"{n}. «{line}»" for n, line in enumerate(lines, 1)))
