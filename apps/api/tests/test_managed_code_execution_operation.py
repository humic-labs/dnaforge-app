from __future__ import annotations

import asyncio
import hashlib
import json
import os
import stat
import sys
import threading
import time
from pathlib import Path

import pytest

from src.control_plane import ControlPlaneStore
from src.managed_operation_agent_tools import managed_operation_tool_definitions
from src.operation_kinds import CODE_EXECUTION_OPERATION_KIND
from src.operation_kinds.code_execution.audit import (
    code_execution_submission_audit_parameters,
)
from src.operation_kinds.code_execution.contract import (
    CodeExecutionRequest,
    CodeExecutionResult,
    CodeExecutionSubmission,
    code_execution_input_revision,
    code_execution_subject_id,
    prepare_code_execution_submission,
)
from src.operation_kinds.code_execution.executor import execute_managed_code_execution
from src.operation_kinds.code_execution.receipts import RECEIPT_FILENAME, sha256_file
from src.operation_kinds.code_execution.runtime import (
    classify_output_artifact,
    find_pixi_manifest,
    find_uv_project,
    has_pep723_script_block,
    is_self_contained_interactive_html,
    plan_runtime_execution,
)
from src.operations import (
    ActorKind,
    CancellationMode,
    ClientChannel,
    InputRevisionMismatch,
    ManagedOperationService,
    OperationExecutionError,
    OperationPrincipal,
    OperationState,
)
from src.operations.system import MANAGED_OPERATION_SYSTEM
from tests.managed_operation_kinds import MANAGED_OPERATION_KINDS, bind_test_executors


def _human_principal(scope_id: str = "workspace-a") -> OperationPrincipal:
    return OperationPrincipal(
        actor_kind=ActorKind.HUMAN,
        actor_id="human-a",
        channel=ClientChannel.DESKTOP_UI,
        scope_ids={scope_id},
        capabilities={
            "operations.start",
            "operations.read",
            "operations.cancel",
        },
    )


async def _wait_for_terminal(
    service: ManagedOperationService,
    principal: OperationPrincipal,
    operation_id: str,
    *,
    timeout: float = 30.0,
):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        snapshot = service.get(principal, operation_id)
        if snapshot.state in {
            OperationState.SUCCEEDED,
            OperationState.FAILED,
            OperationState.CANCELED,
            OperationState.INTERRUPTED,
        }:
            return snapshot
        await asyncio.sleep(0.02)
    raise AssertionError(f"Operation {operation_id} did not settle within {timeout}s")


def _sample_submission() -> CodeExecutionSubmission:
    return CodeExecutionSubmission(
        submission_key="code-exec-1",
        subject={"scope_id": "workspace-a"},
        input={
            "workspaceRoot": "/private/lab/project-alpha",
            "scriptPath": "scripts/volcano.py",
            "workingDir": "scripts",
            "outputDir": "outputs/volcano",
            "args": ["--alpha", "0.05"],
            "inputPaths": ["data/counts.csv", "data/metadata.tsv"],
            "runtime": "auto",
            "lockMode": "lock_if_missing",
        },
    )


def test_code_execution_is_compiled_with_http_cli_and_agent_surfaces() -> None:
    descriptors = {
        descriptor.kind: descriptor
        for descriptor in MANAGED_OPERATION_SYSTEM.descriptors
    }
    assert set(descriptors) == MANAGED_OPERATION_KINDS

    descriptor = descriptors["code-execution"]
    assert descriptor.contract_version == 1
    assert descriptor.result_schema_version == 1
    assert descriptor.title == "Run reproducible code artifact"
    assert CODE_EXECUTION_OPERATION_KIND.cancellation == CancellationMode.COOPERATIVE
    assert descriptor.surfaces.http_start == "/operations/code-execution"
    assert descriptor.surfaces.cli_submit == (
        "dnaforge jobs submit code-execution --request FILE|-"
    )
    assert descriptor.surfaces.agent_start == "operations.code-execution.start"
    assert descriptor.start_capabilities == ("operations.start",)
    assert descriptor.agent_start_capabilities == ("operations.start",)
    assert descriptor.input_schema == CodeExecutionSubmission.model_json_schema()

    definitions = {
        definition.spec.name: definition
        for definition in managed_operation_tool_definitions(MANAGED_OPERATION_SYSTEM)
    }
    assert "operations.code-execution.start" in definitions
    assert (
        definitions["operations.code-execution.start"].spec.inputs
        == CodeExecutionSubmission.model_json_schema()
    )


def test_code_execution_submission_revision_subject_id_and_mismatch_rejection() -> None:
    submission = _sample_submission()
    prepared = prepare_code_execution_submission(submission)

    expected_subject = code_execution_subject_id(submission.input)
    expected_revision = code_execution_input_revision(submission.input)

    assert prepared.subject.subject_id == expected_subject
    assert prepared.subject.subject_id.startswith("code-artifact-v1:sha256:")
    assert prepared.subject.input_revision == expected_revision
    assert prepared.subject.input_revision.startswith("code-execution-v1:sha256:")
    assert prepared.subject.subject_id == code_execution_subject_id(submission.input)
    assert prepared.subject.input_revision == code_execution_input_revision(
        submission.input
    )

    explicit = submission.model_copy(
        update={
            "subject": submission.subject.model_copy(
                update={
                    "subject_id": "custom-subject-1",
                    "input_revision": expected_revision,
                }
            )
        }
    )
    assert prepare_code_execution_submission(explicit).subject.subject_id == (
        "custom-subject-1"
    )

    forged = submission.model_copy(
        update={
            "subject": submission.subject.model_copy(
                update={"input_revision": "code-execution-v1:sha256:" + "0" * 64}
            )
        }
    )
    with pytest.raises(InputRevisionMismatch):
        prepare_code_execution_submission(forged)


