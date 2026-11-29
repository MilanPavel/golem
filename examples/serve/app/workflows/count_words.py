# examples/serve/app/workflows/count_words.py
#
# The smallest workflow an app can start over HTTP: no model, no review. It counts the words of a text.
#   POST /v1/workflows/count_words/runs   {"input": {"text": "one two three"}, "user": "u_1"}
from golem.workflow import Run, workflow


def count(text: str) -> int:
    return len(text.split())


@workflow(
    inputs={"text": str},
    title="Count the words",
    description="Count the words of a text.",
)
async def count_words(run: Run, text: str = "") -> dict[str, int]:
    words = await run.step("Count", count, text)
    await run.output({"words": words}, title="Words", summary=f"{words} words")
    return {"words": words}
