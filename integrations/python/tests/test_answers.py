"""Whole answers on the Host: compile calls, diffs, and the stream that hands out both.

The TypeScript SDK (`test/answers.test.ts`) asserts the same rules.
"""

import asyncio
import dataclasses
import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_contracts.contracts import (
    AnswerAction,
    AnswerCompileRequest,
    SurfaceArtifact,
    SurfaceUpdate,
)
import littlepress_integrations
from littlepress_integrations import (
    AnswerStream,
    CloudAnswerCompiler,
    answer_host_section,
    answer_system_prompt,
)
from littlepress_integrations.answers import diff_artifacts
from littlepress_integrations.cloud import CloudHttpError, CloudProtocolError

from _helpers import FakeResponse, FakeTransport, artifact as widget_artifact

CATALOG = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json"


def answer(
    revision: int, text: str, state: str = "streaming", *, surface: str = "ans_1"
) -> SurfaceArtifact:
    block: dict[str, Any] = {
        "id": "b1",
        "component": "LPRichText_Default",
        "role": "body",
        "content": [{"text": text}],
    }
    if state == "streaming":
        block["streaming"] = True
    return SurfaceArtifact.model_validate(
        {
            "contract_version": "1.0",
            "artifact_id": f"answer.{revision}",
            "request_id": f"ans_1.r{revision}",
            "run_id": f"compile.{revision}",
            "surface_id": surface,
            "revision": revision,
            "protocol": dataclasses.asdict(widget_artifact().protocol),
            "catalog": {"id": CATALOG, "version": "1.0.0"},
            "messages": [
                {
                    "version": "v1.0",
                    "createSurface": {
                        "surfaceId": surface,
                        "catalogId": CATALOG,
                        "components": [
                            {
                                "id": "root",
                                "component": "LPStack_Default",
                                "axis": "vertical",
                                "gap": "md",
                                "align": "stretch",
                                "justify": "start",
                                "wrap": False,
                                "children": ["b1"],
                            },
                            block,
                        ],
                        "dataModel": {"runtimeState": {"answerState": state}},
                    },
                }
            ],
            "source": {"id": "littlepress.answer-compiler", "version": "0.1"},
            "authoring": {"id": "littlepress.answer-markdown", "version": "0.1"},
        }
    )


def compile_request(revision: int = 1, **changes: Any) -> AnswerCompileRequest:
    return AnswerCompileRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": f"ans_1.r{revision}",
            "surface_id": "ans_1",
            "revision": revision,
            "answer": "Step one",
            "done": False,
            "locale": "en",
            **changes,
        }
    )


def json_response(payload: object, status_code: int = 200) -> FakeResponse:
    return FakeResponse(
        [json.dumps(payload, ensure_ascii=False).encode()],
        status_code=status_code,
        headers={"Content-Type": "application/json"},
    )


def test_a_compile_posts_the_request_and_checks_the_artifact_belongs_to_it() -> None:
    transport = FakeTransport(
        json_response(answer(1, "Step one").model_dump(mode="json", exclude_none=True))
    )
    compiler = CloudAnswerCompiler(
        base_url="https://cloud.example.test", api_token="token_1", transport=transport
    )
    result = asyncio.run(compiler.compile(compile_request()))
    assert result.revision == 1
    sent = transport.requests[0]
    assert sent.method == "POST" and sent.url == "https://cloud.example.test/v1/answers/compile"
    assert sent.headers["Authorization"] == "Bearer token_1"
    assert json.loads(sent.body)["answer"] == "Step one"

    wrong = FakeTransport(
        json_response(answer(2, "Step one").model_dump(mode="json", exclude_none=True))
    )
    with pytest.raises(CloudProtocolError, match="correlation"):
        asyncio.run(
            CloudAnswerCompiler(base_url="https://cloud.example.test", transport=wrong).compile(
                compile_request()
            )
        )

    refused = FakeTransport(
        json_response(
            {
                "error": {
                    "code": "invalid_request",
                    "message": "answer exceeds 200 KiB",
                    "retryable": False,
                }
            },
            422,
        )
    )
    with pytest.raises(CloudHttpError) as error:
        asyncio.run(
            CloudAnswerCompiler(base_url="https://cloud.example.test", transport=refused).compile(
                compile_request()
            )
        )
    assert error.value.status == 422 and "200 KiB" in str(error.value)


