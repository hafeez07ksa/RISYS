"""
Load an organisation's expected evidence from its NCA ECC assessment workbook.

Reads the "Required Evidences" column of the workbook's Controls sheet and writes
SQL that upserts one org_expected_evidence row per control for ONE organisation.
Review the SQL, then run it in the Supabase SQL editor (or psql). Nothing is sent
anywhere by this script, so no keys are needed.

Only that column is read. The workbook's own observations, maturity levels and
compliance verdicts are deliberately ignored: they are an earlier assessor's
opinion and would bias an AI review of new evidence.

    python tools/import_expected_evidence.py "NCA Assessment-V1.3.xlsx" <org-uuid> > expected_evidence.sql

Requires openpyxl (pip install openpyxl).
"""
import re
import sys
import uuid
from pathlib import Path

from openpyxl import load_workbook

CONTROL_CODE = "NCA ECC Control Code"
SUB_CONTROL = "Sub-Control (If applicable)"
EVIDENCE = "Required Evidences"
EMPTY = {"", "N/A", "#N/A"}


def read_expected_evidence(path):
    """{control id: [evidence lines]} — sub-controls keyed by their own id (e.g. 1-3-1-1)."""
    ws = load_workbook(path, data_only=True)["Controls"]
    rows = list(ws.iter_rows(values_only=True))
    header_at = next(i for i, r in enumerate(rows) if r and str(r[0] or "").strip() == "Control UID")
    header = [str(h or "").strip() for h in rows[header_at]]
    code_i, sub_i, ev_i = header.index(CONTROL_CODE), header.index(SUB_CONTROL), header.index(EVIDENCE)
    out = {}
    for r in rows[header_at + 1:]:
        code = str(r[code_i] or "").strip()
        evidence = re.sub(r"[ \t]+", " ", str(r[ev_i] or "")).strip()
        if not re.match(r"^\d+-\d+-\d+$", code) or evidence in EMPTY:
            continue
        sub = re.match(r"^(\d+-\d+-\d+-\d+)", str(r[sub_i] or "").strip())
        key = sub.group(1) if sub else code
        items = out.setdefault(key, [])
        if evidence not in items:
            items.append(evidence)
    return out


def sql_literal(text):
    return "'" + text.replace("'", "''") + "'"


def to_sql(evidence, org_id, source):
    values = ",\n".join(
        f"  ({sql_literal(org_id)}, 'NCA ECC', {sql_literal(rid)}, {sql_literal(chr(10).join(items))}, {sql_literal(source)})"
        for rid, items in evidence.items()
    )
    return (
        f"-- Expected evidence for organisation {org_id}, from {source} ({len(evidence)} controls).\n"
        "insert into org_expected_evidence (org_id, framework, requirement_id, evidence, source) values\n"
        f"{values}\n"
        "on conflict (org_id, framework, requirement_id)\n"
        "  do update set evidence = excluded.evidence, source = excluded.source, updated_at = now();\n"
    )


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    path, org_id = Path(sys.argv[1]), sys.argv[2]
    try:
        uuid.UUID(org_id)
    except ValueError:
        sys.exit(f"Not an organisation id: {org_id}")
    evidence = read_expected_evidence(path)
    if not evidence:
        sys.exit("No expected evidence found — is this an NCA ECC assessment workbook with a Controls sheet?")
    sys.stdout.reconfigure(encoding="utf-8")
    print(to_sql(evidence, org_id, path.name))


if __name__ == "__main__":
    main()
