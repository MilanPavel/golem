"""docs/api/serve-v1.yaml, the serve API contract (ADR-064), is a sound OpenAPI document.

The docs job has no OpenAPI linter, so this parses the file and checks what a linter would
catch first: every `$ref` resolves, every operation has an `operationId` (unique) and a problem
response, the problem codes the document uses are in the enum, and the run states are the
ones ADR-064 names.
"""

from collections.abc import Iterator
from pathlib import Path
from typing import Any, cast

import pytest
import yaml

SPEC_PATH = Path(__file__).resolve().parents[3] / "docs" / "api" / "serve-v1.yaml"
METHODS = ("get", "put", "post", "delete", "options", "head", "patch", "trace")
STATES = {"submitted", "working", "input-required", "completed", "failed", "canceled"}
VERDICTS = {"approve", "edit", "reject"}
EVENTS = {"run.status", "step.started", "step.finished", "run.interrupt", "run.output", "run.error"}


@pytest.fixture(scope="module")
def spec() -> dict[str, Any]:
    loaded: Any = yaml.safe_load(SPEC_PATH.read_text(encoding="utf-8"))  # pyright: ignore[reportUnknownMemberType]
    assert isinstance(loaded, dict)
    return cast("dict[str, Any]", loaded)


def _walk(node: Any, path: str = "") -> Iterator[tuple[str, Any]]:
    yield path, node
    if isinstance(node, dict):
        for key, value in cast("dict[str, Any]", node).items():
            yield from _walk(value, f"{path}/{key}")
    elif isinstance(node, list):
        for index, value in enumerate(cast("list[Any]", node)):
            yield from _walk(value, f"{path}/{index}")


def _resolve(spec: dict[str, Any], ref: str) -> Any:
    assert ref.startswith("#/"), f"{ref}: only local references are allowed"
    node: Any = spec
    for part in ref[2:].split("/"):
        part = part.replace("~1", "/").replace("~0", "~")
        assert isinstance(node, dict) and part in node, f"{ref} does not resolve"
        node = cast("dict[str, Any]", node)[part]
    return node


def _operations(spec: dict[str, Any]) -> Iterator[tuple[str, str, dict[str, Any]]]:
    for path, item in spec["paths"].items():
        for method in METHODS:
            if method in item:
                yield path, method, item[method]


def test_it_is_openapi_3_1_and_says_it_is_planned(spec: dict[str, Any]) -> None:
    assert str(spec["openapi"]).startswith("3.1")
    assert "not implemented yet" in spec["info"]["description"].lower()


def test_every_ref_resolves(spec: dict[str, Any]) -> None:
    refs: list[str] = [
        str(cast("dict[str, Any]", node)["$ref"])
        for _, node in _walk(spec)
        if isinstance(node, dict) and "$ref" in node
    ]
    assert refs
    for ref in refs:
        _resolve(spec, ref)


def test_every_operation_has_a_unique_id_and_a_problem_response(spec: dict[str, Any]) -> None:
    ids: list[str] = []
    for path, method, operation in _operations(spec):
        where = f"{method.upper()} {path}"
        assert operation.get("operationId"), f"{where} has no operationId"
        ids.append(operation["operationId"])
        # A probe has no key and no client error to make; it answers 503 as a problem instead.
        wanted = ("5",) if "health" in operation.get("tags", []) else ("4",)
        problems: list[str] = []
        for code, response in operation["responses"].items():
            if str(code).startswith(wanted):
                if "$ref" in response:
                    response = _resolve(spec, response["$ref"])
                if "application/problem+json" in response.get("content", {}):
                    problems.append(str(code))
        assert problems, f"{where} has no problem+json response"
    assert len(ids) == len(set(ids))


def test_every_secured_operation_can_answer_401(spec: dict[str, Any]) -> None:
    for path, method, operation in _operations(spec):
        if operation.get("security") == []:
            continue
        assert "401" in operation["responses"], f"{method.upper()} {path} has no 401"


def test_the_problem_codes_in_examples_are_in_the_enum(spec: dict[str, Any]) -> None:
    codes = set(spec["components"]["schemas"]["ProblemCode"]["enum"])
    assert len(codes) == len(spec["components"]["schemas"]["ProblemCode"]["enum"])
    for _, node in _walk(spec["components"]["responses"]):
        if isinstance(node, dict) and "request_id" in node and "code" in node:
            assert node["code"] in codes


def test_run_states_events_and_verdicts_are_the_ones_in_the_adr(spec: dict[str, Any]) -> None:
    schemas = spec["components"]["schemas"]
    assert set(schemas["RunStatus"]["enum"]) == STATES
    assert set(schemas["ResumeAnswer"]["properties"]["verdict"]["enum"]) == VERDICTS
    assert set(schemas["RunEvent"]["properties"]["event"]["enum"]) == EVENTS


def test_the_calls_of_the_contract_exist(spec: dict[str, Any]) -> None:
    have = {f"{method.upper()} {path}" for path, method, _ in _operations(spec)}
    assert have == {
        "POST /v1/workflows/{name}/runs",
        "GET /v1/runs",
        "GET /v1/runs/{id}",
        "GET /v1/runs/{id}/events",
        "POST /v1/runs/{id}/cancel",
        "POST /v1/runs/{id}/resume",
        "POST /v1/chat/completions",
        "GET /v1/models",
        "DELETE /v1/users/{user}",
        "GET /healthz",
        "GET /readyz",
    }
