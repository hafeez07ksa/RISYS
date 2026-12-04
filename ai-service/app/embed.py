# Local embeddings and reranking: no document text leaves the service for either.
# EMBED_MODEL is fixed because document_chunks.embedding is vector(1024); changing it means re-embedding.
from functools import lru_cache
from typing import Literal

EMBED_MODEL = "intfloat/multilingual-e5-large"
RERANK_MODEL = "BAAI/bge-reranker-v2-m3"


@lru_cache(maxsize=1)
def _embedder():
    from fastembed import TextEmbedding

    return TextEmbedding(EMBED_MODEL)


@lru_cache(maxsize=1)
def _reranker():
    from fastembed.rerank.cross_encoder import TextCrossEncoder

    return TextCrossEncoder(RERANK_MODEL)


def embed(texts: list[str], kind: Literal["query", "passage"]) -> list[list[float]]:
    # e5 was trained with these prefixes; without them retrieval quality drops.
    return [[round(float(x), 6) for x in v] for v in _embedder().embed([f"{kind}: {t}" for t in texts])]


def rerank(query: str, passages: list[str]) -> list[float]:
    return [round(float(s), 4) for s in _reranker().rerank(query, passages)]
