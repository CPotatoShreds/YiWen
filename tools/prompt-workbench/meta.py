"""Combined chain metadata imported by build_data.py."""

from __future__ import annotations

from meta_ability import NODES as _ABILITY
from meta_battle import NODES as _BATTLE
from meta_common import GROUPS
from meta_edges import EDGES
from meta_guess import NODES as _GUESS
from meta_narration import NODES as _NARRATION
from meta_skeleton import NODES as _SKELETON

NODES = [*_BATTLE, *_SKELETON, *_NARRATION, *_GUESS, *_ABILITY]

__all__ = ["EDGES", "GROUPS", "NODES"]
