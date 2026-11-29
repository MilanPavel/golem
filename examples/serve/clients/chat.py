"""Chat with an agent of the app through the OpenAI SDK. The agent's name is the `model`.

pip install openai
KEY=gk_app_... GOLEM=http://127.0.0.1:8080 python chat.py
"""

from __future__ import annotations

import os

from openai import OpenAI


# region chat
def ask_support(golem: str, key: str, user: str, question: str) -> str:
    client = OpenAI(base_url=f"{golem}/v1", api_key=key)
    answer = client.chat.completions.create(
        model="support",  # an agent of the app: app/agents/support.md
        messages=[{"role": "user", "content": question}],
        user=user,  # your own id for the person. A call with no user is refused
    )
    return answer.choices[0].message.content or ""


def stream_support(golem: str, key: str, user: str, question: str) -> str:
    client = OpenAI(base_url=f"{golem}/v1", api_key=key)
    stream = client.chat.completions.create(
        model="support",
        messages=[{"role": "user", "content": question}],
        user=user,
        stream=True,
    )
    text = ""
    for chunk in stream:
        if chunk.choices and chunk.choices[0].delta.content:
            text += chunk.choices[0].delta.content
            print(chunk.choices[0].delta.content, end="", flush=True)
    print()
    return text
    # endregion chat


if __name__ == "__main__":
    golem = os.environ.get("GOLEM", "http://127.0.0.1:8080")
    print(ask_support(golem, os.environ["KEY"], "u_demo", "Where is my order?"))
