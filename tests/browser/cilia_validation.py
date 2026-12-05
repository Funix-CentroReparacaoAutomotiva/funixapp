"""Central Cilia with a disposable SQLite database and generated PDF fixtures."""
import asyncio
import json
import os
import subprocess

from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN, ROOT

SEED = """
import {openDatabase} from './server/database.ts'
import {ciliaBatchFixture} from './server/tests/fixtures/cilia-batch.ts'
import {pdf,pdfReconciledLaborLines} from './server/tests/fixtures/cilia-preview.ts'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
const dir=process.argv[1],db=openDatabase(join(dir,'atendimentos.sqlite')),f=ciliaBatchFixture(db)
const hood=f.commercial.catalogs().items.find(p=>p.code==='capo')
db.prepare("INSERT INTO catalog_items(id,kind,code,name,status,source,suggestion,side,service_id,active,revision,created_at,updated_at) SELECT ?,kind,?,?,?,source,suggestion,side,service_id,active,revision,created_at,updated_at FROM catalog_items WHERE id=?").run(
 'funix:peca:veiculo_completo','veiculo_completo','Veículo completo','proposta',hood.id)
const cfg=f.pricing.get()
f.pricing.save({revision:cfg.revision,config:{...cfg.config,defaults:{tableId:'table',colorId:'color',riskId:'risk',mrPercent:null}}})
writeFileSync(join(dir,'01-simular.pdf'),pdf(pdfReconciledLaborLines()))
writeFileSync(join(dir,'02-residual.pdf'),pdf(pdfReconciledLaborLines().map(line=>line.replace('CAPÔ'.padEnd(46),'PEÇA QA SEM VÍNCULO'.padEnd(46)))))
writeFileSync(join(dir,'03-corrigir.pdf'),pdf(pdfReconciledLaborLines().map(line=>line.replace('CAPÔ'.padEnd(46),'OUTRA PEÇA QA'.padEnd(46)))))
writeFileSync(join(dir,'04-duplicado.pdf'),pdf(pdfReconciledLaborLines()))
console.log(JSON.stringify({hood:hood.id,dimension:f.batchDimension}))
db.close()
"""

SNAPSHOT = """
import {DatabaseSync} from 'node:sqlite'
const db=new DatabaseSync(process.argv[1],{readOnly:true})
const tables=['atendimentos','diagnosis_items','diagnosis_services','scenarios','budget_versions',
 'work_orders','cilia_import_receipts','cilia_dictionary_events','catalog_items','pricing_configuration']
console.log(JSON.stringify(tables.map(t=>db.prepare('SELECT * FROM '+t+' ORDER BY rowid').all())))
db.close()
"""

def database_state(h):
    return subprocess.check_output(
        ["node", "--input-type=module", "-e", SNAPSHOT, str(h.folder / "atendimentos.sqlite")], cwd=ROOT
    )

async def device(browser, width):
    h = Harness()
    h.check_ports()
    context = None
    try:
        data = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", SEED, str(h.folder)], cwd=ROOT, timeout=60
        ))
        await h.start_api()
        vite = h.start(["node", "node_modules/vite/bin/vite.js", "preview", "--host",
                        "127.0.0.1", "--port", "5173", "--strictPort"], "preview")
        await h.ready(ORIGIN, vite)
        before = database_state(h)
        context = await browser.new_context(
            viewport={"width": width, "height": 900}, is_mobile=width < 600, has_touch=width < 600
        )
        await h.watch(context)
        page = await context.new_page()
        await h.attach(page)
        await page.goto(ORIGIN + "/vendas/validacao-cilia")
        await h.login(page)
        center = page.get_by_role("region", name="Central de Validação Cilia")
        doc = center.get_by_role("region", name="Documento em revisão")
        files = sorted(str(path) for path in h.folder.glob("*.pdf"))
        await center.get_by_label("Adicionar PDFs Cilia").set_input_files(files)
        await expect(center.get_by_role("button", name="04-duplicado.pdf Falha na leitura")).to_be_visible(timeout=20000)
        await expect(doc.get_by_role("heading", name="01-simular.pdf")).to_be_visible()
        await expect(doc.locator(".cv-overview")).to_contain_text("R$ 40,00")
        await expect(doc.locator(".cv-overview")).to_contain_text("FUNIX · Indisponível")
        await doc.locator(".cv-piece > summary").click()
        await doc.locator(".cv-service > summary").click()
        await doc.locator(".cv-origin > summary").click()
        await expect(doc.get_by_text("Nota de origem do diagnóstico")).to_be_visible()
        await expect(doc.get_by_text("Página", exact=False).filter(has_text="linha")).to_be_visible()
        await doc.get_by_label("Dimensão · Pintura QA").select_option(data["dimension"])
        await doc.get_by_label("Quantidade nativa").fill("2")
        await doc.get_by_role("button", name="Simular investimento FUNIX").click()
        await expect(doc.locator(".cv-overview")).to_contain_text("R$ 200,10")
        assert await center.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        await doc.get_by_role("button", name="Aprovar DE/PARA e avançar").click()
        await expect(doc.get_by_role("heading", name="02-residual.pdf")).to_be_visible()
        await expect(doc.get_by_text("Vínculo residual", exact=True)).to_be_visible()
        approve = doc.get_by_role("button", name="Aprovar DE/PARA e avançar")
        await expect(approve).to_be_disabled()
        await doc.get_by_label("Aceito explicitamente", exact=False).check()
        await approve.click()
        await expect(doc.get_by_role("heading", name="03-corrigir.pdf")).to_be_visible()
        await doc.get_by_role("button", name="Corrigir vínculos").click()
        await doc.get_by_label("Peça FUNIX · OUTRA PEÇA QA").select_option(data["hood"])
        await doc.get_by_label("Motivo da correção").fill("Peça conferida em fixture sintética")
        await doc.get_by_role("button", name="Registrar correção").click()
        await expect(doc.get_by_text("Correção registrada", exact=False)).to_be_visible()
        await expect(doc.get_by_text("Vínculo residual", exact=True)).to_have_count(0)
        await doc.get_by_label("Motivo da rejeição").fill("Rejeição sintética de divergência")
        await doc.get_by_role("button", name="Rejeitar e avançar").click()
        await expect(doc.get_by_text("Fila revisada.", exact=False)).to_be_visible()
        await expect(center.get_by_role("button", name="03-corrigir.pdf Rejeitado")).to_be_visible()
        await page.reload()
        await center.get_by_label("Adicionar PDFs Cilia").set_input_files(files[2])
        await expect(doc.get_by_text("Rejeição sintética de divergência", exact=False)).to_be_visible()
        await expect(doc.get_by_text("Correção registrada", exact=False)).to_be_visible()
        await expect(doc.get_by_text("Aprovação técnica e comercial", exact=False)).to_be_visible()
        assert await center.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        assert database_state(h) == before, "Central must leave commercial and Cilia records untouched"
        assert not h.external and not h.page_errors, (h.external, h.page_errors)
        h.mark(f"Central Cilia em Chromium {width}px", database_unchanged=True)
    finally:
        if context:
            await context.close()
        h.cleanup()

async def run():
    os.environ.update(FUNIX_CILIA_PREVIEW_ENABLED="true", FUNIX_CILIA_APPLY_ENABLED="false")
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_EXECUTABLE", "/usr/bin/chromium"),
            headless=True, args=["--no-sandbox"]
        )
        try:
            for width in (1440, 390, 320):
                await device(browser, width)
        finally:
            await browser.close()

if __name__ == "__main__":
    asyncio.run(run())
