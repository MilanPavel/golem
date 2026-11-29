"""Start a run of a workflow of the app, follow its events, and read the result.

pip install httpx
KEY=gk_app_... GOLEM=http://127.0.0.1:8080 python run.py
"""

from __future__ import annotations

import os
import uuid
from typing import Any

import httpx


# region run
def run_workflow(
    golem: str, key: str, user: str, workflow: str, run_input: dict[str, Any]
) -> dict[str, Any]:
    """Start a run for `user`, print its events as they come, and return the finished run."""
    with httpx.Client(
        base_url=golem, headers={"Authorization": f"Bearer {key}"}, timeout=30
    ) as http:
        # 1. Start. A retry with the same Idempotency-Key is the same run, not another.
        started = http.post(
            f"/v1/workflows/{workflow}/runs",
            headers={"Idempotency-Key": str(uuid.uuid4())},
            json={"input": run_input, "user": user},
        )
        started.raise_for_status()  # 202
        place = started.headers["Location"]  # /v1/runs/run_...

        # 2. Follow it. The stream ends after the run's last event.
        with http.stream("GET", f"{place}/events", params={"user": user}, timeout=None) as events:
            events.raise_for_status()
            name = ""
            for line in events.iter_lines():
                if line.startswith("event: "):
                    name = line.removeprefix("event: ")
                elif line.startswith("data: "):
                    print(name, line.removeprefix("data: "))

        # 3. Read the run. `output` has the result when the status is "completed".
        finished = http.get(place, params={"user": user})
        finished.raise_for_status()
        return finished.json()
    # endregion run


if __name__ == "__main__":
    run = run_workflow(
        os.environ.get("GOLEM", "http://127.0.0.1:8080"),
        os.environ["KEY"],
        "u_demo",
        "count_words",
        {"text": "one two three four"},
    )
    print(run["status"], run["output"]["result"])
