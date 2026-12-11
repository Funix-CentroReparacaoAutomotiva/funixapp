"""Cilia browser integration: explicit V53, synthetic PDF, local API only."""
import asyncio
import json
import subprocess

from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN, ROOT

SEED = """
import {openDatabase} from './server/database.ts'
import {migrate} from './server/migrations.ts'
import {ciliaBatchFixture} from './server/tests/fixtures/cilia-batch.ts'
import {pdf,pdfLaborOnlyLines} from './server/tests/fixtures/cilia-preview.ts'
import {privateLayoutPdf,privateLayoutTitles} from './server/tests/fixtures/cilia-private-layout.ts'
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
const dir=process.argv[1], db=openDatabase(join(dir,'atendimentos.sqlite'),52), f=ciliaBatchFixture(db)
const old=f.scenarios.list(f.at.id)
migrate(db,53)
writeFileSync(join(dir,'labor-qa.pdf'),pdf(pdfLaborOnlyLines()))
writeFileSync(join(dir,'toro-sintetica.pdf'),privateLayoutPdf({dash:true}))
console.log(JSON.stringify({at:f.at.id,old:old[0].id,dimension:f.batchDimension,toroTitles:privateLayoutTitles}))
db.close()
"""
SNAPSHOT = """
import {DatabaseSync} from 'node:sqlite'
const db=new DatabaseSync(process.argv[1],{readOnly:true})
const rows={}
for(const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()){
 const q='"'+name.replaceAll('"','""')+'"'
 rows[name]=db.prepare('SELECT * FROM '+q).all().map(row=>JSON.stringify(row)).sort()
}
console.log(JSON.stringify({rows,version:db.prepare('SELECT max(version) v FROM schema_migrations').get().v,foreign:db.prepare('PRAGMA foreign_key_check').all(),integrity:db.prepare('PRAGMA integrity_check').get().integrity_check}))
db.close()
"""

def snapshot(h):
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", SNAPSHOT, str(h.folder / "atendimentos.sqlite")], cwd=ROOT, timeout=30
    ))

def preview(response):
    return response.request.method == "POST" and response.url.endswith("/api/central-validacao-cilia")

async def link(doc, page):
    await doc.get_by_text("Vincular Atendimento · simulação genérica", exact=True).click()
    await doc.get_by_label("Buscar Atendimento").fill("ZZZ0Z00")
    await doc.get_by_role("button", name="Buscar", exact=True).click()
    async with page.expect_response(preview) as wait:
        await doc.get_by_role("button", name="ZZZ0Z00", exact=False).click()
    response = await wait.value
    assert response.ok, await response.text()
    result = await response.json()
    assert result["attendance"]["plateComparison"] == "match", result["attendance"]
    return result