def test_code_execution_audit_redacts_raw_paths_and_arguments() -> None:
    audit = code_execution_submission_audit_parameters(
        _sample_submission().model_dump(mode="json", by_alias=True)
    )
    serialized = json.dumps(audit, sort_keys=True)

    assert audit["input"]["script_basename"] == "volcano.py"
    assert audit["input"]["workspace_root_sha256"].startswith("sha256:")
    assert audit["input"]["script_sha256"].startswith("sha256:")
    assert audit["input"]["working_dir_sha256"].startswith("sha256:")
    assert audit["input"]["output_dir_sha256"].startswith("sha256:")
    assert audit["input"]["runtime"] == "auto"
    assert audit["input"]["lock_mode"] == "lock_if_missing"
    assert audit["input"]["input_count"] == 2
    assert audit["input"]["arg_count"] == 2

    for secret in (
        "/private/lab/project-alpha",
        "scripts/volcano.py",
        "outputs/volcano",
        "counts.csv",
        "--alpha",
    ):
        assert secret not in serialized


def test_pep723_detection_and_artifact_classification(tmp_path: Path) -> None:
    assert has_pep723_script_block(
        '# /// script\n# requires-python = ">=3.11"\n# dependencies = []\n# ///\nprint(1)\n'
    )
    assert has_pep723_script_block(
        "# /// script\r\n#\r\n# dependencies = []\r\n# ///\r\n"
    )
    assert not has_pep723_script_block("# /// other\n# dependencies = []\n# ///\n")
    assert not has_pep723_script_block("# /// script\nprint(1)\n")
    assert not has_pep723_script_block("print('plain')\n")

    assert classify_output_artifact(tmp_path / "heatmap.html") == "interactive_view"
    assert classify_output_artifact(tmp_path / "PLOT.HTM") == "interactive_view"
    assert classify_output_artifact(tmp_path / "counts.csv") == "table"
    assert classify_output_artifact(tmp_path / "table.parquet") == "table"
    assert classify_output_artifact(tmp_path / "fig.png") == "image"
    assert classify_output_artifact(tmp_path / "fig.svg") == "image"
    assert classify_output_artifact(tmp_path / "plasmid.gbk") == "sequence"
    assert classify_output_artifact(tmp_path / "reads.fastq") == "sequence"
    assert classify_output_artifact(tmp_path / "fold.cif") == "structure"
    assert classify_output_artifact(tmp_path / "result.rds") == "data"
    assert classify_output_artifact(tmp_path / "model.RData") == "data"
    assert classify_output_artifact(tmp_path / "notes.txt") == "file"


