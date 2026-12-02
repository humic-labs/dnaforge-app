from __future__ import annotations

import asyncio
import hashlib
import subprocess
import zipfile
from pathlib import Path

import httpx
import pytest

from src.annotation import tools as annotation_tools
from src.compute.contract import CredentialScheme, ProviderCredential, ProviderJobRef, SubmitRequest
from src.compute.http_job_binding import HttpJobBinding
from src.compute.manifests import load_manifests
from src.compute.nvcf_binding import NvcfBinding
from src.compute.service import ComputeService
from src.tools import alignment as alignment_mod
from tests.test_compute_protocol_drivers import (
    _http_job_manifest,
    _manifest as _nvcf_manifest,
)

MANIFESTS_DIR = (
    Path(__file__).resolve().parents[3]
    / "packages"
    / "core"
    / "compute-endpoints"
    / "manifests"
)


@pytest.mark.asyncio
async def test_compute_service_aclose_closes_owned_rest_clients() -> None:
    manifests = load_manifests(MANIFESTS_DIR)
    service = ComputeService(manifests)
    rest_clients = [
        runtime.binding._client
        for runtime in service._runtimes.values()
        if hasattr(runtime.binding, "_client")
    ]
    assert rest_clients
    assert all(not client.is_closed for client in rest_clients)

    await service.aclose()

    assert all(client.is_closed for client in rest_clients)


@pytest.mark.asyncio
async def test_nvcf_inline_results_cache_is_bounded_and_evicts_on_fetch() -> None:
    manifest = _nvcf_manifest()
    cred = ProviderCredential("acme-nvcf", CredentialScheme.BEARER, "nv-secret")

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"answer": 42})

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        binding = NvcfBinding(manifest, client=client)
        refs: list[ProviderJobRef] = []
        for i in range(80):
            refs.append(
                await binding.submit(cred, SubmitRequest("predict", {"input": f"x-{i}"}))
            )

        assert len(binding._inline_results) <= 64

        latest = refs[-1]
        assert latest.remote_id in binding._inline_results
        bundle = await binding.fetch_result(cred, latest)
        assert bundle.files
        assert latest.remote_id not in binding._inline_results
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_http_job_terminal_payloads_cache_is_bounded_and_evicts_on_fetch() -> None:
    manifest = _http_job_manifest()
    cred = ProviderCredential(manifest.id, CredentialScheme.BEARER, "tok")

    def handler(request: httpx.Request) -> httpx.Response:
        job_id = request.url.path.rsplit("/", 1)[-1]
        return httpx.Response(200, json={"status": "succeeded", "output": {"job": job_id}})

    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    try:
        binding = HttpJobBinding(manifest, client=client)
        refs = [ProviderJobRef(manifest.id, f"job-{i}", "predict") for i in range(80)]
        for ref in refs:
            await binding.status(cred, ref)

        assert len(binding._terminal_payloads) <= 64

        latest = refs[-1]
        bundle = await binding.fetch_result(cred, latest)
        assert bundle.files
        assert binding._result_key(cred, latest) not in binding._terminal_payloads
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_alignment_cache_uses_private_dir_and_offloads_deletes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert str(alignment_mod.CACHE_DIR) != "/tmp/waypoint_alignment_cache"
    monkeypatch.setattr(alignment_mod, "CACHE_DIR", tmp_path)

    cache_file = tmp_path / "entry.json"
    cache_file.write_text("{}", encoding="utf-8")

    to_thread_calls = 0
    original_to_thread = asyncio.to_thread

    async def tracking_to_thread(func, /, *args, **kwargs):
        nonlocal to_thread_calls
        to_thread_calls += 1
        return await original_to_thread(func, *args, **kwargs)

    monkeypatch.setattr(alignment_mod.asyncio, "to_thread", tracking_to_thread)

    res = await alignment_mod.clear_all_cache()
    assert res["deleted_count"] == 1
    assert not cache_file.exists()
    assert to_thread_calls >= 1


def test_annotation_fetch_archive_uses_hardened_curl_flags_and_rejects_http(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured_cmds: list[list[str]] = []

    def fake_run(cmd, **kwargs):
        captured_cmds.append(list(cmd))
        dest = Path(cmd[cmd.index("-o") + 1])
        dest.write_bytes(b"\x1f\x8bpayload")
        return subprocess.CompletedProcess(cmd, 0, "", "")

    monkeypatch.setattr(annotation_tools.subprocess, "run", fake_run)

    rejected = annotation_tools._fetch_archive(
        "http://insecure.example.org/tool.tar.gz",
        tmp_path / "bad.tar.gz",
        "0" * 64,
    )
    assert rejected["success"] is False
    assert captured_cmds == []

    expected_sha = hashlib.sha256(b"\x1f\x8bpayload").hexdigest()
    ok = annotation_tools._fetch_archive(
        "https://downloads.example.org/tool.tar.gz",
        tmp_path / "good.tar.gz",
        expected_sha,
    )
    assert ok["success"] is True
    assert len(captured_cmds) == 1
    cmd = captured_cmds[0]
    assert "-fSL" in cmd or ("-f" in cmd and "-L" in cmd)
    assert "--proto" in cmd and "=https" in cmd
    assert "--max-filesize" in cmd


def test_annotation_extract_directory_rejects_zip_path_traversal(tmp_path: Path) -> None:
    archive = tmp_path / "evil.zip"
    extract_dir = tmp_path / "dest"
    extract_dir.mkdir()
    escaped = tmp_path / "escaped.txt"
    with zipfile.ZipFile(archive, "w") as zf:
        zf.writestr("../escaped.txt", "pwned")
        zf.writestr("tool_dir/bin", "ok")

    result = annotation_tools._extract_directory(archive, "tool_dir", extract_dir)
    assert result["success"] is False
    assert not escaped.exists()


@pytest.mark.asyncio
async def test_ensure_tools_serializes_concurrent_invocations(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    active = 0
    max_active = 0
    entered = asyncio.Event()
    release = asyncio.Event()

    async def fake_locked(_data_dir):
        nonlocal active, max_active
        active += 1
        max_active = max(max_active, active)
        entered.set()
        await release.wait()
        active -= 1

    monkeypatch.setattr(annotation_tools, "_ensure_tools_locked", fake_locked)

    t1 = asyncio.create_task(annotation_tools.ensure_tools(tmp_path))
    await entered.wait()
    t2 = asyncio.create_task(annotation_tools.ensure_tools(tmp_path))
    await asyncio.sleep(0)
    assert active == 1

    release.set()
    await asyncio.gather(t1, t2)
    assert max_active == 1
