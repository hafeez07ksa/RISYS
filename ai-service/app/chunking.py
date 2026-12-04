# Structure-aware chunking with Docling. Chunks follow the document's own sections,
# paragraphs, lists and tables, carry their heading path, and are sized with e5's
# tokenizer so none is cut off when embedded. Everything stays in memory.
import io
import shutil
from functools import lru_cache

import pypdfium2 as pdfium

from .embed import EMBED_MODEL
from .errors import ServiceError
from .extract import MAX_PAGES, _kind

MAX_TOKENS = 480  # e5 reads 512 tokens; leaves room for the "passage: " prefix and headings


@lru_cache(maxsize=1)
def _converter():
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions, TesseractCliOcrOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    # OCR for scanned pages through the Tesseract in the image (English + Arabic).
    pdf = PdfPipelineOptions(do_ocr=bool(shutil.which("tesseract")),
                             ocr_options=TesseractCliOcrOptions(lang=["eng", "ara"]))
    return DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pdf)})


@lru_cache(maxsize=1)
def _chunker():
    from docling.chunking import HybridChunker
    from docling_core.transforms.chunker.tokenizer.huggingface import HuggingFaceTokenizer
    from transformers import AutoTokenizer

    tokenizer = HuggingFaceTokenizer(tokenizer=AutoTokenizer.from_pretrained(EMBED_MODEL), max_tokens=MAX_TOKENS)
    return HybridChunker(tokenizer=tokenizer, merge_peers=True)


def chunk(data: bytes, name: str, mime: str) -> list[dict]:
    """[{page, section, text, embed_text}]: `text` is verbatim (quotes are checked against it),
    `embed_text` has the heading path in front, which is what gets embedded."""
    from docling.datamodel.base_models import DocumentStream

    kind = _kind(name, mime)
    if kind == "pdf":
        try:
            pages = len(pdfium.PdfDocument(data))
        except pdfium.PdfiumError:
            raise ServiceError(422, "unreadable_document", "The PDF could not be opened")
        if pages > MAX_PAGES:
            raise ServiceError(413, "too_many_pages", f"At most {MAX_PAGES} pages per document")
    if kind == "text":
        try:
            data.decode("utf-8-sig")
        except UnicodeDecodeError:
            raise ServiceError(422, "unreadable_document", "The text file is not UTF-8")

    # Plain text is read as Markdown, so "# Heading" lines still become sections.
    stream = DocumentStream(name={"pdf": "d.pdf", "docx": "d.docx", "text": "d.md"}[kind], stream=io.BytesIO(data))
    try:
        doc = _converter().convert(stream).document
    except Exception:  # Docling's errors can quote the content: never pass them on
        raise ServiceError(422, "unreadable_document", "The document could not be read")

    chunker, out = _chunker(), []
    for c in chunker.chunk(dl_doc=doc):
        if not c.text.strip():
            continue
        pages = [p.page_no for item in c.meta.doc_items for p in item.prov]
        out.append({
            "page": min(pages) if pages else None,
            "section": " › ".join(c.meta.headings or []) or None,
            "text": c.text.strip(),
            "embed_text": chunker.contextualize(c),
        })
    if not out:
        raise ServiceError(422, "unreadable_document", "No text could be read from the document")
    return out
