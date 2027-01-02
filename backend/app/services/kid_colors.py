"""Each kid's accent color, shared by the whole family.

Until v0.19 a color lived in each browser, and a kid without one got a color
derived from its id. Two kids could land on the same color, which made them hard
to tell apart. The color is now stored with the kid. The backfill keeps the color
a kid already showed whenever it is still free.
"""
from typing import Iterable

from sqlalchemy.orm import Session

from ..models import Kid

# Order matters: it must match kidColorPalette in frontend/src/theme/colors.ts.
KID_COLORS = ("cyan", "violet", "magenta", "lime", "coral", "amber")


def _int32(n: int) -> int:
    n &= 0xFFFFFFFF
    return n - 0x100000000 if n >= 0x80000000 else n


def legacy_color(kid_id: str) -> str:
    """The color the web app derived from a kid's id (same math as its JavaScript)."""
    acc = 0
    for idx, char in enumerate(kid_id):
        acc = ord(char) + (_int32(_int32(acc) << 5) - acc) + idx
    return KID_COLORS[abs(acc) % len(KID_COLORS)]


def free_color(used: Iterable[str], preferred: str) -> str:
    """`preferred` if nobody has it, else the next free color after it.

    With more kids than colors everything is taken, so the least used one wins.
    """
    counts = {c: 0 for c in KID_COLORS}
    for color in used:
        if color in counts:
            counts[color] += 1
    start = KID_COLORS.index(preferred)
    order = KID_COLORS[start:] + KID_COLORS[:start]
    return min(order, key=lambda c: counts[c])


def backfill_kid_colors(db: Session) -> int:
    """Give every kid without a color one of their own. Idempotent."""
    kids = db.query(Kid).order_by(Kid.created_at.asc(), Kid.id.asc()).all()
    used = [k.color for k in kids if k.color]
    missing = [k for k in kids if not k.color]
    for kid in missing:
        kid.color = free_color(used, legacy_color(kid.id))
        used.append(kid.color)
    if missing:
        db.commit()
    return len(missing)
