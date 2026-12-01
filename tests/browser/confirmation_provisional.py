"""Confirmação comercial e edição de veículo com SQLite sintético local."""

import asyncio
import json
import os
from pathlib import Path
import re
import subprocess

import fitz
from playwright.async_api import async_playwright, expect

from m1_atendimentos import Harness, ORIGIN, ROOT


async def run_case(browser, width):
    harness = Harness()
    context = None
    try:
        harness.check_ports()
        script = """
import {openDatabase} from './server/database.ts'
import {commercialFixture} from './server/tests/fixtures/commercial.ts'
import {BudgetRepository} from './server/tests/fixtures/budget-renderer.ts'
const db=openDatabase(process.argv[1])
const f=commercialFixture(db)
const at=f.at.id
const initial=f.atendimentos.get(at,true)
f.atendimentos.update(at,{revision:initial.revision,references:{
  ...initial.references,vehicle:[{id:null,text:'Ford Ka',brand:'Ford',model:'Ka',plate:'QAP1A01'}]
}},true,true)
const budgets=new BudgetRepository(db)
const input={scenarioId:f.scenario.id,negotiation:{mode:'none'}}
const version=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:'synthetic-commercial-os'})
console.log(JSON.stringify({at,version:version.id}))
db.close()
"""
        data = json.loads(subprocess.check_output(
            ["node", "--input-type=module", "-e", script, str(harness.folder / "atendimentos.sqlite")],
            cwd=ROOT, timeout=60
        ))
        await harness.start_api()
        vite = harness.start(["node", "node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1",
                              "--port", "5173", "--strictPort"], "preview")
        await harness.ready(ORIGIN, vite)
        context = await browser.new_context(viewport={"width": width, "height": 900},
                                            is_mobile=width < 600, has_touch=width < 600)
        await harness.watch(context)
        page = await context.new_page()
        await harness.attach(page)
        at = f'/atendimentos/{data["at"]}'
        budget = f'/api{at}/orcamentos/{data["version"]}'
        await page.goto(ORIGIN + at + "?aba=resumo")
        await harness.login(page)
        vehicle = page.get_by_role("region", name="Veículo", exact=True)
        await expect(vehicle.get_by_role("textbox", name="Placa", exact=True)).to_have_count(0)
        await expect(vehicle.get_by_text("QAP1A01", exact=True)).to_be_visible()
        await vehicle.get_by_role("button", name="Editar veículo", exact=True).click()
        await page.get_by_role("button", name="Editar este veículo", exact=True).click()
        editor = page.get_by_role("dialog", name="Editar veículo", exact=True)
        plate = editor.get_by_role("textbox", name="Placa", exact=True)
        await expect(plate).to_have_value("QAP1A01")
        await plate.fill("QAP1A03")
        await page.wait_for_timeout(1000)
        await editor.get_by_role("button", name="Cancelar", exact=True).click()
        await expect(vehicle.get_by_text("QAP1A01", exact=True)).to_be_visible()
        await vehicle.get_by_role("button", name="Editar veículo", exact=True).click()
        await page.get_by_role("button", name="Editar este veículo", exact=True).click()
        await plate.fill("QAP1A02")
        async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith(f'/api/erp/sales/records/{data["at"]}/data')) as update:
            await editor.get_by_role("button", name="Salvar veículo", exact=True).click()
        assert (await update.value).ok
        await expect(editor).to_have_count(0)
        await page.reload()
        await expect(vehicle.get_by_text("QAP1A02", exact=True)).to_be_visible()
        await expect(vehicle.get_by_role("textbox", name="Placa", exact=True)).to_have_count(0)

        await page.goto(ORIGIN + at + "?aba=confirmacao")
        row = page.locator(".budget-history-row")
        await expect(row.get_by_role("button", name="OS ainda não emitida")).to_be_disabled()
        await row.get_by_role("button", name="Registrar consentimento").click()
        await expect(row.get_by_role("button", name="Emitir OS provisória")).to_be_enabled()
        await row.get_by_role("button", name="Emitir OS provisória").click()
        await expect(row.locator('[aria-current="step"]')).to_have_text("Autorizado (provisório)")
        link = row.get_by_role("link", name=re.compile(r"Visualizar OS provisória OS-P-\d+"))
        pdf = await context.request.get(ORIGIN + await link.get_attribute("href"))
        assert pdf.ok
        with fitz.open(stream=await pdf.body(), filetype="pdf") as document:
            contents = " ".join(p.get_text() for p in document)
            assert "PROVISÓRIA" in contents
            assert "QAP1A01" in contents and "QAP1A02" not in contents
        experience = await context.request.get(ORIGIN + "/api" + at + "/experiencia")
        assert experience.ok and (await experience.json())["experience"] is None
        assert (await context.request.get(ORIGIN + budget + "/os")).status == 404
        await page.reload()
        await expect(link).to_be_visible()
        cancel = row.get_by_role("button", name="Cancelar orçamento e OS")
        await expect(cancel).to_have_text("")
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        if os.environ.get("FUNIX_CONFIRMATION_ARTIFACTS"):
            folder = Path(os.environ["FUNIX_CONFIRMATION_ARTIFACTS"])
            folder.mkdir(parents=True, exist_ok=True)
            await page.screenshot(path=folder / f"confirmacao-{width}.png")
        await cancel.click()
        await expect(row).to_have_class(re.compile("is-cancelled"))
        cancelled = await context.request.get(ORIGIN + await link.get_attribute("href"))
        assert cancelled.ok, (cancelled.status, await cancelled.text())
        with fitz.open(stream=await cancelled.body(), filetype="pdf") as document:
            assert "CANCELADO" in " ".join(p.get_text() for p in document)
        assert not harness.external and not harness.page_errors
        harness.mark(f"{width}px: card/modal de veículo, cancelamento, consentimento, OS provisória, persistência e cancelamento")
    finally:
        if context:
            await context.close()
        harness.cleanup()


async def run():
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(
            executable_path=os.environ.get("FUNIX_CHROMIUM", "/usr/bin/chromium"), headless=True, args=["--no-sandbox"]
        )
        try:
            for width in [1440, 390, 320]:
                await run_case(browser, width)
        finally:
            await browser.close()


if __name__ == "__main__":
    asyncio.run(run())