def test_diffs_carry_only_what_changed_and_nothing_when_nothing_did() -> None:
    assert diff_artifacts(answer(1, "Step"), answer(2, "Step")) is None
    update = diff_artifacts(answer(1, "Step"), answer(2, "Step one"))
    assert isinstance(update, SurfaceUpdate)
    assert (update.base_revision, update.revision) == (1, 2)
    assert [next(key for key in message if key != "version") for message in update.messages] == [
        "updateComponents"
    ]
    done = diff_artifacts(answer(2, "Step one"), answer(3, "Step one", "done"))
    assert isinstance(done, SurfaceUpdate)
    writes = [
        message["updateDataModel"] for message in done.messages if "updateDataModel" in message
    ]
    assert writes == [{"surfaceId": "ans_1", "path": "/runtimeState/answerState", "value": "done"}]
    assert diff_artifacts(answer(3, "x"), answer(4, "x", surface="other")) == "snapshot"


class FakeCompiler:
    def __init__(self) -> None:
        self.sent: list[AnswerCompileRequest] = []
        self.replies: list[asyncio.Future[SurfaceArtifact]] = []

    async def compile(self, request: AnswerCompileRequest) -> SurfaceArtifact:
        self.sent.append(request)
        reply: asyncio.Future[SurfaceArtifact] = asyncio.get_running_loop().create_future()
        self.replies.append(reply)
        return await reply


async def settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


def test_one_compile_is_in_flight_and_updates_build_on_what_was_handed_out() -> None:
    async def scenario() -> None:
        compiler = FakeCompiler()
        stream = AnswerStream(compiler=compiler, surface_id="ans_1", locale="en", min_interval=0)
        snapshots: list[SurfaceArtifact] = []
        updates: list[SurfaceUpdate] = []
        stream.on_snapshot(snapshots.append)
        stream.on_update(updates.append)

        stream.append("St")
        await settle()
        stream.append("ep ")
        stream.append("one")
        await settle()
        assert len(compiler.sent) == 1, "a second compile waits for the first"
        compiler.replies[0].set_result(answer(1, "St"))
        await settle()
        assert len(snapshots) == 1
        assert len(compiler.sent) == 2
        assert compiler.sent[1].answer == "Step one", "only the newest text is sent"
        compiler.replies[1].set_result(answer(2, "St"))
        await settle()
        assert updates == [], "an unchanged result sends nothing"
        stream.append(".")
        await settle()
        compiler.replies[2].set_result(answer(3, "Step one."))
        await settle()
        assert len(updates) == 1
        assert (
            updates[0].base_revision == 1
        ), "the base is the last artifact handed out, not revision 2"

        finished = asyncio.ensure_future(stream.finish())
        await settle()
        assert compiler.sent[-1].done is True
        compiler.replies[-1].set_result(answer(4, "Step one.", "done"))
        assert (await finished).revision == 4
        stream.resync()
        assert snapshots[-1].revision == 4
        stream.cancel()
        stream.append("later text")
        await settle()
        assert len(compiler.sent) == 4, "nothing is sent after cancel"

    asyncio.run(scenario())


def test_a_failed_compile_is_skipped_while_streaming_but_finish_reports_it() -> None:
    async def scenario() -> None:
        compiler = FakeCompiler()
        stream = AnswerStream(compiler=compiler, surface_id="ans_1", locale="en", min_interval=0)
        snapshots: list[SurfaceArtifact] = []
        stream.on_snapshot(snapshots.append)
        stream.append("Step")
        await settle()
        compiler.replies[0].set_exception(CloudProtocolError("lost"))
        await settle()
        stream.append(" one")
        await settle()
        compiler.replies[1].set_result(answer(2, "Step one"))
        await settle()
        assert [snapshot.revision for snapshot in snapshots] == [2]
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        compiler.replies[2].set_exception(CloudProtocolError("down"))
        with pytest.raises(CloudProtocolError, match="down"):
            await finished

    asyncio.run(scenario())


