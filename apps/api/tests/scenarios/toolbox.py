"""Composable scenario builders for ToolboxStatusResponse.

Each function returns a valid ToolboxStatusResponse representing
a meaningful app state. Modifier functions layer on additional
capabilities.

Real capabilities in production:
- annotation (base): blastn, diamond, cmscan, databases
- alignment (base): mafft
- primer_design (base): primer3
- restriction_analysis (base): restriction-sites
"""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path

from src.models.toolbox import (
    CapabilityStatusResponse,
    ComponentStatusResponse,
    ToolboxStatusResponse,
)
from src.toolbox.registry import derive_capability_status

_CATALOG = json.loads(
    (
        Path(__file__).resolve().parents[4] / "test-fixtures/contracts/toolbox-status-catalog.json"
    ).read_text()
)


def _annotation_component(id: str, status: str, percent: float = 0) -> ComponentStatusResponse:
    entry = _CATALOG["annotation"][id]
    label = "Annotation Databases" if id == "databases" else id
    if status == "ready":
        return ComponentStatusResponse.ready(
            id, label=label, version=entry["version"], path=entry["path"]
        )
    if status == "downloading":
        return ComponentStatusResponse.downloading(
            id, label=label, percent=percent, size_mb=entry["sizeMb"]
        )
    if status == "error":
        return ComponentStatusResponse.error(id, label=label)
    return ComponentStatusResponse.unavailable(id, label=label)


def _capability(
    id: str, label: str, components: list[ComponentStatusResponse]
) -> CapabilityStatusResponse:
    return CapabilityStatusResponse(
        id=id,
        label=label,
        status=derive_capability_status([c.status for c in components]),
        source="builtin",
        tier="base",
        auto_install=True,
        components=components,
    )


def _scenario(
    component_for: Callable[[str], ComponentStatusResponse], mafft_ready: bool = True
) -> ToolboxStatusResponse:
    components = [component_for(id) for id in _CATALOG["annotation"]]
    capabilities = [_capability("annotation", "Annotation Engine", components)]
    for entry in _CATALOG["builtins"]:
        component = entry["component"]
        build = (
            ComponentStatusResponse.unavailable
            if entry["id"] == "alignment" and not mafft_ready
            else ComponentStatusResponse.ready
        )
        status = build(
            component["id"],
            label=component["label"],
            source="system" if component.get("system") else "builtin",
        )
        capabilities.append(_capability(entry["id"], entry["label"], [status]))
    return ToolboxStatusResponse(capabilities=capabilities)


def _uniform_scenario(
    tools: str, databases: str, tool_pct: float = 0, db_pct: float = 0, mafft_ready: bool = True
) -> ToolboxStatusResponse:
    def component_for(id: str) -> ComponentStatusResponse:
        if id == "databases":
            return _annotation_component(id, databases, db_pct)
        return _annotation_component(id, tools, tool_pct)

    return _scenario(component_for, mafft_ready)


def fresh_install() -> ToolboxStatusResponse:
    """First launch — nothing downloaded, everything unavailable."""
    return _uniform_scenario("unavailable", "unavailable", mafft_ready=False)


def downloading_tools(percent: float = 0) -> ToolboxStatusResponse:
    """Tools are being downloaded, databases not started."""
    return _uniform_scenario("downloading", "unavailable", tool_pct=percent)


def downloading_databases(percent: float = 0) -> ToolboxStatusResponse:
    """Tools ready, databases downloading."""
    return _uniform_scenario("ready", "downloading", db_pct=percent)


def downloading_all(tool_pct: float = 0, db_pct: float = 0) -> ToolboxStatusResponse:
    """Both tools and databases downloading."""
    return _uniform_scenario("downloading", "downloading", tool_pct, db_pct)


def fully_ready() -> ToolboxStatusResponse:
    """Everything installed and operational."""
    return _uniform_scenario("ready", "ready")


def tools_error() -> ToolboxStatusResponse:
    """Tool download failed."""
    return _uniform_scenario("error", "unavailable")


def partial_ready(ready_tools: list[str]) -> ToolboxStatusResponse:
    """Some annotation tools ready, others unavailable."""
    db_ready = all(id in ready_tools for id in _CATALOG["annotation"])

    def component_for(id: str) -> ComponentStatusResponse:
        ready = db_ready if id == "databases" else id in ready_tools
        return _annotation_component(id, "ready" if ready else "unavailable")

    return _scenario(component_for)


def mixed_component_status() -> ToolboxStatusResponse:
    """blastn ready, diamond downloading — mixed component states."""

    def component_for(id: str) -> ComponentStatusResponse:
        if id == "blastn":
            return _annotation_component(id, "ready")
        if id == "diamond":
            return _annotation_component(id, "downloading", 45)
        return _annotation_component(id, "unavailable")

    return _scenario(component_for)


def with_mafft(scenario: ToolboxStatusResponse) -> ToolboxStatusResponse:
    """Ensure MAFFT is ready in the alignment capability."""
    caps = []
    for cap in scenario.capabilities:
        if cap.id == "alignment":
            caps.append(
                cap.model_copy(
                    update={
                        "status": "ready",
                        "components": [
                            ComponentStatusResponse.ready("mafft", label="MAFFT", source="system")
                        ],
                    }
                )
            )
        else:
            caps.append(cap)
    return scenario.model_copy(update={"capabilities": caps})


def with_plugin(
    scenario: ToolboxStatusResponse,
    plugin_id: str,
    *,
    label: str | None = None,
    status: str = "ready",
    url: str = "http://localhost:9000",
) -> ToolboxStatusResponse:
    """Add a plugin capability to the scenario."""
    plugin_cap = CapabilityStatusResponse(
        id=plugin_id,
        label=label or plugin_id,
        status=status,
        source="plugin",
        tier="optional",
        auto_install=False,
        components=[
            ComponentStatusResponse(
                id=plugin_id,
                label=label or plugin_id,
                status=status,
                source="plugin",
                path=url,
            )
        ],
    )
    return scenario.model_copy(update={"capabilities": [*scenario.capabilities, plugin_cap]})
