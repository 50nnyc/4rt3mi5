"""0.35.6: eventos que o tibia.com mostra só como ícone ao lado do dia (Christmas, New Year, Anniversary Calendar)."""
import unittest

from artemis.core import tibiacal

ICON = "https://static.tibia.com/images/global/content/icon-{}.png"


def _tip(*pairs):
    body = "".join(f"&lt;div style = &quot;font-size: 12pt; font-weight: bold;&quot;&gt;{n}:&lt;/div&gt;"
                   f"&lt;div style = &quot;margin-bottom: 20px;&quot;&gt;&amp;bull; {d}&lt;/div&gt;" for n, d in pairs)
    return f"ActivateHelperDiv($(this), '', '{body}', '');"


def _cell(day, icons=(), bars=()):
    head = "".join(f'<span class="HelperDivIndicator" style="vertical-align: middle;" onmouseover="{_tip(*pairs)}">'
                   f'<img style="border: 0px;" src="{ICON.format(kind)}"></span>' for kind, pairs in icons)
    bar = ""
    if bars:
        bar = (f'<span style="width: 120px;" class="HelperDivIndicator" onmouseover="{_tip(*[(b, "Bar text.") for b in bars])}">'
               + "".join(f'<div style="background:#24657b; color:white; width: 100%;">{b}</div>' for b in bars) + "</span>")
    return (f'<td style="height:82px;"><div style="font-weight: bold;"><span style="vertical-align: text-bottom;">{day} </span>'
            f"{head}</div>{bar}</td>")


REWARD = ("rewardevent", [("Anniversary Calendar", "Receive bonus XP.")])
XMAS = ("seasonal", [("Christmas", "It\\'s the most wonderful time of the year."), ("New Year", "Make a wish.")])


def _sample():
    cells = [_cell(30)] + [_cell(d, [REWARD]) for d in range(1, 12)]
    cells += [_cell(d, [REWARD, XMAS], ["Winterlight Solstice"] if d >= 22 else []) for d in range(12, 32)]
    cells += [_cell(d) for d in range(1, 11)]
    rows = "".join("<tr>" + "".join(cells[i:i + 7]) + "</tr>" for i in range(0, len(cells), 7))
    return ('<div class="eventscheduleheaderdateblock"><span class="eventscheduleheaderleft"></span>December 2026'
            f'<span></span></div><table id="eventscheduletable"><tr><th>Monday</th></tr>{rows}</table>')


class IconEventsTests(unittest.TestCase):
    def test_icon_events_become_day_items(self):
        c = tibiacal.parse_calendar(_sample())
        self.assertEqual(c["month"], "2026-12")
        d1 = c["days"]["2026-12-01"]
        self.assertEqual([(e["name"], e.get("icon")) for e in d1], [("Anniversary Calendar", "reward")])
        names = [e["name"] for e in c["days"]["2026-12-25"]]
        self.assertEqual(names, ["Anniversary Calendar", "Christmas", "New Year", "Winterlight Solstice"])
        self.assertEqual(c["events"]["Christmas"]["icon"], "seasonal")
        self.assertIn("wonderful time", c["events"]["Christmas"]["description"])
        self.assertNotIn("icon", c["events"]["Winterlight Solstice"])
        self.assertEqual(c["days"]["2026-11-30"], [])

    def test_unknown_icon_is_ignored(self):
        raw = _sample().replace("icon-rewardevent", "icon-qualquer")
        c = tibiacal.parse_calendar(raw)
        self.assertNotIn("Anniversary Calendar", c["events"])
        self.assertNotIn("qualquer", str(c))


if __name__ == "__main__":
    unittest.main()
