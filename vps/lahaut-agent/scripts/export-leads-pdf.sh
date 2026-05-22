#!/usr/bin/env bash
# Génère un PDF simple depuis un CSV de leads (colonnes libres).
# Usage: bash scripts/export-leads-pdf.sh input.csv output.pdf
set -euo pipefail
IN="${1:?csv path}"
OUT="${2:?pdf path}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$DIR"

if ! command -v python3 >/dev/null; then
  echo "python3 requis" >&2
  exit 1
fi

python3 - "$IN" "$OUT" <<'PY'
import csv, sys
from pathlib import Path

inp, outp = Path(sys.argv[1]), Path(sys.argv[2])
rows = list(csv.reader(inp.open(encoding="utf-8")))
if not rows:
    sys.exit("CSV vide")

# HTML table → imprimable en PDF via weasyprint si dispo, sinon HTML téléchargeable
html = """<!DOCTYPE html><html><head><meta charset=utf-8>
<style>
body{font-family:Inter,Arial,sans-serif;font-size:11px;padding:24px;color:#111}
h1{font-size:18px;margin:0 0 16px}
table{border-collapse:collapse;width:100%}
th,td{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top}
th{background:#f3f3f3}
tr:nth-child(even){background:#fafafa}
</style></head><body>
<h1>LaHaut Agent — Leads</h1>
<table>
"""
html += "<tr>" + "".join(f"<th>{c}</th>" for c in rows[0]) + "</tr>"
for row in rows[1:]:
    html += "<tr>" + "".join(f"<td>{(c or '').replace('<','')}</td>" for c in row) + "</tr>"
html += "</table></body></html>"
outp_html = outp.with_suffix(".html")
outp_html.write_text(html, encoding="utf-8")

try:
    from weasyprint import HTML
    HTML(string=html).write_pdf(outp)
    print(f"PDF: {outp}")
except Exception:
    # Fallback: livrer HTML renommé — l'agent peut dire à l'utilisateur d'imprimer en PDF
    outp.write_text(html, encoding="utf-8")
    print(f"PDF engine absent — HTML export: {outp}")
PY