def test_the_widget_joins_only_the_final_compile() -> None:
    async def scenario() -> None:
        compiler = FakeCompiler()
        widget = widget_artifact()
        stream = AnswerStream(
            compiler=compiler,
            surface_id="ans_1",
            locale="en",
            widget=widget,
            min_interval=0,
        )
        stream.append("Start with these options.")
        await settle()
        assert compiler.sent[0].widget is None
        compiler.replies[0].set_result(answer(1, "Start with these options."))
        await settle()
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        final = compiler.sent[-1]
        assert final.done and final.widget is not None and final.widget.run_id == widget.run_id
        compiler.replies[-1].set_result(answer(2, "Start with these options.", "done"))
        await finished

    asyncio.run(scenario())


def _create(artifact: SurfaceArtifact) -> dict[str, Any]:
    create = artifact.messages[0]["createSurface"]
    assert isinstance(create, dict)
    return create


def _with_create(artifact: SurfaceArtifact, revision: int, change: Any) -> SurfaceArtifact:
    payload = artifact.model_dump(mode="json", exclude_none=True)
    payload["revision"] = revision
    change(payload["messages"][0]["createSurface"])
    return SurfaceArtifact.model_validate(payload)


def test_a_field_that_becomes_null_is_written_with_its_parent() -> None:
    def data(create: dict[str, Any]) -> None:
        create["dataModel"]["data"] = {"choice": "A", "title": "Available"}

    previous = _with_create(answer(1, "Step one", "done"), 1, data)
    cleared = _with_create(
        previous, 2, lambda create: create["dataModel"]["data"].update(choice=None)
    )
    update = diff_artifacts(previous, cleared)
    assert isinstance(update, SurfaceUpdate)
    assert [message["updateDataModel"] for message in update.messages] == [
        {"surfaceId": "ans_1", "path": "/data", "value": {"choice": None, "title": "Available"}}
    ]
    # At the root that would be a write of the whole model, which a done answer refuses.
    root_null = _with_create(previous, 2, lambda create: create["dataModel"].update(data=None))
    assert diff_artifacts(previous, root_null) == "snapshot"
    # JSON true is not 1.
    flagged = _with_create(
        previous, 2, lambda create: create["dataModel"]["data"].update(choice=True)
    )
    one = _with_create(previous, 3, lambda create: create["dataModel"]["data"].update(choice=1))
    assert isinstance(diff_artifacts(flagged, one), SurfaceUpdate)


def test_a_change_of_renderer_hints_is_sent_as_a_snapshot() -> None:
    def hints(mode: str) -> Any:
        return lambda create: create.update(
            metadata={"extensions": {"littlepress": {"mode": mode}}}
        )

    assert (
        diff_artifacts(
            _with_create(answer(1, "x"), 1, hints("light")),
            _with_create(answer(1, "x"), 2, hints("dark")),
        )
        == "snapshot"
    )


def test_the_default_request_id_fits_the_longest_valid_surface_id() -> None:
    async def scenario() -> None:
        surface = "s" * 160
        compiler = FakeCompiler()
        stream = AnswerStream(compiler=compiler, surface_id=surface, locale="en-US", min_interval=0)
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        assert len(compiler.sent[0].request_id) == 160 and compiler.sent[0].request_id.endswith(
            ".r1"
        )
        stream.cancel()
        with pytest.raises(RuntimeError):
            await finished

    asyncio.run(scenario())


def test_the_authoring_guide_is_read_over_get_and_checked() -> None:
    guide = "# Writing the answer in LP-MDX\n"
    transport = FakeTransport(json_response({"format": "lp-mdx", "guide": guide, "sha256": "x"}))
    compiler = CloudAnswerCompiler(
        base_url="https://cloud.example.test", api_token="token_1", transport=transport
    )
    assert asyncio.run(compiler.get_authoring_guide()) == guide
    sent = transport.requests[0]
    assert sent.method == "GET" and sent.body == b""
    assert sent.url == "https://cloud.example.test/v1/answers/authoring-guide"
    assert sent.headers["Authorization"] == "Bearer token_1"
    for body in ({"format": "markdown", "guide": guide}, {"format": "lp-mdx", "guide": ""}, ["no"]):
        broken = CloudAnswerCompiler(
            base_url="https://cloud.example.test", transport=FakeTransport(json_response(body))
        )
        with pytest.raises(CloudProtocolError):
            asyncio.run(broken.get_authoring_guide())
    refused = FakeTransport(
        json_response({"error": {"code": "unauthorized", "message": "no", "retryable": False}}, 401)
    )
    with pytest.raises(CloudHttpError) as error:
        asyncio.run(
            CloudAnswerCompiler(
                base_url="https://cloud.example.test", transport=refused
            ).get_authoring_guide()
        )
    assert error.value.status == 401


