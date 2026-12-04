# Groq. The public endpoint processes outside KSA (synthetic and test documents
# only). With a Groq Enterprise contract, GROQ_URL points at the Saudi regional
# endpoint; set AI_PROCESSING_REGION=ksa on ai-gateway at the same time.
import os

import httpx

from ..errors import ServiceError

URL = os.environ.get("GROQ_URL", "https://api.groq.com/openai/v1/chat/completions")
MODEL = os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b")


def complete(messages: list[dict]) -> tuple[str, str, int, int]:
    """Returns (text, model, tokens_in, tokens_out)."""
    key = os.environ.get("GROQ_API_KEY")
    if not key:
        raise ServiceError(502, "model_failed", "GROQ_API_KEY is not set")
    try:
        r = httpx.post(
            URL,
            headers={"Authorization": f"Bearer {key}"},
            json={"model": MODEL, "messages": messages, "temperature": 0,
                  "response_format": {"type": "json_object"}},
            timeout=90,
        )
        r.raise_for_status()
        body = r.json()
        usage = body.get("usage") or {}
        return (body["choices"][0]["message"]["content"] or "", body.get("model", MODEL),
                usage.get("prompt_tokens", 0), usage.get("completion_tokens", 0))
    except (httpx.HTTPError, KeyError, IndexError, ValueError):
        raise ServiceError(502, "model_failed", "The model request failed")