def test_is_self_contained_interactive_html_enforces_offline_safety(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    safe_html = tmp_path / "safe.html"
    safe_html.write_text(
        """<!doctype html>
<html>
<head><style>body { background: url("data:image/png;base64,AAAA"); }</style></head>
<body>
  <a href="#top">Top</a>
  <svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><rect width="100" height="40"/></svg>
  <script>document.title = "offline";</script>
</body>
</html>""",
        encoding="utf-8",
    )
    assert is_self_contained_interactive_html(safe_html) is True

    unsafe_samples = {
        "cdn_script.html": '<script src="https://cdn.example.com/plotly.js"></script>',
        "cdn_link.html": '<link rel="stylesheet" href="http://cdn.example.com/a.css">',
        "proto_rel.html": '<script src="//cdn.example.com/lib.js"></script>',
        "fetch_api.html": '<script>fetch("https://api.example.com/data")</script>',
        "xhr_api.html": '<script>const x = new XMLHttpRequest(); x.open("GET", "https://api.example.com");</script>',
        "css_import.html": '<style>@import "https://fonts.example.com/font.css";</style>',
        "css_url.html": '<style>.x { background: url("https://cdn.example.com/bg.png"); }</style>',
    }
    for name, body in unsafe_samples.items():
        path = tmp_path / name
        path.write_text(body, encoding="utf-8")
        assert is_self_contained_interactive_html(path) is False, name

    monkeypatch.setattr(
        "src.operation_kinds.code_execution.runtime.MAX_INTERACTIVE_HTML_BYTES", 32
    )
    assert is_self_contained_interactive_html(safe_html) is False


@pytest.mark.parametrize(
    ("filename", "expected_cmd"),
    [
        ("analysis.py", "python"),
        ("volcano.R", "Rscript"),
        ("pipeline.sh", "bash"),
        ("transform.js", "node"),
        ("model.jl", "julia"),
    ],
)
def test_runtime_planning_for_pixi_multilanguage_and_lock_enforcement(
    tmp_path: Path, filename: str, expected_cmd: str
) -> None:
    workspace = tmp_path / "ws"
    scripts = workspace / "scripts"
    scripts.mkdir(parents=True)
    manifest = workspace / "pixi.toml"
    manifest.write_text('[workspace]\nname = "demo"\n', encoding="utf-8")
    script = scripts / filename
    script.write_text("x = 1\n", encoding="utf-8")

    def fake_resolver(name: str) -> str | None:
        return f"/fake/bin/{name}" if name in {"pixi", "uv"} else None

    assert find_pixi_manifest(scripts, workspace) == manifest.resolve()

    with pytest.raises(OperationExecutionError) as missing_lock:
        plan_runtime_execution(
            script_path=script,
            script_text="x = 1\n",
            workspace_root=workspace,
            args=["--flag"],
            runtime="auto",
            lock_mode="require_lock",
            executable_resolver=fake_resolver,
        )
    assert missing_lock.value.payload.code == "CODE_EXECUTION_LOCK_REQUIRED"

    plan_create = plan_runtime_execution(
        script_path=script,
        script_text="x = 1\n",
        workspace_root=workspace,
        args=["--flag"],
        runtime="auto",
        lock_mode="lock_if_missing",
        pixi_environment="bio",
        executable_resolver=fake_resolver,
    )
    assert plan_create.runtime == "pixi"
    assert plan_create.lock_command == [
        "/fake/bin/pixi",
        "lock",
        "--manifest-path",
        str(manifest.resolve()),
    ]
    assert plan_create.run_command == [
        "/fake/bin/pixi",
        "run",
        "--frozen",
        "--manifest-path",
        str(manifest.resolve()),
        "-e",
        "bio",
        expected_cmd,
        str(script),
        "--flag",
    ]
    assert plan_create.expected_lock_status == "locked"

    lockfile = workspace / "pixi.lock"
    lockfile.write_text("version: 6\n", encoding="utf-8")

    plan_locked = plan_runtime_execution(
        script_path=script,
        script_text="x = 1\n",
        workspace_root=workspace,
        args=["--flag"],
        runtime="auto",
        lock_mode="require_lock",
        pixi_environment="bio",
        executable_resolver=fake_resolver,
    )
    assert plan_locked.runtime == "pixi"
    assert plan_locked.lock_command is None
    assert plan_locked.lockfile_path == lockfile.resolve()
    assert plan_locked.expected_lock_status == "locked"


def test_runtime_planning_for_pyproject_pixi_uv_pep723_and_direct(
    tmp_path: Path,
) -> None:
    def fake_resolver(name: str) -> str | None:
        return f"/fake/bin/{name}"

    pixi_pyproject_ws = tmp_path / "pixi-pyproj"
    pixi_pyproject_ws.mkdir()
    (pixi_pyproject_ws / "pyproject.toml").write_text(
        '[project]\nname = "a"\n[tool.pixi.workspace]\nchannels = ["conda-forge"]\n',
        encoding="utf-8",
    )
    (pixi_pyproject_ws / "pixi.lock").write_text("version: 6\n", encoding="utf-8")
    r_script = pixi_pyproject_ws / "plot.R"
    r_script.write_text("cat('ok')\n", encoding="utf-8")
    assert find_pixi_manifest(pixi_pyproject_ws, pixi_pyproject_ws) == (
        pixi_pyproject_ws / "pyproject.toml"
    ).resolve()
    pixi_plan = plan_runtime_execution(
        script_path=r_script,
        script_text="",
        workspace_root=pixi_pyproject_ws,
        args=[],
        runtime="auto",
        lock_mode="require_lock",
        executable_resolver=fake_resolver,
    )
    assert pixi_plan.runtime == "pixi"
    assert pixi_plan.expected_lock_status == "locked"

    pep_ws = tmp_path / "pep723"
    pep_ws.mkdir()
    pep_text = '# /// script\n# requires-python = ">=3.11"\n# dependencies = []\n# ///\nprint(1)\n'
    pep_script = pep_ws / "inline.py"
    pep_script.write_text(pep_text, encoding="utf-8")

    with pytest.raises(OperationExecutionError) as pep_missing:
        plan_runtime_execution(
            script_path=pep_script,
            script_text=pep_text,
            workspace_root=pep_ws,
            args=[],
            runtime="auto",
            lock_mode="require_lock",
            executable_resolver=fake_resolver,
        )
    assert pep_missing.value.payload.code == "CODE_EXECUTION_LOCK_REQUIRED"

    pep_lock_plan = plan_runtime_execution(
        script_path=pep_script,
        script_text=pep_text,
        workspace_root=pep_ws,
        args=["arg1"],
        runtime="auto",
        lock_mode="lock_if_missing",
        executable_resolver=fake_resolver,
    )
    assert pep_lock_plan.runtime == "uv"
    assert pep_lock_plan.lock_command == [
        "/fake/bin/uv",
        "lock",
        "--script",
        str(pep_script),
    ]
    assert pep_lock_plan.run_command == [
        "/fake/bin/uv",
        "run",
        "--frozen",
        "--script",
        str(pep_script),
        "arg1",
    ]
    assert pep_lock_plan.expected_lock_status == "locked"

    pep_unpinned = plan_runtime_execution(
        script_path=pep_script,
        script_text=pep_text,
        workspace_root=pep_ws,
        args=[],
        runtime="auto",
        lock_mode="allow_unpinned",
        executable_resolver=fake_resolver,
    )
    assert pep_unpinned.lock_command is None
    assert pep_unpinned.lockfile_path is None
    assert pep_unpinned.expected_lock_status == "inline_pinned"

    uv_ws = tmp_path / "uv-proj"
    sub = uv_ws / "src"
    sub.mkdir(parents=True)
    (uv_ws / "pyproject.toml").write_text('[project]\nname = "p"\n', encoding="utf-8")
    (uv_ws / "uv.lock").write_text("version = 1\n", encoding="utf-8")
    proj_script = sub / "run.py"
    proj_script.write_text("print(2)\n", encoding="utf-8")
    assert find_uv_project(sub, uv_ws) == uv_ws.resolve()
    uv_plan = plan_runtime_execution(
        script_path=proj_script,
        script_text="print(2)\n",
        workspace_root=uv_ws,
        args=["--k"],
        runtime="auto",
        lock_mode="require_lock",
        executable_resolver=fake_resolver,
    )
    assert uv_plan.runtime == "uv"
    assert uv_plan.lock_command is None
    assert uv_plan.run_command == [
        "/fake/bin/uv",
        "run",
        "--frozen",
        "--project",
        str(uv_ws.resolve()),
        "python",
        str(proj_script),
        "--k",
    ]
    assert uv_plan.expected_lock_status == "locked"

    direct_ws = tmp_path / "direct"
    direct_ws.mkdir()
    sh_script = direct_ws / "run.sh"
    sh_script.write_text("echo hi\n", encoding="utf-8")

    with pytest.raises(OperationExecutionError) as direct_req:
        plan_runtime_execution(
            script_path=sh_script,
            script_text="",
            workspace_root=direct_ws,
            args=[],
            runtime="direct",
            lock_mode="require_lock",
            executable_resolver=fake_resolver,
        )
    assert direct_req.value.payload.code == "CODE_EXECUTION_LOCK_REQUIRED"

    direct_plan = plan_runtime_execution(
        script_path=sh_script,
        script_text="",
        workspace_root=direct_ws,
        args=["a"],
        runtime="auto",
        lock_mode="allow_unpinned",
        executable_resolver=fake_resolver,
    )
    assert direct_plan.runtime == "direct"
    assert direct_plan.expected_lock_status == "unpinned"
    assert direct_plan.lockfile_path is None
    assert direct_plan.run_command == ["/fake/bin/bash", str(sh_script), "a"]


@pytest.mark.asyncio
async def test_workspace_boundary_and_escaping_symlinks_are_refused(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "workspace"
    outside = tmp_path / "outside"
    workspace.mkdir()
    outside.mkdir()

    inside_script = workspace / "ok.py"
    inside_script.write_text("print('ok')\n", encoding="utf-8")
    outside_script = outside / "escape.py"
    outside_script.write_text("print('escape')\n", encoding="utf-8")
    outside_data = outside / "secret.csv"
    outside_data.write_text("a,b\n1,2\n", encoding="utf-8")

    script_symlink = workspace / "link.py"
    script_symlink.symlink_to(outside_script)
    input_symlink = workspace / "secret-link.csv"
    input_symlink.symlink_to(outside_data)
    output_symlink = workspace / "out-link"
    output_symlink.symlink_to(outside)

    bad_requests = [
        CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="../outside/escape.py",
            runtime="direct",
            lockMode="allow_unpinned",
        ),
        CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath=str(script_symlink),
            runtime="direct",
            lockMode="allow_unpinned",
        ),
        CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="ok.py",
            inputPaths=[str(input_symlink)],
            runtime="direct",
            lockMode="allow_unpinned",
        ),
        CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="ok.py",
            outputDir="../outside/out",
            runtime="direct",
            lockMode="allow_unpinned",
        ),
        CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="ok.py",
            outputDir=str(output_symlink),
            runtime="direct",
            lockMode="allow_unpinned",
        ),
        CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="ok.py",
            workingDir="../outside",
            runtime="direct",
            lockMode="allow_unpinned",
        ),
    ]

    for request in bad_requests:
        with pytest.raises(OperationExecutionError) as exc_info:
            await execute_managed_code_execution(request, threading.Event())
        assert exc_info.value.payload.code == "CODE_EXECUTION_PATH_REFUSED"