HOST_SECTION = json.loads(
    (
        Path(__file__).resolve().parents[2] / "typescript/test/fixtures/answer-host-section.json"
    ).read_text(encoding="utf-8")
)


@pytest.mark.parametrize("case", HOST_SECTION["cases"], ids=lambda case: str(case["name"]))
def test_the_hosts_section_is_the_same_text_the_typescript_sdk_writes(case: dict[str, Any]) -> None:
    assert answer_host_section(**case["input"]) == case["expected"]


@pytest.mark.parametrize("exports", HOST_SECTION["invalid_exports"], ids=repr)
def test_an_export_path_the_compile_would_refuse_fails_in_the_hosts_section(
    exports: list[str],
) -> None:
    with pytest.raises(ValueError, match="exports"):
        answer_host_section(exports=exports)
    with pytest.raises(ValueError):  # the compile request refuses the same paths
        compile_request(exports=exports)


def test_export_paths_take_what_the_compile_takes() -> None:
    longest = "/data/" + "é" * 506
    section = answer_host_section(exports=(longest, "/data/a~0b~1c"))
    assert f"- `{longest}`" in section and "- `/data/a~0b~1c`" in section
    assert compile_request(exports=[longest, "/data/a~0b~1c"]).exports is not None
    with pytest.raises(ValueError, match="not one path"):
        answer_host_section(exports="/data/points")


def test_the_system_prompt_is_the_guide_then_the_hosts_section() -> None:
    case = HOST_SECTION["cases"][1]
    actions = [AnswerAction.model_validate(action) for action in case["input"]["actions"]]
    inputs = {**case["input"], "actions": actions}
    assert answer_system_prompt("# Guide\n\n", **inputs) == f"# Guide\n\n{case['expected']}"
    # Only the shape of the data reaches the prompt, never a value.
    assert "Zürich" not in case["expected"] and "120" not in case["expected"]


def test_the_package_exports_the_stream_not_the_diff_behind_it() -> None:
    assert "AnswerStream" in littlepress_integrations.__all__
    assert "diff_artifacts" not in littlepress_integrations.__all__
    assert not hasattr(littlepress_integrations, "diff_artifacts")


def test_a_widget_refreshed_after_the_answer_is_handed_out_as_an_update_of_its_data() -> None:
    async def scenario() -> None:
        widget = widget_artifact()
        final = _with_create(
            answer(2, "Start with these options.", "done"),
            2,
            lambda create: create["dataModel"].update(data={"title": "Available"}),
        )
        compiler = FakeCompiler()
        stream = AnswerStream(
            compiler=compiler, surface_id="ans_1", locale="en", widget=widget, min_interval=0
        )
        updates: list[SurfaceUpdate] = []
        stream.on_update(updates.append)
        with pytest.raises(RuntimeError, match="finished answer"):
            stream.refresh_widget(widget)
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        compiler.replies[-1].set_result(final)
        done = await finished

        payload = widget.model_dump(mode="json", exclude_none=True)
        payload["revision"] = 1
        payload["messages"][0]["createSurface"]["dataModel"]["data"] = {"title": "Two left"}
        refreshed = SurfaceArtifact.model_validate(payload)
        update = stream.refresh_widget(refreshed)
        assert update is not None and updates == [update]
        assert update.base_revision == done.revision and update.revision == done.revision + 1
        assert all(
            message["updateDataModel"]["path"].startswith("/data") for message in update.messages
        )
        assert stream.refresh_widget(refreshed) is None, "the same data again sends nothing"
        other = json.loads(json.dumps(payload))
        other["surface_id"] = other["messages"][0]["createSurface"]["surfaceId"] = "another_widget"
        with pytest.raises(RuntimeError, match="Widget this answer"):
            stream.refresh_widget(SurfaceArtifact.model_validate(other))

    asyncio.run(scenario())


