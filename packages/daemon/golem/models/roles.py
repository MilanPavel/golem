"""Which model an internal job runs on. Pure; no I/O."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from golem.config import Role, RoleSettings
from golem.models.tiers import Tier

if TYPE_CHECKING:
    from golem.models.discovery import ListedModel

RoleReason = Literal[
    "configured",
    "session is local",
    "cheapest budget model",
    "no budget model ready",
    "no local model",
]


@dataclass(frozen=True, slots=True)
class RoleModel:
    profile: str  # what to pass to router.chat_model
    same_as_session: bool
    reason: RoleReason


def for_role(
    role: Role,
    *,
    session_profile: str,
    settings: RoleSettings,
    tier_of_profile: Callable[[str], Tier | None],
    budget_models: Sequence[str],
    local_only: bool = False,
) -> RoleModel:
    """The model for ``role``.

    1. A model named in the settings. 2. The session's model when it is local, since a second
    local model would compete for memory. 3. The first of ``budget_models`` when the session's
    model is hosted. ``budget_models`` are ready budget models that take tools, cheapest first.
    4. The session's model.

    With ``local_only`` only a local model qualifies: a configured model or the session's own
    when it is local, else the session's model with the reason ``no local model``. The caller
    then asks for it with ``chat_model(..., local_only=True)``, which refuses a hosted one.
    """
    configured: str = getattr(settings, role)
    if local_only:
        if configured != "session" and tier_of_profile(configured) == "local":
            return RoleModel(configured, configured == session_profile, "configured")
        if tier_of_profile(session_profile) == "local":
            return RoleModel(session_profile, True, "session is local")
        return RoleModel(session_profile, True, "no local model")
    if configured != "session":
        return RoleModel(configured, configured == session_profile, "configured")
    if tier_of_profile(session_profile) == "local":
        return RoleModel(session_profile, True, "session is local")
    if budget_models and tier_of_profile(session_profile) is not None:
        first = budget_models[0]
        return RoleModel(first, first == session_profile, "cheapest budget model")
    return RoleModel(session_profile, True, "no budget model ready")


def reader_for(
    settings: RoleSettings,
    listed: Sequence[ListedModel],
    tier_of_ref: Callable[[str], Tier | None],
    *,
    local_only: bool = False,
) -> str | None:
    """The model that writes descriptions of pictures, as a profile name or ref, or None.

    ``reader`` is ``auto`` or a profile or ``provider/model``. ``auto`` is the best local vision
    model that is ready, the largest on disk (the most able one that is installed). A named model
    is taken as the user chose it, though a local-only folder takes it only when it is local.
    With no model that fits there is no reader, and a picture stays a note.
    """
    configured = settings.reader
    if configured != "auto":
        found = next((m for m in listed if configured in (m.ref, *m.profiles)), None)
        ref = configured if found is None else found.ref
        if local_only and tier_of_ref(ref) != "local":
            return None
        return configured
    best: ListedModel | None = None
    for model in listed:
        if model.status != "ready" or "vision" not in model.categories:
            continue
        if tier_of_ref(model.ref) != "local":
            continue
        if best is None or (model.size_gb or 0.0, model.ref) > (best.size_gb or 0.0, best.ref):
            best = model
    if best is None:
        return None
    return best.profiles[0] if best.profiles else best.ref


__all__ = ["Role", "RoleModel", "for_role", "reader_for"]