@pytest.mark.asyncio
async def test_real_uv_pep723_execution_receipt_and_verified_identical_rerun(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "workspace"
    (workspace / "data").mkdir(parents=True)
    (workspace / "scripts").mkdir(parents=True)

    counts = workspace / "data" / "counts.csv"
    counts.write_text("gene,wt,mut\nBRCA1,10,42\nTP53,30,15\n", encoding="utf-8")

    script = workspace / "scripts" / "heatmap.py"
    script.write_text(
        """# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
import csv
import os
import pathlib
import sys

out_dir = pathlib.Path(os.environ["DNAFORGE_OUTPUT_DIR"])
in_csv = pathlib.Path(sys.argv[1])
rows = list(csv.DictReader(in_csv.open(encoding="utf-8")))

summary_path = out_dir / "summary.csv"
with summary_path.open("w", encoding="utf-8", newline="") as handle:
    writer = csv.writer(handle)
    writer.writerow(["gene", "fold_change"])
    for row in rows:
        fc = round(float(row["mut"]) / float(row["wt"]), 4)
        writer.writerow([row["gene"], fc])

html_path = out_dir / "heatmap.html"
cells = "".join(
    f'<rect x="{i * 60}" y="0" width="55" height="40" data-gene="{row["gene"]}"/>'
    for i, row in enumerate(rows)
)
html_path.write_text(
    f'<!doctype html><html><body><svg xmlns="http://www.w3.org/2000/svg">{cells}</svg>'
    f'<script>window.HEATMAP_ROWS = {len(rows)};</script></body></html>\\n',
    encoding="utf-8",
)
print(f"processed={len(rows)} tz={os.environ.get('TZ')} seed={os.environ.get('PYTHONHASHSEED')}")
""",
        encoding="utf-8",
    )

    store = ControlPlaneStore(tmp_path / "control.sqlite3")
    store.initialize()

    async def unused(_value, _cancel):
        raise AssertionError("unrelated operation must not run")

    service = ManagedOperationService(
        store=store,
        runtime_scope="workspace-a",
        adapters=bind_test_executors(
            unused,
            {CODE_EXECUTION_OPERATION_KIND.key: execute_managed_code_execution},
        ),
    )
    principal = _human_principal()
    output_dir = workspace / "outputs" / "heatmap"

    try:
        sub1 = CodeExecutionSubmission(
            submission_key="uv-run-1",
            subject={"scope_id": "workspace-a"},
            input=CodeExecutionRequest(
                workspaceRoot=str(workspace),
                scriptPath="scripts/heatmap.py",
                outputDir=str(output_dir),
                args=[str(counts)],
                inputPaths=["data/counts.csv"],
                runtime="auto",
                lockMode="lock_if_missing",
            ),
        )
        op1 = await service.start(
            principal,
            prepare_code_execution_submission(sub1),
            kind="code-execution",
        )
        snap1 = await _wait_for_terminal(service, principal, op1.id)
        assert snap1.state == OperationState.SUCCEEDED, snap1.error
        res1_envelope = service.get_result(principal, op1.id)
        res1 = CodeExecutionResult.model_validate(res1_envelope.result)

        assert res1.runtime.runtime == "uv"
        assert res1.runtime.lock_status == "locked"
        assert res1.runtime.lock_created is True
        assert res1.runtime.lockfile_path == str(
            script.with_name("heatmap.py.lock").resolve()
        )
        assert res1.runtime.lockfile_sha256 == sha256_file(
            script.with_name("heatmap.py.lock")
        )
        assert res1.verification_status == "first_run"
        assert res1.verification_diff is None
        assert res1.exit_code == 0
        assert "processed=2 tz=UTC seed=0" in res1.stdout_tail
        assert res1.deterministic_env_applied["PYTHONHASHSEED"] == "0"
        assert res1.deterministic_env_applied["TZ"] == "UTC"
        assert [item.relative_path for item in res1.inputs] == ["data/counts.csv"]
        assert [item.relative_path for item in res1.outputs] == [
            "heatmap.html",
            "summary.csv",
        ]
        assert len(res1.interactive_views) == 1
        assert res1.interactive_views[0].relative_path == "heatmap.html"
        assert res1.interactive_views[0].kind == "interactive_view"
        assert res1.interactive_views[0].interactive_offline_safe is True
        receipt_file = output_dir / RECEIPT_FILENAME
        assert res1.receipt_path == str(receipt_file.resolve())
        assert receipt_file.is_file()
        receipt_payload = json.loads(receipt_file.read_text(encoding="utf-8"))
        assert receipt_payload["provenanceFingerprint"] == res1.provenance_fingerprint

        sub2 = CodeExecutionSubmission(
            submission_key="uv-run-2",
            subject={"scope_id": "workspace-a"},
            input=CodeExecutionRequest(
                workspaceRoot=str(workspace),
                scriptPath="scripts/heatmap.py",
                outputDir=str(output_dir),
                args=[str(counts)],
                inputPaths=["data/counts.csv"],
                runtime="auto",
                lockMode="require_lock",
            ),
        )
        op2 = await service.start(
            principal,
            prepare_code_execution_submission(sub2),
            kind="code-execution",
        )
        snap2 = await _wait_for_terminal(service, principal, op2.id)
        assert snap2.state == OperationState.SUCCEEDED, snap2.error
        res2 = CodeExecutionResult.model_validate(
            service.get_result(principal, op2.id).result
        )

        assert res2.runtime.lock_status == "locked"
        assert res2.runtime.lock_created is False
        assert res2.provenance_fingerprint == res1.provenance_fingerprint
        assert res2.verification_status == "verified_identical"
        assert res2.verification_diff is not None
        assert res2.verification_diff.compared_receipt_id == res1.run_id
        assert res2.verification_diff.added == []
        assert res2.verification_diff.removed == []
        assert res2.verification_diff.changed == []
        assert res2.verification_diff.unchanged == ["heatmap.html", "summary.csv"]
    finally:
        await service.aclose()
        store.close()


@pytest.mark.asyncio
async def test_output_changed_detection_and_direct_unverified_environment(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    counter_file = workspace / "counter.txt"
    counter_file.write_text("0", encoding="utf-8")

    nondet_script = workspace / "drift.py"
    nondet_script.write_text(
        """# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
import os
import pathlib

ws = pathlib.Path(os.environ["DNAFORGE_WORKSPACE_ROOT"])
out_dir = pathlib.Path(os.environ["DNAFORGE_OUTPUT_DIR"])
counter = ws / "counter.txt"
n = int(counter.read_text(encoding="utf-8")) + 1
counter.write_text(str(n), encoding="utf-8")
(out_dir / "report.csv").write_text(f"run\\n{n}\\n", encoding="utf-8")
(out_dir / "stable.html").write_text("<html><body>stable</body></html>\\n", encoding="utf-8")
""",
        encoding="utf-8",
    )

    store = ControlPlaneStore(tmp_path / "control.sqlite3")
    store.initialize()

    async def unused(_value, _cancel):
        raise AssertionError("unrelated operation must not run")

    service = ManagedOperationService(
        store=store,
        runtime_scope="workspace-a",
        adapters=bind_test_executors(
            unused,
            {CODE_EXECUTION_OPERATION_KIND.key: execute_managed_code_execution},
        ),
    )
    principal = _human_principal()
    output_dir = workspace / "outputs" / "drift"

    try:
        req = CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="drift.py",
            outputDir=str(output_dir),
            runtime="auto",
            lockMode="lock_if_missing",
        )
        op1 = await service.start(
            principal,
            prepare_code_execution_submission(
                CodeExecutionSubmission(
                    submission_key="drift-1",
                    subject={"scope_id": "workspace-a"},
                    input=req,
                )
            ),
            kind="code-execution",
        )
        snap1 = await _wait_for_terminal(service, principal, op1.id)
        assert snap1.state == OperationState.SUCCEEDED, snap1.error
        res1 = CodeExecutionResult.model_validate(
            service.get_result(principal, op1.id).result
        )
        assert res1.verification_status == "first_run"

        op2 = await service.start(
            principal,
            prepare_code_execution_submission(
                CodeExecutionSubmission(
                    submission_key="drift-2",
                    subject={"scope_id": "workspace-a"},
                    input=req.model_copy(update={"lock_mode": "require_lock"}),
                )
            ),
            kind="code-execution",
        )
        snap2 = await _wait_for_terminal(service, principal, op2.id)
        assert snap2.state == OperationState.SUCCEEDED, snap2.error
        res2 = CodeExecutionResult.model_validate(
            service.get_result(principal, op2.id).result
        )
        assert res2.verification_status == "output_changed"
        assert res2.verification_diff is not None
        assert res2.verification_diff.compared_receipt_id == res1.run_id
        assert res2.verification_diff.changed == ["report.csv"]
        assert res2.verification_diff.unchanged == ["stable.html"]
        assert res2.verification_diff.added == []
        assert res2.verification_diff.removed == []

        direct_script = workspace / "direct_run.py"
        direct_script.write_text(
            """import os, pathlib
out = pathlib.Path(os.environ["DNAFORGE_OUTPUT_DIR"])
(out / "out.csv").write_text("a\\n1\\n", encoding="utf-8")
""",
            encoding="utf-8",
        )
        op_direct = await service.start(
            principal,
            prepare_code_execution_submission(
                CodeExecutionSubmission(
                    submission_key="direct-1",
                    subject={"scope_id": "workspace-a"},
                    input=CodeExecutionRequest(
                        workspaceRoot=str(workspace),
                        scriptPath="direct_run.py",
                        runtime="direct",
                        lockMode="allow_unpinned",
                    ),
                )
            ),
            kind="code-execution",
        )
        snap_direct = await _wait_for_terminal(service, principal, op_direct.id)
        assert snap_direct.state == OperationState.SUCCEEDED, snap_direct.error
        res_direct = CodeExecutionResult.model_validate(
            service.get_result(principal, op_direct.id).result
        )
        assert res_direct.runtime.runtime == "direct"
        assert res_direct.runtime.lock_status == "unpinned"
        assert res_direct.runtime.lockfile_path is None
        assert res_direct.runtime.lockfile_sha256 is None
        assert res_direct.verification_status == "unverified_environment"
    finally:
        await service.aclose()
        store.close()


@pytest.mark.asyncio
async def test_cooperative_cancellation_terminates_running_script(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    started_flag = workspace / "started.flag"
    sleep_script = workspace / "slow.py"
    sleep_script.write_text(
        f"""import pathlib, time
pathlib.Path({str(started_flag)!r}).write_text("running", encoding="utf-8")
time.sleep(30)
""",
        encoding="utf-8",
    )

    store = ControlPlaneStore(tmp_path / "control.sqlite3")
    store.initialize()

    async def unused(_value, _cancel):
        raise AssertionError("unrelated operation must not run")

    service = ManagedOperationService(
        store=store,
        runtime_scope="workspace-a",
        adapters=bind_test_executors(
            unused,
            {CODE_EXECUTION_OPERATION_KIND.key: execute_managed_code_execution},
        ),
    )
    principal = _human_principal()

    try:
        op = await service.start(
            principal,
            prepare_code_execution_submission(
                CodeExecutionSubmission(
                    submission_key="cancel-1",
                    subject={"scope_id": "workspace-a"},
                    input=CodeExecutionRequest(
                        workspaceRoot=str(workspace),
                        scriptPath="slow.py",
                        runtime="direct",
                        lockMode="allow_unpinned",
                    ),
                )
            ),
            kind="code-execution",
        )
        deadline = time.monotonic() + 10.0
        while not started_flag.exists() and time.monotonic() < deadline:
            await asyncio.sleep(0.02)
        assert started_flag.exists()

        cancel_response = await service.request_cancel(principal, op.id)
        assert cancel_response.disposition == "accepted"

        settled = await _wait_for_terminal(service, principal, op.id, timeout=10.0)
        assert settled.state == OperationState.CANCELED
    finally:
        await service.aclose()
        store.close()


@pytest.mark.asyncio
async def test_input_mutation_and_nonzero_exit_fail_closed(tmp_path: Path) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    data = workspace / "input.csv"
    data.write_text("k,v\na,1\n", encoding="utf-8")

    mutator = workspace / "mutate.py"
    mutator.write_text(
        f"""import pathlib
pathlib.Path({str(data)!r}).write_text("k,v\\na,999\\n", encoding="utf-8")
""",
        encoding="utf-8",
    )
    failing = workspace / "fail.py"
    failing.write_text(
        'import sys\nprint("boom-diagnostic", file=sys.stderr)\nsys.exit(3)\n',
        encoding="utf-8",
    )

    with pytest.raises(OperationExecutionError) as mutated:
        await execute_managed_code_execution(
            CodeExecutionRequest(
                workspaceRoot=str(workspace),
                scriptPath="mutate.py",
                inputPaths=["input.csv"],
                runtime="direct",
                lockMode="allow_unpinned",
            ),
            threading.Event(),
        )
    assert mutated.value.payload.code == "CODE_EXECUTION_INPUT_CHANGED"

    with pytest.raises(OperationExecutionError) as failed:
        await execute_managed_code_execution(
            CodeExecutionRequest(
                workspaceRoot=str(workspace),
                scriptPath="fail.py",
                runtime="direct",
                lockMode="allow_unpinned",
            ),
            threading.Event(),
        )
    assert failed.value.payload.code == "CODE_EXECUTION_NONZERO_EXIT"
    assert "boom-diagnostic" in failed.value.payload.message


@pytest.mark.skipif(os.name == "nt", reason="POSIX executable wrapper script")
@pytest.mark.asyncio
async def test_pixi_execution_path_with_r_artifact_and_verified_rerun(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    invocations_log = tmp_path / "pixi-invocations.jsonl"
    fake_pixi = fake_bin / "pixi"
    fake_pixi.write_text(
        f"""#!{sys.executable}
import json
import os
import pathlib
import sys

argv = sys.argv[1:]
with open({str(invocations_log)!r}, "a", encoding="utf-8") as log:
    log.write(json.dumps(argv) + "\\n")

assert argv[0] == "run"
assert "--frozen" in argv
assert "Rscript" in argv
out_dir = pathlib.Path(os.environ["DNAFORGE_OUTPUT_DIR"])
(out_dir / "deseq_results.csv").write_text("gene,log2fc\\nMYC,2.5\\n", encoding="utf-8")
(out_dir / "volcano.html").write_text(
    '<!doctype html><html><body><svg xmlns="http://www.w3.org/2000/svg"><circle cx="10" cy="10" r="4"/></svg></body></html>\\n',
    encoding="utf-8",
)
(out_dir / "cdn_preview.html").write_text(
    '<!doctype html><html><head><script src="https://cdn.example.com/v.js"></script></head><body></body></html>\\n',
    encoding="utf-8",
)
print("pixi-r-complete")
""",
        encoding="utf-8",
    )
    fake_pixi.chmod(fake_pixi.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
    monkeypatch.setenv("PATH", f"{fake_bin}{os.pathsep}{os.environ.get('PATH', '')}")

    workspace = tmp_path / "r-project"
    workspace.mkdir()
    manifest = workspace / "pixi.toml"
    manifest.write_text('[workspace]\nname = "rnaseq"\n', encoding="utf-8")
    lockfile = workspace / "pixi.lock"
    lockfile.write_text("version: 6\npackages: []\n", encoding="utf-8")
    counts = workspace / "counts.tsv"
    counts.write_text("gene\ts1\ts2\nMYC\t10\t55\n", encoding="utf-8")
    r_script = workspace / "volcano.R"
    r_script.write_text("message('running R')\n", encoding="utf-8")
    output_dir = workspace / "results" / "volcano"

    store = ControlPlaneStore(tmp_path / "control.sqlite3")
    store.initialize()

    async def unused(_value, _cancel):
        raise AssertionError("unrelated operation must not run")

    service = ManagedOperationService(
        store=store,
        runtime_scope="workspace-a",
        adapters=bind_test_executors(
            unused,
            {CODE_EXECUTION_OPERATION_KIND.key: execute_managed_code_execution},
        ),
    )
    principal = _human_principal()

    try:
        req = CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="volcano.R",
            outputDir=str(output_dir),
            args=["--padj", "0.01"],
            inputPaths=["counts.tsv"],
            runtime="auto",
            pixiEnvironment="rnaseq",
            lockMode="require_lock",
        )
        op1 = await service.start(
            principal,
            prepare_code_execution_submission(
                CodeExecutionSubmission(
                    submission_key="pixi-r-1",
                    subject={"scope_id": "workspace-a"},
                    input=req,
                )
            ),
            kind="code-execution",
        )
        snap1 = await _wait_for_terminal(service, principal, op1.id)
        assert snap1.state == OperationState.SUCCEEDED, snap1.error
        res1 = CodeExecutionResult.model_validate(
            service.get_result(principal, op1.id).result
        )

        expected_lock_sha = hashlib.sha256(lockfile.read_bytes()).hexdigest()
        assert res1.runtime.runtime == "pixi"
        assert res1.runtime.lock_status == "locked"
        assert res1.runtime.lock_created is False
        assert res1.runtime.manifest_path == str(manifest.resolve())
        assert res1.runtime.lockfile_path == str(lockfile.resolve())
        assert res1.runtime.lockfile_sha256 == expected_lock_sha
        assert res1.verification_status == "first_run"
        assert "pixi-r-complete" in res1.stdout_tail

        views = {
            item.relative_path: item.interactive_offline_safe
            for item in res1.interactive_views
        }
        assert views == {"cdn_preview.html": False, "volcano.html": True}

        recorded = [
            json.loads(line)
            for line in invocations_log.read_text(encoding="utf-8").splitlines()
        ]
        assert recorded == [
            [
                "run",
                "--frozen",
                "--manifest-path",
                str(manifest.resolve()),
                "-e",
                "rnaseq",
                "Rscript",
                str(r_script.resolve()),
                "--padj",
                "0.01",
            ]
        ]

        op2 = await service.start(
            principal,
            prepare_code_execution_submission(
                CodeExecutionSubmission(
                    submission_key="pixi-r-2",
                    subject={"scope_id": "workspace-a"},
                    input=req,
                )
            ),
            kind="code-execution",
        )
        snap2 = await _wait_for_terminal(service, principal, op2.id)
        assert snap2.state == OperationState.SUCCEEDED, snap2.error
        res2 = CodeExecutionResult.model_validate(
            service.get_result(principal, op2.id).result
        )
        assert res2.verification_status == "verified_identical"
        assert res2.verification_diff is not None
        assert res2.verification_diff.compared_receipt_id == res1.run_id
        assert res2.verification_diff.unchanged == [
            "cdn_preview.html",
            "deseq_results.csv",
            "volcano.html",
        ]
    finally:
        await service.aclose()
        store.close()


@pytest.mark.asyncio
async def test_hardened_invariants_inline_unverified_output_boundary_and_remote_esm(
    tmp_path: Path,
) -> None:
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    script = workspace / "analysis.py"
    script.write_text("print('ok')\n", encoding="utf-8")

    esm_html = workspace / "remote_esm.html"
    esm_html.write_text(
        '<script type="module">import * as d3 from "https://esm.sh/d3@7";</script>',
        encoding="utf-8",
    )
    assert is_self_contained_interactive_html(esm_html) is False

    ws_html = workspace / "ws_plot.html"
    ws_html.write_text(
        '<script>const s = new WebSocket("wss://example.com/feed");</script>',
        encoding="utf-8",
    )
    assert is_self_contained_interactive_html(ws_html) is False

    from src.operation_kinds.code_execution.contract import HashedFileRecord
    from src.operation_kinds.code_execution.receipts import verify_against_prior_receipt

    sample_out = [
        HashedFileRecord(
            relativePath="plot.html",
            absolutePath=str(workspace / "plot.html"),
            sha256="a" * 64,
            sizeBytes=10,
            kind="interactive_view",
            interactiveOfflineSafe=True,
        )
    ]
    prior = {
        "runId": "run-prev",
        "provenanceFingerprint": "code-run-v1:sha256:" + ("b" * 64),
        "outputs": [{"relativePath": "plot.html", "sha256": "a" * 64}],
    }
    status, diff = verify_against_prior_receipt(
        prior_receipt=prior,
        provenance_fingerprint=prior["provenanceFingerprint"],
        lock_status="inline_pinned",
        outputs=sample_out,
    )
    assert status == "unverified_environment"
    assert diff is not None

    with pytest.raises(OperationExecutionError) as exc_info:
        await execute_managed_code_execution(
            CodeExecutionRequest(
                workspaceRoot=str(workspace),
                scriptPath="analysis.py",
                outputDir=str(workspace),
                runtime="direct",
                lockMode="allow_unpinned",
            ),
            threading.Event(),
        )
    assert exc_info.value.payload.code == "CODE_EXECUTION_PATH_REFUSED"


@pytest.mark.asyncio
async def test_code_execution_injects_space_free_cache_and_pixi_detached_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cache_root = tmp_path / "dnaforge-cache"
    monkeypatch.setenv("DNAFORGE_CACHE_DIR", str(cache_root))
    monkeypatch.delenv("PIXI_CONFIG_FILE", raising=False)

    workspace = tmp_path / "Application Support" / "my-project"
    workspace.mkdir(parents=True)
    script = workspace / "check_env.py"
    script.write_text(
        "import json, os, pathlib\n"
        "out = pathlib.Path(os.environ['DNAFORGE_OUTPUT_DIR']) / 'env.json'\n"
        "out.write_text(json.dumps({\n"
        "    'cache': os.environ.get('DNAFORGE_CACHE_DIR'),\n"
        "    'aligner': os.environ.get('DNAFORGE_ALIGNER_INDEX_DIR'),\n"
        "    'temp': os.environ.get('DNAFORGE_TEMP_DIR'),\n"
        "    'temp_exists': pathlib.Path(os.environ['DNAFORGE_TEMP_DIR']).is_dir(),\n"
        "}), encoding='utf-8')\n",
        encoding="utf-8",
    )

    result = await execute_managed_code_execution(
        CodeExecutionRequest(
            workspaceRoot=str(workspace),
            scriptPath="check_env.py",
            runtime="direct",
            lockMode="allow_unpinned",
        ),
        threading.Event(),
    )
    payload = json.loads((Path(result.output_dir) / "env.json").read_text(encoding="utf-8"))
    assert payload["cache"] == str(cache_root)
    assert payload["aligner"] == str(cache_root / "aligner-indexes")
    assert payload["temp"] == str(cache_root / "tmp")
    assert payload["temp_exists"] is True

    from src.operation_kinds.code_execution.executor import _build_subprocess_env

    pixi_env, _ = _build_subprocess_env(
        runtime="pixi",
        workspace_root=workspace,
        script_path=script,
        output_dir=Path(result.output_dir),
        deterministic_env=True,
    )
    pixi_cfg = Path(pixi_env["PIXI_CONFIG_FILE"])
    assert pixi_cfg.is_file()
    assert str(cache_root / "pixi-envs") in pixi_cfg.read_text(encoding="utf-8")