def test_a_refresh_folds_by_the_renderers_pointer_rules_and_counts_only_a_newer_one_of_the_same_widget() -> (
    None
):
    async def scenario() -> None:
        base = widget_artifact().model_dump(mode="json", exclude_none=True)
        base["messages"][0]["createSurface"]["dataModel"]["data"] = {"rows": [{"title": "Old"}]}
        widget = SurfaceArtifact.model_validate(base)
        final = _with_create(
            answer(1, "Start with these options.", "done"),
            1,
            lambda create: create["dataModel"].update(data={"rows": [{"title": "Old"}]}),
        )
        compiler = FakeCompiler()
        stream = AnswerStream(
            compiler=compiler, surface_id="ans_1", locale="en", widget=widget, min_interval=0
        )
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        compiler.replies[-1].set_result(final)
        await finished

        def refreshed(revision: int, *writes: tuple[str, Any]) -> SurfaceArtifact:
            payload = json.loads(json.dumps(base))
            payload["revision"] = revision
            for path, value in writes:
                payload["messages"].append(
                    {
                        "version": "v1.0",
                        "updateDataModel": {
                            "surfaceId": base["surface_id"],
                            "path": path,
                            "value": value,
                        },
                    }
                )
            return SurfaceArtifact.model_validate(payload)

        update = stream.refresh_widget(
            refreshed(1, ("/data/rows/-", {"title": "New"}), ("/data/picks/0/title", "First"))
        )
        assert update is not None
        written = {
            message["updateDataModel"]["path"]: message["updateDataModel"]["value"]
            for message in update.messages
        }
        assert written == {
            "/data/rows": [{"title": "Old"}, {"title": "New"}],
            "/data/picks": [{"title": "First"}],
        }
        assert stream.refresh_widget(refreshed(1, ("/data/rows", []))) is None
        assert stream.refresh_widget(refreshed(0)) is None
        other = json.loads(json.dumps(base))
        other.update(run_id="run.other", request_id="req.other", revision=2)
        with pytest.raises(RuntimeError, match="Widget this answer"):
            stream.refresh_widget(SurfaceArtifact.model_validate(other))

    asyncio.run(scenario())


def test_a_widget_whose_data_becomes_null_keeps_a_null_not_a_missing_key() -> None:
    async def scenario() -> None:
        base = widget_artifact().model_dump(mode="json", exclude_none=True)
        widget = SurfaceArtifact.model_validate(base)
        final = _with_create(
            answer(1, "Start with these options.", "done"),
            1,
            lambda create: create["dataModel"].update(data={"title": "Available"}),
        )
        compiler = FakeCompiler()
        stream = AnswerStream(
            compiler=compiler, surface_id="ans_1", locale="en", widget=widget, min_interval=0
        )
        snapshots: list[SurfaceArtifact] = []
        stream.on_snapshot(snapshots.append)
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        compiler.replies[-1].set_result(final)
        await finished
        payload = json.loads(json.dumps(base))
        payload["revision"] = 1
        payload["messages"][0]["createSurface"]["dataModel"]["data"] = None
        # A root field that becomes null cannot be an update (a null write deletes): a snapshot.
        assert stream.refresh_widget(SurfaceArtifact.model_validate(payload)) is None
        model = snapshots[-1].messages[0]["createSurface"]["dataModel"]
        assert "data" in model and model["data"] is None

    asyncio.run(scenario())


def _widget_with(data: Any, revision: int) -> SurfaceArtifact:
    payload = widget_artifact().model_dump(mode="json", exclude_none=True)
    payload["revision"] = revision
    model = payload["messages"][0]["createSurface"]["dataModel"]
    if data is None:
        model.pop("data", None)
    else:
        model["data"] = data
    return SurfaceArtifact.model_validate(payload)


async def _finished_lpmdx_stream() -> tuple[AnswerStream, SurfaceArtifact, FakeCompiler]:
    """An LP-MDX answer whose checkbox keeps `/data/agree`, with the Widget's `/data/title` beside it."""
    compiler = FakeCompiler()
    stream = AnswerStream(
        compiler=compiler,
        surface_id="ans_1",
        locale="en-US",
        widget=widget_artifact(),
        format="lp-mdx",
        data={"agree": False},
        min_interval=0,
    )
    final = _with_create(
        answer(1, "Agree first.", "done"),
        1,
        lambda create: create["dataModel"].update(data={"agree": False, "title": "Available"}),
    )
    finished = asyncio.ensure_future(stream.finish())
    await settle()
    compiler.replies[-1].set_result(final)
    return stream, await finished, compiler


