# examples/serve/app/workflows/review_reply.py
#
# A workflow with a review, and no model. It drafts a reply, then asks the app's user to look at it.
# The run waits as `input-required` when app/config.toml has
#
#     [serve]
#     ask = "app"
#
# and the app answers with POST /v1/runs/{id}/resume (see ../../answer.sh). With the default,
# ask = "deny", the review is answered `reject` at once and the run finishes as "not sent".
from golem.workflow import Run, workflow


def draft(name: str) -> str:
    return f"Hello {name}, your refund is on its way."


@workflow(
    inputs={"name": str},
    title="Review a reply",
    description="Draft a reply and ask the user before it is sent.",
)
async def review_reply(run: Run, name: str = "there") -> dict[str, str]:
    text = await run.step("Draft", draft, name)
    answer = await run.review(
        text,
        ask="Look at the reply before it goes out.",
        key="review:reply",
        title="Send this reply?",
    )
    if answer["verdict"] == "reject":
        await run.output("not sent", title="Reply", summary="rejected")
        return {"sent": "no"}
    await run.output(answer["text"], title="Reply", summary="sent")
    return {"sent": "yes", "text": answer["text"]}
