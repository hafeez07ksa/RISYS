FROM python:3.11-slim
# Tesseract for scanned PDFs (English + Arabic).
RUN apt-get update && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-ara \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /srv
# CPU-only torch + torchvision for Docling, from the same index so they match;
# the default wheels pull in gigabytes of CUDA.
RUN pip install --no-cache-dir torch==2.14.1+cpu torchvision==0.29.1+cpu --index-url https://download.pytorch.org/whl/cpu
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# Every model is baked in: the container needs no internet access at runtime.
ENV HF_HOME=/srv/models FASTEMBED_CACHE_PATH=/srv/models DOCLING_ARTIFACTS_PATH=/srv/models/docling
# Plain HTTP downloads with a read timeout: the Xet backend can hang for good on a stalled
# connection, which froze the build. A failed attempt is retried; three failures fail the build.
ENV HF_HUB_DISABLE_XET=1 HF_HUB_DOWNLOAD_TIMEOUT=60
RUN ok=0; for attempt in 1 2 3; do \
      docling-tools models download layout tableformer -o /srv/models/docling \
      && python -c "from fastembed import TextEmbedding; from fastembed.rerank.cross_encoder import TextCrossEncoder; \
from transformers import AutoTokenizer; \
TextEmbedding('intfloat/multilingual-e5-large'); TextCrossEncoder('BAAI/bge-reranker-v2-m3'); \
AutoTokenizer.from_pretrained('intfloat/multilingual-e5-large')" \
      && { ok=1; break; }; \
      echo "model download attempt $attempt failed, retrying"; sleep 15; \
    done; [ "$ok" = 1 ]
ENV HF_HUB_OFFLINE=1
COPY app app
USER nobody
# No published port: in Docker Compose only the edge-functions container reaches http://risys-ai-service:8090.
EXPOSE 8090
HEALTHCHECK CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:8090/health')"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8090", "--no-server-header"]