def test_an_lpmdx_stream_sends_its_exports_with_every_compile() -> None:
    async def scenario() -> None:
        compiler = FakeCompiler()
        stream = AnswerStream(
            compiler=compiler,
            surface_id="ans_1",
            locale="en-US",
            format="lp-mdx",
            data={"points": [], "table": {"rows": []}},
            exports=("/data/points", "/data/table/rows"),
            min_interval=0,
        )
        stream.append("Here.")
        await settle()
        compiler.replies[0].set_result(answer(1, "Here."))
        await settle()
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        compiler.replies[-1].set_result(answer(2, "Here.", "done"))
        await finished
        assert len(compiler.sent) == 2
        assert all(sent.exports == ["/data/points", "/data/table/rows"] for sent in compiler.sent)
        body = json.loads(compiler.sent[0].model_dump_json(exclude_none=True))
        assert body["exports"] == ["/data/points", "/data/table/rows"]

    asyncio.run(scenario())


def test_a_widget_refresh_changes_only_the_widgets_keys_and_keeps_the_answers_own_data() -> None:
    async def scenario() -> None:
        stream, done, compiler = await _finished_lpmdx_stream()
        sent = compiler.sent[0]
        assert sent.format == "lp-mdx" and sent.data == {"agree": False} and sent.widget is not None
        update = stream.refresh_widget(_widget_with({"title": "Two left"}, 1))
        assert update is not None
        assert [message["updateDataModel"] for message in update.messages] == [
            {"surfaceId": "ans_1", "path": "/data/title", "value": "Two left"}
        ]
        stream.resync()
        snapshots: list[SurfaceArtifact] = []
        stream.on_snapshot(snapshots.append)
        stream.resync()
        model = snapshots[-1].messages[0]["createSurface"]["dataModel"]
        assert model["data"] == {"agree": False, "title": "Two left"}
        # A Widget that drops its data leaves the answer's keys where they are.
        emptied = stream.refresh_widget(_widget_with(None, 2))
        assert emptied is not None
        assert [message["updateDataModel"] for message in emptied.messages] == [
            {"surfaceId": "ans_1", "path": "/data/title", "value": None}
        ]
        assert done.revision == 1

    asyncio.run(scenario())


def test_a_widget_refresh_that_would_replace_the_answers_data_is_refused() -> None:
    async def scenario() -> None:
        stream, _, _ = await _finished_lpmdx_stream()
        with pytest.raises(RuntimeError, match="/data/agree"):
            stream.refresh_widget(_widget_with({"title": "x", "agree": True}, 1))
        with pytest.raises(RuntimeError, match="replace the answer"):
            stream.refresh_widget(_widget_with(["not", "an", "object"], 1))
        # Nothing changed, so the same revision with fitting data still goes through.
        update = stream.refresh_widget(_widget_with({"title": "Fine"}, 1))
        assert update is not None and update.messages[0]["updateDataModel"]["path"] == "/data/title"

    asyncio.run(scenario())


def test_a_markdown_stream_sends_no_lpmdx_fields() -> None:
    async def scenario() -> None:
        compiler = FakeCompiler()
        stream = AnswerStream(compiler=compiler, surface_id="ans_1", locale="en-US", min_interval=0)
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        body = compiler.sent[0].model_dump(mode="json", exclude_none=True)
        assert body["format"] == "markdown" and "actions" not in body and "data" not in body
        assert "exports" not in body
        stream.cancel()
        with pytest.raises(RuntimeError):
            await finished

    asyncio.run(scenario())


