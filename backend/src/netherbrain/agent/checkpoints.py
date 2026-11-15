"""Annuler les écritures de l'agent : remettre chaque fichier comme il était avant.

On défait de la plus récente à la plus ancienne, et seulement un fichier resté tel que l'agent
l'a laissé : un fichier modifié depuis (par vous, par une commande) n'est jamais écrasé, il
est signalé. Les commandes lancées par l'agent (`run_command`) ne se défont pas.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

# Au-delà (avant + après), l'écriture n'est pas gardée : une base de données ou un gros
# fichier généré ne doivent pas gonfler l'historique.
MAX_CHECKPOINT_CHARS = 2_000_000


class Checkpoint(Protocol):
    path: str
    before: str | None
    after: str


@dataclass
class Restored:
    # Les points de restauration défaits, et ceux laissés de côté avec la raison.
    done: list[Checkpoint]
    conflicts: list[tuple[Checkpoint, str]]


def _current(file: Path) -> str | None:
    if not file.exists():
        return None
    try:
        return file.read_text(encoding="utf-8")
    except UnicodeDecodeError, OSError:
        return "\0"  # illisible : forcément différent de ce que l'agent a écrit


def restore(checkpoints: Iterable[Checkpoint], reach: Path) -> Restored:
    """Défait les écritures, de la plus récente à la plus ancienne (dans l'ordre donné)."""
    result = Restored(done=[], conflicts=[])
    for checkpoint in checkpoints:
        file = Path(checkpoint.path)
        if not file.is_absolute() or not file.resolve().is_relative_to(reach):
            result.conflicts.append((checkpoint, "outside the folders the agent can reach"))
            continue
        if _current(file) != checkpoint.after:
            result.conflicts.append((checkpoint, "changed since the agent wrote it"))
            continue
        try:
            if checkpoint.before is None:
                file.unlink()
            else:
                file.write_text(checkpoint.before, encoding="utf-8")
        except OSError as exc:
            result.conflicts.append((checkpoint, exc.strerror or str(exc)))
            continue
        result.done.append(checkpoint)
    return result
