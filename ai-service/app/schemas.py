# The contract with ai-gateway. Change it only together with the gateway, and
# bump the /v1 prefix in main.py for anything that is not backwards compatible.
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

Result = Literal["met", "not_met", "unclear"]
Confidence = Literal["high", "medium", "low"]
Proposal = Literal["compliant", "partial", "non_compliant", "needs_review"]


class Condition(BaseModel):
    id: str = Field(min_length=1, max_length=40)
    text: str = Field(min_length=1, max_length=1000)


class Control(BaseModel):
    framework: str = Field(max_length=100)
    id: str = Field(max_length=40)
    title: str = Field(max_length=300)
    conditions: list[Condition] = Field(min_length=1, max_length=40)
    expected_evidence: list[str] = Field(default_factory=list, max_length=20)

    @model_validator(mode="after")
    def unique_condition_ids(self):
        ids = [c.id for c in self.conditions]
        if len(ids) != len(set(ids)):
            raise ValueError("condition ids must be unique")
        return self


class Document(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(max_length=150)
    content_base64: str = Field(min_length=1)


class ReviewRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=64)
    provider: Literal["groq"]  # add "oci_genai" with providers/oci_genai.py
    language: Literal["en", "ar"] = "en"
    control: Control
    document: Document


class Verdict(BaseModel):
    condition: str
    result: Result
    confidence: Confidence
    evidence: str
    page: int | None


class ReviewResponse(BaseModel):
    verdicts: list[Verdict]
    proposal: Proposal
    summary: str
    model: str
    tokens_in: int
    tokens_out: int


class ErrorBody(BaseModel):
    error: str
    message: str


class ModelAnswer(BaseModel):
    """What the model must return for one condition; anything else is retried once."""
    result: Result
    confidence: Confidence
    quote: str = ""
    reason: str = ""


# ── Document chunks and embeddings (ingest + search) ─────────────────────────

class ChunkRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=64)
    document: Document


class Chunk(BaseModel):
    page: int | None
    section: str | None  # heading path, e.g. "Backup Policy › 2. Retention"
    seq: int
    text: str
    embedding: list[float]


class ChunkResponse(BaseModel):
    chunks: list[Chunk]
    model: str


class EmbedRequest(BaseModel):
    texts: list[Annotated[str, Field(min_length=1, max_length=2000)]] = Field(min_length=1, max_length=16)
    kind: Literal["query", "passage"] = "query"


class EmbedResponse(BaseModel):
    embeddings: list[list[float]]
    model: str


class RerankRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    passages: list[Annotated[str, Field(max_length=4000)]] = Field(min_length=1, max_length=50)


class RerankResponse(BaseModel):
    scores: list[float]  # one per passage, in the order given; higher is more relevant
    model: str


# ── Agent: one stateless step; ai-gateway runs the tools and the loop ────────

ToolName = Literal["search", "get_versions", "compare_versions"]


class SearchArgs(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    include_old_versions: bool = False


class VersionsArgs(BaseModel):
    document_id: str = Field(min_length=1, max_length=64)


class CompareArgs(BaseModel):
    document_id: str = Field(min_length=1, max_length=64)
    from_version: int = Field(ge=1)
    to_version: int = Field(ge=1)


TOOL_ARGS = {"search": SearchArgs, "get_versions": VersionsArgs, "compare_versions": CompareArgs}


class AgentStep(BaseModel):
    tool: ToolName
    args: dict
    result: list[dict] = Field(max_length=40)  # items carry "id" and "text" so answers can cite them


class AgentRequest(BaseModel):
    request_id: str = Field(min_length=1, max_length=64)
    provider: Literal["groq"]
    language: Literal["en", "ar"] = "en"
    question: str = Field(min_length=1, max_length=2000)
    steps: list[AgentStep] = Field(default_factory=list, max_length=8)


class Citation(BaseModel):
    id: str
    quote: str


class AgentResponse(BaseModel):
    action: Literal["tool", "answer"]
    tool: ToolName | None = None
    args: dict | None = None
    answer: str | None = None
    citations: list[Citation] = Field(default_factory=list)
    grounded: bool | None = None
    model: str
    tokens_in: int
    tokens_out: int
