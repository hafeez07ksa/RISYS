# Document bytes -> [(page, text)], all in memory. page is None where the format has no pages.
import io
import logging
import os

import pypdfium2 as pdfium

from .errors import ServiceError

MAX_PAGES = int(os.environ.get("MAX_PAGES", "60"))
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
log = logging.getLogger("risys-ai")


def _kind(name: str, mime: str) -> str:
    ext = name.lower().rsplit(".", 1)[-1]
    if mime == "application/pdf" or ext == "pdf":
        return "pdf"
    if mime == DOCX or ext == "docx":
        return "docx"
    if mime.startswith("text/") or ext in ("txt", "md", "csv"):
        return "text"
    raise ServiceError(422, "unsupported_type", "Only PDF, Word (.docx) and plain text are supported")


def _ocr(page) -> str:
    import pytesseract

    try:
        return pytesseract.image_to_string(page.render(scale=2).to_pil(), lang="eng+ara")
    except (pytesseract.TesseractNotFoundError, pytesseract.TesseractError):
        log.warning("OCR unavailable; scanned page skipped")
        return ""


def _pdf(data: bytes) -> list[tuple[int | None, str]]:
    try:
        pdf = pdfium.PdfDocument(data)
    except pdfium.PdfiumError:
        raise ServiceError(422, "unreadable_document", "The PDF could not be opened")
    if len(pdf) > MAX_PAGES:
        raise ServiceError(413, "too_many_pages", f"At most {MAX_PAGES} pages per document")
    pages = []
    for i, page in enumerate(pdf, start=1):
        text = page.get_textpage().get_text_range()
        if len(text.strip()) < 20:  # no text layer: a scan
            text = _ocr(page)
        pages.append((i, text))
    return pages


def _docx(data: bytes) -> list[tuple[int | None, str]]:
    from docx import Document

    try:
        doc = Document(io.BytesIO(data))
    except Exception:
        raise ServiceError(422, "unreadable_document", "The Word document could not be opened")
    parts = [p.text for p in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            parts.append(" | ".join(c.text for c in row.cells))
    return [(None, "\n".join(parts))]


def extract(data: bytes, name: str, mime: str) -> list[tuple[int | None, str]]:
    kind = _kind(name, mime)
    if kind == "pdf":
        pages = _pdf(data)
    elif kind == "docx":
        pages = _docx(data)
    else:
        try:
            pages = [(None, data.decode("utf-8-sig"))]
        except UnicodeDecodeError:
            raise ServiceError(422, "unreadable_document", "The text file is not UTF-8")
    if not any(t.strip() for _, t in pages):
        raise ServiceError(422, "unreadable_document", "No text could be read from the document")
    return pages