def _with_script_block(artifact: SurfaceArtifact, program: bytes) -> SurfaceArtifact:
    """``artifact`` with an LP-MDX script block after its text, and that block's program."""
    import base64
    import hashlib

    digest = hashlib.sha256(program).hexdigest()
    key = f"answer-script-{digest[:32]}.js"
    payload = artifact.model_dump(mode="json", exclude_none=True)
    create = payload["messages"][0]["createSurface"]
    create["components"][0]["children"].append("b2")
    create["components"].append(
        {
            "id": "b2",
            "component": "LPAegisBlock_Default",
            "fallback": {"strategy": "replace_with_text", "text": "A counter."},
            "artifact": {
                "schema_version": "1.0",
                "artifact_id": key[:-3],
                "artifact_revision": 1,
                "bridge_version": 1,
                "runtime": {
                    "id": "aegis-quickjs-ui",
                    "version": "2.0.0",
                    "manifest_sha256": "a" * 64,
                },
                "source": {
                    "asset_key": key,
                    "media_type": "text/javascript",
                    "size_bytes": len(program),
                    "sha256": digest,
                },
                "dependencies": [],
                "inputs": {},
                "outputs": {},
                "required_actions": [],
                "client_effects": [],
                "fallback": {"text": "A counter."},
            },
        }
    )
    payload["scripts"] = [
        {
            "asset_key": key,
            "media_type": "text/javascript",
            "size_bytes": len(program),
            "sha256": digest,
            "content_base64": base64.b64encode(program).decode(),
        }
    ]
    return SurfaceArtifact.model_validate(payload)


class _Host:
    """Stores every program it is handed and checks each update only needs stored ones."""

    def __init__(self) -> None:
        self.stored: dict[str, bytes] = {}
        self.frames: list[tuple[str, Any]] = []

    def snapshot(self, artifact: SurfaceArtifact) -> None:
        import base64

        for script in artifact.scripts or []:
            self.stored[script.asset_key] = base64.b64decode(script.content_base64)
        self._check(_create(artifact)["components"])
        self.frames.append(("snapshot", artifact))

    def update(self, update: SurfaceUpdate) -> None:
        components = [
            component
            for message in update.messages
            for component in message.get("updateComponents", {}).get("components", [])
        ]
        self._check(components)
        self.frames.append(("update", update))

    def _check(self, components: list[dict[str, Any]]) -> None:
        for component in components:
            if component["component"] == "LPAegisBlock_Default":
                assert (
                    component["artifact"]["source"]["asset_key"] in self.stored
                ), "a block came before its program"


@pytest.mark.parametrize("block_at", ["streaming", "done"])
def test_a_script_block_reaches_the_host_together_with_its_program(block_at: str) -> None:
    async def scenario() -> None:
        compiler = FakeCompiler()
        stream = AnswerStream(
            compiler=compiler, surface_id="ans_1", locale="en", min_interval=0, format="lp-mdx"
        )
        host = _Host()
        stream.on_snapshot(host.snapshot)
        stream.on_update(host.update)
        stream.append("Here is a counter.")
        await settle()
        compiler.replies[0].set_result(answer(1, "Here is a counter."))
        await settle()
        if block_at == "streaming":
            stream.append(" <script-block>…</script-block>")
            await settle()
            compiler.replies[1].set_result(
                _with_script_block(answer(2, "Here is a counter."), b";count();")
            )
            await settle()
        finished = asyncio.ensure_future(stream.finish())
        await settle()
        final = _with_script_block(
            answer(len(compiler.sent), "Here is a counter.", "done"), b";count();"
        )
        compiler.replies[-1].set_result(final)
        assert (await finished).scripts == final.scripts
        kinds = [kind for kind, _ in host.frames]
        # The frame that brings the block is a snapshot carrying the program; anything after it
        # that needs no new program is an ordinary update.
        assert kinds == (
            ["snapshot", "snapshot", "update"]
            if block_at == "streaming"
            else ["snapshot", "snapshot"]
        )
        assert list(host.stored.values()) == [b";count();"]
        last = host.frames[-1][1]
        if block_at == "done":
            assert _create(last)["dataModel"]["runtimeState"]["answerState"] == "done"
        stream.resync()
        assert host.frames[-1][0] == "snapshot" and host.frames[-1][1].scripts == final.scripts

    asyncio.run(scenario())


def _paced_stream(now: list[float]) -> tuple[AnswerStream, FakeCompiler, list[float]]:
    compiler = FakeCompiler()
    stream = AnswerStream(
        compiler=compiler,
        surface_id="ans_1",
        locale="en",
        min_interval=0.15,
        clock=lambda: now[0],
    )
    waits: list[float] = []
    send_after = stream._send_after

    async def recording(wait: float) -> None:
        waits.append(wait)
        now[0] += wait
        await send_after(0)

    stream._send_after = recording  # type: ignore[method-assign]
    return stream, compiler, waits


