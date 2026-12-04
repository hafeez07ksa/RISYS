# risys-ai: private service, reachable only by ai-gateway on the internal network.
# No database, no Supabase keys, no document text in logs or errors.
import base64
import binascii
import hmac
import logging
import os
import time

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from . import agent, chunking, embed
from . import review as reviewer
from .errors import ServiceError
from .extract import extract
from .providers import PROVIDERS
from .schemas import (AgentRequest, AgentResponse, ChunkRequest, ChunkResponse, Document, EmbedRequest,
                      EmbedResponse, ErrorBody, RerankRequest, RerankResponse, ReviewRequest,
                      ReviewResponse)

MAX_BYTES = int(os.environ.get("MAX_FILE_MB", "10")) * 1024 * 1024

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("risys-ai")
app = FastAPI(title="RISYS AI Service", version="1")


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": code, "message": message})


@app.middleware("http")
async def require_secret(request: Request, call_next):
    # Checked before the body is parsed, so an unauthenticated caller learns nothing.
    if request.url.path.startswith("/v1/"):
        secret = os.environ.get("RISYS_AI_SECRET", "")
        given = request.headers.get("x-risys-secret", "")
        if not secret or not hmac.compare_digest(given.encode(), secret.encode()):
            return _error(401, "unauthorized", "Missing or wrong X-RISYS-Secret")
    return await call_next(request)


@app.exception_handler(ServiceError)
async def service_error(_: Request, exc: ServiceError):
    return _error(exc.status, exc.code, exc.message)


@app.exception_handler(RequestValidationError)
async def bad_request(_: Request, exc: RequestValidationError):
    # Field paths only: pydantic's own messages can echo input values.
    fields = sorted({".".join(str(p) for p in e["loc"][1:]) or "body" for e in exc.errors()})
    return _error(400, "bad_request", "Invalid fields: " + ", ".join(fields[:10]))


@app.exception_handler(Exception)
async def internal(_: Request, exc: Exception):
    log.error("unhandled %s", type(exc).__name__)  # type only: the message may hold document text
    return _error(500, "internal", "Internal error")


@app.get("/health")
def health():
    return {"status": "ok"}


ERRORS = {s: {"model": ErrorBody} for s in (400, 401, 413, 422, 502)}


def _bytes(doc: Document) -> bytes:
    b64 = doc.content_base64
    if len(b64) * 3 // 4 > MAX_BYTES:
        raise ServiceError(413, "file_too_large", f"At most {MAX_BYTES // (1024 * 1024)} MB per document")
    try:
        data = base64.b64decode(b64, validate=True)
    except (binascii.Error, ValueError):
        raise ServiceError(400, "bad_request", "document.content_base64 is not valid base64")
    return data


def _read(doc: Document) -> list[tuple[int | None, str]]:
    return extract(_bytes(doc), doc.name, doc.mime_type)


@app.post("/v1/evidence-review", response_model=ReviewResponse, responses=ERRORS)
def evidence_review(req: ReviewRequest, request: Request):
    started, status = time.monotonic(), 200
    try:
        return reviewer.review(req, _read(req.document), PROVIDERS[req.provider])
    except ServiceError as e:
        status = e.status
        raise
    finally:
        log.info("evidence-review request=%s header_id=%s status=%s ms=%d",
                 req.request_id, request.headers.get("x-request-id", "-"), status,
                 (time.monotonic() - started) * 1000)


@app.post("/v1/chunks", response_model=ChunkResponse, responses=ERRORS)
def chunks(req: ChunkRequest):
    """Docling chunks along the document's structure, embedded for document_chunks. Nothing is kept here."""
    pieces = chunking.chunk(_bytes(req.document), req.document.name, req.document.mime_type)
    vectors = embed.embed([p["embed_text"] for p in pieces], "passage")
    log.info("chunks request=%s chunks=%d", req.request_id, len(pieces))
    return ChunkResponse(model=embed.EMBED_MODEL, chunks=[
        {"page": p["page"], "section": p["section"], "seq": i, "text": p["text"], "embedding": v}
        for i, (p, v) in enumerate(zip(pieces, vectors))])


@app.post("/v1/embed", response_model=EmbedResponse, responses=ERRORS)
def embed_texts(req: EmbedRequest):
    return EmbedResponse(embeddings=embed.embed(req.texts, req.kind), model=embed.EMBED_MODEL)


@app.post("/v1/rerank", response_model=RerankResponse, responses=ERRORS)
def rerank(req: RerankRequest):
    return RerankResponse(scores=embed.rerank(req.query, req.passages), model=embed.RERANK_MODEL)


@app.post("/v1/agent/step", response_model=AgentResponse, responses=ERRORS)
def agent_step(req: AgentRequest):
    out = agent.step(req, PROVIDERS[req.provider])
    log.info("agent-step request=%s step=%d action=%s", req.request_id, len(req.steps), out.action)
    return out
