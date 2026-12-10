"""Export only explicitly cleared exact-year evidence from the FUNIX V18 archive.
No source data is embedded in the repository. Approval file is a JSON object
mapping exact source URLs to documented permission references.
"""
import argparse
import csv
import hashlib
import io
import json
import zipfile
from pathlib import Path

def export(archive, approvals):
    if not isinstance(approvals, dict) or not approvals or any(
        not isinstance(k,str) or not k.startswith("https://") or
        not isinstance(v,str) or not v.strip() for k,v in approvals.items()
    ):
        raise ValueError("Informe fontes exatas e referência documental da autorização.")
    with zipfile.ZipFile(archive) as z:
        raw=z.read("funix-coletor-v18/resultado/catalogo_consulta_agrupada.csv")
    rows=[]
    for row in csv.DictReader(io.StringIO(raw.decode("utf-8-sig")),delimiter=";"):
        evidence=json.loads(row["evidencias_json"])
        urls=sorted({e[key] for e in evidence for key in ("fonte_cor","fonte_modelo") if e.get(key)})
        # Reject the entire group if any evidence source is not cleared.
        if not evidence or not urls or any(u not in approvals for u in urls):
            continue
        if any(e.get("mercado")!="BR" for e in evidence):
            continue
        rows.append({"brand":row["montadora"],"model":row["modelo"],"year":int(row["ano"]),
            "code":row["codigo_literal"],"names":json.loads(row["nomes_cor_json"]),
            "finishes":json.loads(row["acabamentos_json"]),"alerts":json.loads(row["alertas_consistencia_json"]),
            "status":row["status_consulta"],"sources":urls})
    return {"schema":1,"datasetVersion":"V18","sourceSha256":hashlib.sha256(raw).hexdigest(),
            "approvals":approvals,"rows":rows}

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("archive",type=Path)
    p.add_argument("approvals",type=Path)
    p.add_argument("output",type=Path)
    a=p.parse_args()
    result=export(a.archive,json.loads(a.approvals.read_text(encoding="utf-8")))
    if not result["rows"]:
        raise SystemExit("Nenhuma aplicação liberada. Catálogo não gerado.")
    with a.output.open("x",encoding="utf-8") as f:
        json.dump(result,f,ensure_ascii=False,separators=(",",":"))
    print(f"{len(result['rows'])} grupos liberados; nenhuma alteração no ERP.")
