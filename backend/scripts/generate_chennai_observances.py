"""Compute Chennai lunar observances from local astronomy and write them to JSON.

Rules (Drik-style, as used for Tamil Nadu calendars):
- Sankatahara Chaturthi: Krishna Chaturthi (tithi 19) prevailing at moonrise.
- Purnima: tithi 15 prevailing at sunrise. Amavasya: tithi 30 prevailing at sunrise.

Tithi = floor(elongation / 12) + 1, where elongation is the Moon's geocentric ecliptic
longitude minus the Sun's, in degrees. Sunrise and moonrise come from `ephem` for the
Chennai observer, with standard refraction (-0:34).

Run from backend/:  uv run python scripts/generate_chennai_observances.py
Writes data/chennai_observances.json. The seed reads that file. Re-run only when the
range or the rules change, and review the diff.
"""

from __future__ import annotations

import json
import math
from datetime import UTC, date, datetime, timedelta, timezone
from pathlib import Path

import ephem

IST = timezone(timedelta(hours=5, minutes=30))
OUT = Path(__file__).resolve().parents[1] / "data" / "chennai_observances.json"
RANGE_START = date(2026, 11, 1)
RANGE_END = date(2027, 3, 31)

CHENNAI = ephem.Observer()
CHENNAI.lat = "13.0827"
CHENNAI.lon = "80.2707"
CHENNAI.elevation = 6
CHENNAI.pressure = 1013
CHENNAI.horizon = "-0:34"  # standard refraction and solar/lunar semi-diameter convention


def _utc_start_of_ist_day(d: date) -> datetime:
    """00:00 IST on day d, as a naive UTC datetime."""
    return datetime(d.year, d.month, d.day, tzinfo=IST).astimezone(UTC).replace(tzinfo=None)


def _to_ist(utc_naive: datetime) -> datetime:
    return utc_naive.replace(tzinfo=UTC).astimezone(IST)


def sunrise_utc(d: date) -> datetime:
    obs = CHENNAI.copy()
    obs.date = ephem.Date(_utc_start_of_ist_day(d))
    return ephem.Date(obs.next_rising(ephem.Sun())).datetime()


def moonrise_utc(d: date) -> datetime | None:
    obs = CHENNAI.copy()
    obs.date = ephem.Date(_utc_start_of_ist_day(d))
    rise = ephem.Date(obs.next_rising(ephem.Moon())).datetime()
    # Keep the moonrise that falls on this IST civil day. Days with no moonrise are skipped.
    return rise if _to_ist(rise).date() == d else None


def tithi_at(utc_naive: datetime) -> int:
    """Lunar day number, 1..30, from geocentric elongation. 16..30 is the Krishna paksha."""
    g = ephem.Observer()
    g.lat, g.lon, g.elevation = "0", "0", 0
    g.date = ephem.Date(utc_naive)
    sun = ephem.Sun(g)
    moon = ephem.Moon(g)
    elong = math.degrees(float(ephem.Ecliptic(moon).lon) - float(ephem.Ecliptic(sun).lon)) % 360.0
    return int(elong // 12) + 1


SAMPLE_MINUTES = 15


def _window_tithis(d: date) -> set[int]:
    """Every tithi that occurs between this day's sunrise and the next day's sunrise.

    A tithi can start and end between two sunrises (a skipped tithi), so checking only
    the tithi at sunrise would drop real observances. Sampling the whole window does not.
    """
    start, end = sunrise_utc(d), sunrise_utc(d + timedelta(days=1))
    seen: set[int] = set()
    t = start
    while t < end:
        seen.add(tithi_at(t))
        t += timedelta(minutes=SAMPLE_MINUTES)
    return seen


def _choose_within_run(days: list[date], prefer) -> date:
    """Within consecutive candidate days, pick the one where the rule's moment matches.

    Preference order: the rule's own moment, then sunrise, then the earliest day.
    """
    def score(d: date) -> int:
        return prefer(d)

    return max(days, key=lambda d: (score(d), -d.toordinal()))


def _runs(days: list[date]) -> list[list[date]]:
    runs: list[list[date]] = []
    for d in days:
        if runs and (d - runs[-1][-1]).days == 1:
            runs[-1].append(d)
        else:
            runs.append([d])
    return runs


def main() -> None:
    days: list[date] = []
    d = RANGE_START
    while d <= RANGE_END:
        days.append(d)
        d += timedelta(days=1)

    sank_candidates, purn_candidates, amav_candidates = [], [], []
    moonrise_tithi: dict[date, int | None] = {}
    sunrise_tithi: dict[date, int] = {}
    for day in days:
        sr = sunrise_utc(day)
        mr = moonrise_utc(day)
        moonrise_tithi[day] = tithi_at(mr) if mr else None
        sunrise_tithi[day] = tithi_at(sr)
        present = _window_tithis(day)
        if 19 in present:
            sank_candidates.append(day)
        if 15 in present:
            purn_candidates.append(day)
        if 30 in present:
            amav_candidates.append(day)

    observances: list[dict] = []

    def add(day: date, kind: str, title: str, tithi: str, moment: str, when: datetime | None) -> None:
        observances.append(
            {
                "date": day.isoformat(),
                "kind": kind,
                "title": title,
                "tithi": tithi,
                "moment": moment,
                "moment_ist": _to_ist(when).strftime("%H:%M") if when else None,
            }
        )

    for run in _runs(sank_candidates):
        best = _choose_within_run(
            run,
            lambda x: 2 if moonrise_tithi[x] == 19 else (1 if sunrise_tithi[x] == 19 else 0),
        )
        mr = moonrise_utc(best)
        add(best, "sankatahara", "Sankatahara Chaturthi", "Krishna Chaturthi",
            "moonrise" if moonrise_tithi[best] == 19 else "sunrise (tithi absent at moonrise)",
            mr if moonrise_tithi[best] == 19 else sunrise_utc(best))

    for run in _runs(purn_candidates):
        best = _choose_within_run(run, lambda x: 1 if sunrise_tithi[x] == 15 else 0)
        add(best, "purnima", "Purnima", "Purnima", "sunrise" if sunrise_tithi[best] == 15 else "within day",
            sunrise_utc(best))

    for run in _runs(amav_candidates):
        best = _choose_within_run(run, lambda x: 1 if sunrise_tithi[x] == 30 else 0)
        add(best, "amavasya", "Amavasya", "Amavasya", "sunrise" if sunrise_tithi[best] == 30 else "within day",
            sunrise_utc(best))

    observances.sort(key=lambda o: o["date"])
    payload = {
        "source": "Computed locally with ephem (Chennai observer 13.0827N 80.2707E), not an external panchang.",
        "method": (
            "Sankatahara: Krishna Chaturthi (tithi 19) in the day's sunrise-to-sunrise window; the day "
            "where it holds at moonrise is preferred. Purnima/Amavasya: tithi 15/30 in the window, "
            "preferring the day where it holds at sunrise."
        ),
        "location": "Chennai, Tamil Nadu",
        "generated_for": f"{RANGE_START.isoformat()} to {RANGE_END.isoformat()}",
        "observances": observances,
    }
    OUT.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {len(observances)} observances to {OUT}")
    for o in observances:
        print(o["date"], o["title"], f"({o['moment']} {o['moment_ist']} IST)")


if __name__ == "__main__":
    main()
