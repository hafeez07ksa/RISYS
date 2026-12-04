# Model calls shared by the agent: one retry when the output breaks the contract,
# and the quote matching every citation goes through.
import re
import unicodedata
from typing import Callable

from pydantic import ValidationError

from .errors import ServiceError

Complete = Callable[[list[dict]], tuple[str, str, int, int]]


def normalise(s: str) -> str:
    """Compare quotes ignoring case, spacing and typographic variants, never content."""
    s = unicodedata.normalize("NFKC", s)
    s = re.sub(r"[‘’‛′]", "'", s)
    s = re.sub(r"[“”″]", '"', s)
    s = re.sub(r"[‐-―−]", "-", s)
    return re.sub(r"\s+", " ", s).strip().lower()


def ask(complete: Complete, messages: list[dict], parse):
    """(parsed, model, tokens_in, tokens_out); output that breaks the schema is retried once."""
    tin = tout = 0
    for attempt in range(2):
        text, model, i, o = complete(messages)
        tin, tout = tin + i, tout + o
        try:
            return parse(text), model, tin, tout
        except (ValidationError, ValueError):
            continue
    raise ServiceError(502, "invalid_model_output", "The model returned invalid JSON twice")