async def device(browser, width):
    h = Harness()
    context = None
    try:
        h.check_ports()
        seed = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", SEED, str(h.folder)], cwd=ROOT, timeout=60
        ))
        await h.start_api()
        vite = h.start(["node", "node_modules/vite/bin/vite.js", "--host", "127.0.0.1",
                        "--port", "5173", "--strictPort"], "vite")
        await h.ready(ORIGIN, vite)
        before = snapshot(h)
        assert before["version"] == 53 and before["foreign"] == [] and before["integrity"] == "ok"
        context = await browser.new_context(viewport={"width": width, "height": 900})
        await h.watch(context)
        page = await context.new_page()
        await h.attach(page)
        await page.goto(ORIGIN + "/vendas/validacao-cilia")
        await h.login(page)
        center = page.get_by_role("region", name="Central de Validação Cilia")
        doc = center.get_by_role("region", name="Documento em revisão")
        uploader = center.get_by_label("Adicionar PDFs Cilia")
        async with page.expect_response(preview) as wait:
            await uploader.set_input_files(str(h.folder / "toro-sintetica.pdf"))
        toro = await wait.value
        assert toro.ok, await toro.text()
        extracted = (await toro.json())["pdfSource"]
        assert extracted["reconciliation"]["total"] == "658.50", extracted["issues"]
        assert extracted["reconciliation"]["hours"] is None
        assert extracted["reconciliation"]["undisclosedCharge"] == "verified-zero"
        assert extracted["revisions"][0]["previous"]["struck"] is True
        assert extracted["identity"]["vehicle"]["value"] == "Fiat Toro 2020/2021"
        assert "model" not in extracted["identity"]
        assert extracted["authorization"]["evidence"]["page"] == 2
        assert len(extracted["revisions"]) == 3
        source = doc.get_by_role("region", name="Orçamento de origem Cilia")
        budget_items = source.get_by_role("list", name="Itens extraídos do Cilia").get_by_role("listitem")
        await expect(budget_items).to_have_count(8)
        for index, title in enumerate(seed["toroTitles"]):
            await expect(budget_items.nth(index).get_by_text(title, exact=True)).to_be_visible()
        summary = source.locator(".cv-source-facts")
        await expect(summary.get_by_text("Veículo", exact=True)).to_be_visible()
        await expect(summary.get_by_text("Fiat Toro 2020/2021", exact=True)).to_be_visible()
        await expect(summary.get_by_text("6,80 h · 2 operação(ões) sem tempo divulgado", exact=True)).to_be_visible()
        await expect(summary.get_by_text("Diferença confirmada", exact=True)).to_be_visible()
        for text in ("R$ 658,50 reconciliado", "R$ 58,50", "R$ 600,00", "Não autorizado"):
            await expect(summary.get_by_text(text, exact=True)).to_be_visible()
        await expect(source.get_by_text("Fornecimento: Associação", exact=False)).to_have_count(2)
        await source.get_by_text("Evidências dos valores revisados", exact=True).click()
        await expect(source.locator("del").get_by_text("R$ 58,50", exact=True)).to_have_count(3)
        await expect(doc.get_by_text("Subtotal FUNIX · itens precificados", exact=True)).to_be_visible()
        await expect(doc.locator(".cv-final")).to_have_count(0)
        linked_toro = await link(doc, page)
        assert linked_toro["negotiation"]["target"] is None
        assert any("validação comercial" in b for b in linked_toro["scenario"]["blockers"])
        body = toro.request.post_data_json
        body.update(attendanceId=seed["at"], reviewAttendanceId=seed["at"],
                    attendanceRevision=linked_toro["attendance"]["revision"],
                    context=linked_toro["context"], evidenceSha256=linked_toro["evidenceSha256"],
                    dictionaryRevision=linked_toro["dictionary"]["revision"],
                    reviewSteering=linked_toro["dictionary"]["steering"], createConfirmed=True)
        denied = await context.request.post(toro.url + "/criar-cenario", data=body, headers={"Origin": ORIGIN})
        assert denied.status == 422, await denied.text()
        assert snapshot(h) == before
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        async with page.expect_response(preview) as wait:
            await uploader.set_input_files(str(h.folder / "labor-qa.pdf"))
        first = await wait.value
        await center.get_by_role("button", name="labor-qa.pdf", exact=False).click()
        assert first.ok, await first.text()
        await expect(doc.locator(".cv-overview").first).to_contain_text("R$ 100,05")
        await expect(doc.locator(".cv-final")).to_contain_text("R$ 40,00")
        await expect(doc.get_by_role("button", name="Criar orçamento FUNIX")).to_have_count(0)
        linked = await link(doc, page)
        assert linked["attendance"]["id"] == seed["at"]
        assert linked["scenario"]["blockers"] == [], linked["scenario"]
        create = doc.get_by_role("button", name="Criar orçamento FUNIX", exact=True)
        await expect(create).to_be_enabled()
        quantity = doc.get_by_label("Quantidade nativa", exact=True)
        await quantity.fill("2")
        await expect(create).to_be_disabled()
        async with page.expect_response(preview) as wait:
            await quantity.press("Tab")
        edited = await wait.value
        assert edited.ok, await edited.text()
        assert (await edited.json())["negotiation"]["original"] == "200.1"
        await expect(doc.locator(".cv-overview").first).to_contain_text("R$ 200,10")
        await expect(doc.locator(".cv-final")).to_contain_text("R$ 40,00")
        await expect(create).to_be_enabled()
        assert snapshot(h) == before, "Review must not mutate SQLite"
        assert await center.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
        h.accept_dialogs = False
        await create.click()
        assert snapshot(h) == before, "Cancelled confirmation must not write"
        h.accept_dialogs = True
        async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith("/criar-cenario")) as wait:
            await create.click()
        created = await wait.value
        assert created.status == 201, await created.text()
        applied = await created.json()
        receipt = applied["receipt"]
        assert applied["created"] and receipt["negotiation"]["original"] == "200.1"
        assert receipt["negotiation"]["final"] == "40"
        await expect(doc.get_by_text("Cenário criado:", exact=False)).to_be_visible()
        await expect(doc.get_by_role("link", name="Abrir Atendimento")).to_have_attribute(
            "href", f"/atendimentos/{seed['at']}?comercial=1&aba=resumo&cenario={receipt['scenarioId']}"
        )
        after = snapshot(h)
        assert after["version"] == 53 and after["foreign"] == [] and after["integrity"] == "ok"
        assert len(after["rows"]["cilia_import_receipts"]) == 1
        assert len(after["rows"]["scenarios"]) == len(before["rows"]["scenarios"]) + 1
        for table in ("atendimentos", "budget_versions", "work_orders", "catalog_items", "cilia_dictionary_events"):
            assert before["rows"][table] == after["rows"][table], table
        # Identical HTTP retry must return the same receipt, with no duplicate write.
        retry = await context.request.post(created.url, data=created.request.post_data_json, headers={"Origin": ORIGIN})
        assert retry.status == 200, await retry.text()
        assert (await retry.json())["created"] is False
        assert snapshot(h) == after
        await page.reload()
        async with page.expect_response(preview) as wait:
            await uploader.set_input_files(str(h.folder / "labor-qa.pdf"))
        assert (await wait.value).ok
        await link(doc, page)
        await expect(doc.get_by_text("Cenário criado:", exact=False)).to_be_visible()
        assert snapshot(h) == after
        assert not h.external and not h.page_errors, (h.external, h.page_errors)
        h.mark(f"Cilia Chromium {width}px: Toro complement, write guard, ordinary review and idempotent scenario")
    finally:
        if context:
            await context.close()
        h.cleanup()

async def run():
    import os
    os.environ.update(FUNIX_CILIA_PREVIEW_ENABLED="true", FUNIX_CILIA_DICTIONARY_ENABLED="true",
                      FUNIX_CILIA_DICTIONARY_REMEMBER_ENABLED="false", FUNIX_CILIA_SCENARIO_ENABLED="true")
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, args=["--no-sandbox"])
        try:
            for width in (390, 320, 1440):
                await device(browser, width)
        finally:
            await browser.close()

if __name__ == "__main__":
    asyncio.run(run())
