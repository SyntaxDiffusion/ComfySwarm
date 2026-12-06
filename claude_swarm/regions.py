"""Canvas regions: each agent builds inside its own rectangle of graph space."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Region:
    x: float
    y: float
    w: float
    h: float

    MARGIN_X = 330  # keep a typical node's width inside the region
    MARGIN_Y = 120
    COL = 350
    ROW = 210

    def clamp(self, pos) -> list[float]:
        x = min(max(float(pos[0]), self.x), self.x + self.w - self.MARGIN_X)
        y = min(max(float(pos[1]), self.y), self.y + self.h - self.MARGIN_Y)
        return [x, y]

    def slot(self, index: int) -> list[float]:
        per_col = max(1, int(self.h // self.ROW))
        col, row = divmod(index, per_col)
        return self.clamp([self.x + 20 + col * self.COL, self.y + 20 + row * self.ROW])

    def as_list(self) -> list[float]:
        return [self.x, self.y, self.w, self.h]


class RegionAllocator:
    """Lays regions out as columns to the right of the existing graph."""

    W = 1050
    H = 1100
    GUTTER = 100
    START_GAP = 150

    def __init__(self, bounds):
        if bounds:
            self._x = float(bounds[2]) + self.START_GAP
            self._y = float(bounds[1])
        else:
            self._x = 0.0
            self._y = 0.0

    def allocate(self) -> Region:
        region = Region(self._x, self._y, self.W, self.H)
        self._x += self.W + self.GUTTER
        return region
