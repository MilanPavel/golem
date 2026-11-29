"""Step 21.16: ``golem serve measure`` runs the app's Measure sets with the fake model."""

from __future__ import annotations

import json
import tempfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fakes import ToolCallingChatModel

from golem.config import load_settings
from golem.models.router import ModelRouter
from golem.paths import resolve_paths
from golem.serve_check import check_app
from golem.serve_measure import Options, load_set, load_sets, run_measure

AGENT = "---\ndescription: Coaches.\nmodel: cheapest\ntools: read_file\n---\nYou coach.\n"
FLOW = """from golem.workflow import workflow


@workflow(inputs={"n": int})
async def double(run, n: int = 1):
    await run.output(f"twice is {n * 2}", title="Answer")
    return {"answer": n * 2}
"""
GOOD = """
pass_mark = 0.5

[[case]]
name = "greets"
agent = "coach"
ask = "Hi"
contains = ["go for a run"]
"""
gate_home: Path = Path("/unset")
SECOND = '\n[[case]]\nname = "swims"\nagent = "coach"\nask = "Hi"\ncontains = ["swim"]\n'


@pytest.fixture(autouse=True)
def _env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[None]:
    global gate_home
    gate_home = Path(tempfile.mkdtemp(prefix="gm-"))
    for name in ("GOLEM_MODE", "GOLEM_RUN", "GOLEM_APP_KEY"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("GOLEM_SECRETS_DIR", str(tmp_path / "no-secrets"))
    monkeypatch.setenv("OPENAI_API_KEY", "sk-test")
    monkeypatch.setenv("GOLEM_HOME", str(tmp_path / "live"))
    monkeypatch.setenv("GOLEM_APP", str(tmp_path / "app"))
    yield


def app(tmp_path: Path, sets: dict[str, str]) -> Path:
    root = tmp_path / "app"
    for folder in ("agents", "workflows", "measure"):
        (root / folder).mkdir(parents=True, exist_ok=True)
    (root / "config.toml").write_text('default_model = "openai/gpt-x"\n', encoding="utf-8")
    (root / "agents" / "coach.md").write_text(AGENT, encoding="utf-8")
    (root / "workflows" / "double.py").write_text(FLOW, encoding="utf-8")
    for name, text in sets.items():
        (root / "measure" / f"{name}.toml").write_text(text, encoding="utf-8")
    return root


def run(
    tmp_path: Path, model: ToolCallingChatModel | None = None, **options: Any
) -> tuple[int, dict[str, Any]]:
    lines: list[str] = []
    model = model or ToolCallingChatModel(replies=["Go for a run."] * 20)
    code = run_measure(
        Options(json=True, home=gate_home, **options),
        out=lines.append,
        router=ModelRouter(model=model),
    )
    return code, json.loads(lines[-1])


def test_a_passing_set_exits_0(tmp_path: Path) -> None:
    app(tmp_path, {"coach": GOOD})
    code, report = run(tmp_path)
    assert code == 0, report["error"]
    assert report["verdict"] == "pass"
    [one] = report["sets"]
    assert one["score"] == 1.0 and one["cases_passed"] == 1
    assert report["cost_usd"] == 0
    assert list((gate_home / "evals" / "gate").glob("*.json"))
    assert not (tmp_path / "live").exists()  # the live state folder was never opened


def test_a_failing_case_exits_1_and_names_the_case(tmp_path: Path) -> None:
    app(tmp_path, {"coach": GOOD.replace("go for a run", "swim")})
    code, report = run(tmp_path)
    assert code == 1
    [one] = report["sets"]
    [case] = one["cases"]
    assert case["name"] == "greets" and "swim" in case["failures"][0]


def test_min_score_is_the_default_and_a_sets_own_mark_wins(tmp_path: Path) -> None:
    plain = GOOD.replace("pass_mark = 0.5\n", "") + SECOND
    app(tmp_path, {"none": plain, "own": "pass_mark = 0.5\n" + plain})
    code, _ = run(tmp_path, min_score=0.4)
    assert code == 0
    code, report = run(tmp_path, min_score=0.9)
    assert code == 1
    assert {s["name"]: s["passed"] for s in report["sets"]} == {"none": False, "own": True}
    code, report = run(tmp_path, sets=("own",))
    assert code == 0 and [s["name"] for s in report["sets"]] == ["own"]


def test_a_workflow_case(tmp_path: Path) -> None:
    text = (
        '[[case]]\nname = "d"\nworkflow = "double"\ninputs = { n = 4 }\ncontains = ["twice is 8"]\n'
    )
    app(tmp_path, {"flow": text})
    code, _ = run(tmp_path)
    assert code == 0


def test_a_broken_set_or_a_missing_agent_exits_2(tmp_path: Path) -> None:
    app(tmp_path, {"bad": "this is not toml"})
    code, report = run(tmp_path)
    assert code == 2 and "measure/bad.toml" in report["error"]
    app(tmp_path, {"bad": GOOD.replace('"coach"', '"nobody"')})
    code, report = run(tmp_path)
    assert code == 2 and "there is no agent nobody" in report["error"]


def test_a_missing_model_key_exits_2(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    app(tmp_path, {"coach": GOOD})
    lines: list[str] = []
    code = run_measure(Options(json=True, home=gate_home), out=lines.append)
    assert code == 2 and "OPENAI_API_KEY" in json.loads(lines[-1])["error"]


def test_an_unknown_set_name_exits_2(tmp_path: Path) -> None:
    app(tmp_path, {"coach": GOOD})
    code, report = run(tmp_path, sets=("nope",))
    assert code == 2 and "there is no such set" in report["error"]


def test_max_usd_stops_the_run(tmp_path: Path) -> None:
    root = app(tmp_path, {"coach": GOOD.replace("pass_mark = 0.5\n", "") + SECOND})
    (root / "agents" / "coach.md").write_text(AGENT.replace("cheapest", "priced"), "utf-8")
    config = (
        'default_model = "openai/gpt-x"\n[models.priced]\nmodel = "openai/gpt-x"\n'
        "[models.priced.price]\ninput = 1000000\noutput = 1000000\n"
    )
    (root / "config.toml").write_text(config, encoding="utf-8")
    model = ToolCallingChatModel(replies=["Go for a run."] * 20)
    model.usage = {"input_tokens": 100, "output_tokens": 100, "total_tokens": 200}
    lines: list[str] = []
    settings = load_settings(home=gate_home, project_dir=gate_home)
    run_measure(
        Options(json=True, home=gate_home, max_usd=1.0),
        out=lines.append,
        router=ModelRouter(settings, model=model),
    )
    report = json.loads(lines[-1])
    assert report["exit_code"] == 1
    assert report["cost_usd"] > 1.0
    assert "--max-usd" in report["stopped"]
    assert [c["skipped"] for c in report["sets"][0]["cases"]] == [False, True]


def test_the_live_state_folder_is_refused_as_home(tmp_path: Path) -> None:
    app(tmp_path, {"coach": GOOD})
    lines: list[str] = []
    code = run_measure(Options(json=True, home=tmp_path / "live"), out=lines.append)
    assert code == 2


def test_serve_check_reads_the_sets(tmp_path: Path) -> None:
    root = app(tmp_path, {"coach": GOOD})
    assert check_app(resolve_paths()) == []
    (root / "measure" / "x.toml").write_text("[[case]]\nname = 1\n", encoding="utf-8")
    assert any(line.startswith("measure/x.toml") for line in check_app(resolve_paths()))


def test_the_loader_names_each_problem(tmp_path: Path) -> None:
    path = tmp_path / "s.toml"
    path.write_text('pass_mark = 2\n[[case]]\nname = "a"\nagent = "x"\nworkflow = "y"\n', "utf-8")
    one, problems = load_set(path)
    assert one is None and len(problems) >= 3
    assert load_sets(tmp_path / "missing")[1]