def test_a_slow_compile_spaces_out_the_next_one() -> None:
    async def scenario() -> None:
        now = [0.0]
        stream, compiler, waits = _paced_stream(now)
        stream.append("One")
        await settle()
        now[0] = 0.8  # this compile took 0.8 s
        stream.append(" two")
        compiler.replies[0].set_result(answer(1, "One"))
        await settle()
        # Started at 0, took 0.8 s: the next starts at 2 x 0.8 = 1.6 s, 0.8 s from now, not 0.15 s after the start.
        assert waits == [0.0, pytest.approx(0.8)]
        now[0] = 1.7
        compiler.replies[1].set_result(answer(2, "One two"))  # this one took 0.1 s
        await settle()
        stream.append(" three")
        await settle()
        # A fast compile brings back a short gap: 1.6 + 0.2 is still ahead, 0.1 s from now.
        assert waits[-1] == pytest.approx(0.1)
        stream.cancel()

    asyncio.run(scenario())


def test_the_pace_never_waits_more_than_two_seconds_after_a_compile_starts() -> None:
    async def scenario() -> None:
        now = [0.0]
        stream, compiler, waits = _paced_stream(now)
        stream.append("One")
        await settle()
        now[0] = 1.5  # 2 x 1.5 s would be 3 s; the gap stops at 2 s
        stream.append(" two")
        compiler.replies[0].set_result(answer(1, "One"))
        await settle()
        assert waits == [0.0, pytest.approx(0.5)]
        stream.cancel()

    asyncio.run(scenario())


def test_a_failed_compile_does_not_slow_the_pace() -> None:
    async def scenario() -> None:
        now = [0.0]
        stream, compiler, waits = _paced_stream(now)
        stream.append("One")
        await settle()
        now[0] = 1.5  # this compile timed out after 1.5 s
        stream.append(" two")
        compiler.replies[0].set_exception(RuntimeError("timed out"))
        await settle()
        # The failure says nothing about the next compile: the gap is min_interval, already past.
        assert waits == [0.0, 0.0]
        stream.cancel()

    asyncio.run(scenario())


def test_finish_does_not_wait_out_the_pace() -> None:
    async def scenario() -> None:
        now = [0.0]
        compiler = FakeCompiler()
        stream = AnswerStream(
            compiler=compiler,
            surface_id="ans_1",
            locale="en",
            min_interval=0.15,
            clock=lambda: now[0],
        )
        stream.append("One")
        await settle()
        now[0] = 0.8  # this compile took 0.8 s, so the next one waits 0.8 s
        stream.append(" two")
        compiler.replies[0].set_result(answer(1, "One"))
        await settle()
        assert len(compiler.sent) == 1
        finishing = asyncio.create_task(stream.finish())
        await settle()
        # Nothing is being compiled, so the final compile starts at once with all the text.
        assert len(compiler.sent) == 2
        assert compiler.sent[1].done and compiler.sent[1].answer == "One two"
        compiler.replies[1].set_result(answer(2, "One two"))
        assert (await finishing).revision == 2
        await asyncio.sleep(0.9)
        assert len(compiler.sent) == 2  # the retired wait sends nothing

    asyncio.run(scenario())


def test_finish_right_after_append_does_not_wait_out_the_pace() -> None:
    async def scenario() -> None:
        now = [0.0]
        compiler = FakeCompiler()
        stream = AnswerStream(
            compiler=compiler,
            surface_id="ans_1",
            locale="en",
            min_interval=0.15,
            clock=lambda: now[0],
        )
        stream.append("One")
        await settle()
        now[0] = 0.8  # this compile took 0.8 s, so the next one would wait 0.8 s
        compiler.replies[0].set_result(answer(1, "One"))
        await settle()
        # Both calls in one go: the waiting compile has not run yet when finish() arrives.
        stream.append(" two")
        finishing = asyncio.create_task(stream.finish())
        await settle()
        assert len(compiler.sent) == 2
        assert compiler.sent[1].done and compiler.sent[1].answer == "One two"
        compiler.replies[1].set_result(answer(2, "One two"))
        assert (await finishing).revision == 2

    asyncio.run(scenario())
