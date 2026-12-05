"""Synthetic end-to-end creation of isolated Cilia scenarios. No real attachments."""
import asyncio
import json
import os
import subprocess

from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ORIGIN, ROOT


async def device(browser, width):
    h = Harness()
    h.check_ports()
    ctx = None
    try:
        seed = """
import {openDatabase} from './server/database.ts'
import {commercialFixture} from './server/tests/fixtures/commercial.ts'
import {xml,pdf,pdfLines,pdfSummaryLines,pdfHourlyRateLines,pdfReconciledLaborLines} from './server/tests/fixtures/cilia-preview.ts'
import {writeFileSync} from 'node:fs'
import {CILIA_HOURLY_NATIVE_SERVICES,ciliaHourlyLabels} from './shared/cilia-hourly.ts'
const db=openDatabase(process.argv[1]),f=commercialFixture(db)
f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
const groupDimensions={}
const config=f.pricing.get().config
for(const [key,id] of Object.entries(CILIA_HOURLY_NATIVE_SERVICES)){
 db.prepare("INSERT INTO catalog_items(id,kind,code,name,status,source,suggestion,side,service_id,active,revision,created_at,updated_at) SELECT ?,kind,code,?,status,source,suggestion,side,service_id,active,revision,created_at,updated_at FROM catalog_items WHERE id=?").run(id,ciliaHourlyLabels[key],f.service.id)
 const dim=f.commercial.saveCatalog({kind:'dimensao',name:'Dimensão agrupada QA '+key,serviceId:id,status:'validado'})
 groupDimensions[key]=dim.id
 const copy=structuredClone(config.services[0]);copy.serviceId=id;copy.dimensions[0].dimensionId=dim.id;config.services.push(copy)
}
f.pricing.save({revision:f.pricing.get().revision,config})
const diag=f.commercial.saveCatalog({kind:'diagnostico',name:'Diagnóstico observado QA',status:'validado'})
db.prepare("INSERT INTO diagnosis_recommendations(id,source_table,source_row_id,diagnosis_id,intensity,service_id,dimension_id,selected_by_default,status,reason) VALUES('qa-cilia-rule','qa','qa',?,'moderado',?,?,1,'valid',NULL)").run(diag.id,CILIA_HOURLY_NATIVE_SERVICES.assembly,groupDimensions.assembly)
const unavailable=f.commercial.saveCatalog({kind:'dimensao',name:'Sem etapas QA',serviceId:f.service.id,status:'validado'})
writeFileSync(process.argv[2],xml())
const lines=pdfLines().map(l=>l.startsWith('P 0,80')?'T 0,50 P 0,80'.padEnd(30)+l.slice(30):l)
const parent=lines.find(l=>l.startsWith('T 0,50'))
const alias='R&I 0,25'.padEnd(30)+parent.slice(30,40)+'QA-ALIAS'.padEnd(24)+'DOBRADIÇA DIR DO CAPÔ'.padEnd(46)+parent.slice(110)
lines.splice(lines.length-1,0,alias,'')
writeFileSync(process.argv[3],pdf([...pdfHourlyRateLines(),...lines,...pdfSummaryLines()]))
writeFileSync(process.argv[4],pdf(pdfReconciledLaborLines()))
console.log(JSON.stringify({at:f.at.id,service:f.service.id,paintService:CILIA_HOURLY_NATIVE_SERVICES.paint,dimension:f.dimension.id,original:f.scenario.id,originalLine:f.item.services[0].id,unavailable:unavailable.id,groupDimensions,diagnosis:diag.id}))
db.close()
"""
        xml_file, pdf_file = h.folder / "qa-cilia.xml", h.folder / "qa-cilia-partial.pdf"
        verified_pdf_file = h.folder / "qa-cilia-reconciled.pdf"
        data = json.loads(subprocess.check_output([
            "node", "--input-type=module", "-e", seed,
            str(h.folder / "atendimentos.sqlite"), str(xml_file), str(pdf_file), str(verified_pdf_file)
        ], cwd=ROOT, timeout=60))
        await h.start_api()
        vite = h.start(["node", "node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1",
                        "--port", "5173", "--strictPort"], "preview")
        await h.ready(ORIGIN, vite)
        route = f'/atendimentos/{data["at"]}'
        api = ORIGIN + "/api" + route
        ctx = await browser.new_context(viewport={"width": width, "height": 900},
                                        is_mobile=width < 600, has_touch=width < 600)
        await h.watch(ctx)
        page = await ctx.new_page()
        await h.attach(page)
        await page.goto(ORIGIN + route + "?aba=diagnosticos&tela=orcamentos")
        await h.login(page)

        async def read(path):
            response = await ctx.request.get(api + path)
            assert response.ok, (path, response.status)
            return await response.json()

        before = await read("/cenarios")
        originals = await read("/orcamentos")
        original_total = next(c["total"] for c in before["calculations"] if c["scenarioId"] == data["original"])
        panel = page.get_by_role("region", name="Importação Cilia")
        assert (await read("/importar-cilia"))["canApply"] is True

        async def review(file, partial=False):
            await panel.get_by_role("button", name="Importar orçamento Cilia").click()
            await panel.get_by_label("Arquivo Cilia").set_input_files(str(file))
            await panel.get_by_label("Posição do volante").select_option("left")
            await panel.get_by_role("button", name="Conferir prévia").click()
            if partial:
                summary = panel.get_by_role("region", name="Resumo financeiro do PDF")
                await expect(summary.get_by_text("Aritmética do resumo conciliada.", exact=False)).to_be_visible()
                await expect(summary.get_by_text("R$ 800,00", exact=True)).to_be_visible()
                await expect(summary.get_by_text("R$ 700,00", exact=True)).to_be_visible()
                labor = panel.get_by_role("region", name="Conciliação de mão de obra do PDF")
                await expect(labor.get_by_text("A mão de obra requer conferência.")).to_be_visible()
                hourly = panel.get_by_role("region", name="Referência comercial Cilia")
                await hourly.get_by_role("button", name="Conferir horas e agrupamentos Cilia").click()
                await expect(hourly.get_by_text("Tarifas explícitas lidas", exact=False)).to_be_visible()
                await expect(hourly.get_by_text("Referência Cilia · 3 operações", exact=True).locator("..").get_by_text("R$ 70,00", exact=True)).to_be_visible()
                await expect(hourly.get_by_role("textbox")).to_have_count(0)
                await expect(hourly.get_by_role("button", name="Usar tarifas Cilia como hipótese")).to_have_count(0)
                grouping = hourly.get_by_role("region", name="Agrupar operações nas peças FUNIX")
                await expect(grouping.get_by_text("3/3", exact=True)).to_be_visible()
                await grouping.get_by_text("Ver composição por peça e serviço (2)", exact=True).click()
                await expect(grouping.get_by_text("Capô · Montagem", exact=True)).to_be_visible()
                await expect(grouping.get_by_text("Capô · Pintura", exact=True)).to_be_visible()
                await expect(panel.get_by_role("button", name="Criar cenário Cilia")).to_have_count(0)
                assert await read("/orcamentos") == originals
                await grouping.get_by_role("button", name="Preparar 2 grupos para revisão").click()
                await expect(grouping.get_by_role("button", name="Preparar 2 grupos para revisão")).to_be_disabled()
                editor = panel.get_by_role("region", name="Revisão técnica Cilia")
                groups = editor.get_by_role("region", name="Dimensionamento por peça e serviço")
                assembly = groups.get_by_role("group", name="Capô · Montagem")
                paint = groups.get_by_role("group", name="Capô · Pintura")
                await expect(assembly.get_by_text("Operações de origem (2)", exact=True)).to_be_visible()
                await expect(assembly.get_by_label("Dimensão FUNIX")).to_have_value("")
                await expect(assembly.get_by_label("Quantidade nativa")).to_have_value("")
                await expect(paint.get_by_label("Dimensão FUNIX")).to_have_value("")
                await expect(editor.get_by_role("button", name="Simular composição FUNIX")).to_be_disabled()
                await editor.get_by_label("Conferi o veículo e o arquivo para esta simulação").check()
                await expect(editor.get_by_role("button", name="Simular composição FUNIX")).to_be_disabled()
                await paint.get_by_label("Incluir grupo na simulação").uncheck()
                await expect(assembly.get_by_text("Referência técnica Cilia:", exact=True).locator("..")).to_contain_text("0,75 h")
                await assembly.get_by_text("Consultar padrão técnico FUNIX (opcional)", exact=True).click()
                await assembly.get_by_label("Diagnóstico observado").select_option(data["diagnosis"])
                await assembly.get_by_label("Intensidade observada").select_option("moderado")
                await expect(assembly.get_by_label("Dimensão FUNIX")).to_have_value("")
                await assembly.get_by_role("button", name="Usar dimensão Dimensão agrupada QA assembly").click()
                await expect(assembly.get_by_label("Dimensão FUNIX")).to_have_value(data["groupDimensions"]["assembly"])
                await expect(assembly.get_by_label("Quantidade nativa")).to_have_value("")
                await expect(assembly.get_by_label("Justificativa técnica do grupo")).to_have_value("")
                await assembly.get_by_label("Quantidade nativa").fill("1")
                await expect(editor.get_by_role("button", name="Simular composição FUNIX")).to_be_disabled()
                await assembly.get_by_label("Justificativa técnica do grupo").fill("Avaliação exclusivamente sintética")
                await expect(editor.get_by_role("button", name="Simular composição FUNIX")).to_be_disabled()
                await assembly.get_by_label("Justificativa do vínculo — DOBRADIÇA DIR DO CAPÔ").fill("Mesmo elemento no ensaio sintético")
                await expect(editor.get_by_role("button", name="Simular composição FUNIX")).to_be_enabled()
                assert await read("/orcamentos") == originals
                await hourly.get_by_role("button", name="Ocultar referência Cilia").click()
            else:
                await panel.get_by_role("button", name="Revisar composição FUNIX").click()
                editor = panel.get_by_role("region", name="Revisão técnica Cilia")
                await editor.get_by_label("Conferi o veículo e o arquivo para esta simulação").check()
                await editor.get_by_label("Simular esta operação").first.check()
                await editor.get_by_label("Serviço FUNIX", exact=False).select_option(data["service"])
                dimensions = editor.get_by_label("Dimensão FUNIX", exact=False)
                assert await dimensions.locator('option[value="%s"]' % data["unavailable"]).evaluate('option => option.disabled')
                await expect(dimensions.locator('option[value="%s"]' % data["unavailable"])).to_have_text("Sem etapas QA · Sem etapas configuradas")
                await dimensions.select_option(data["dimension"])
                await editor.get_by_label("Quantidade nativa").fill("1")
                await editor.get_by_label("Justificativa técnica", exact=False).fill("Revisão exclusivamente sintética")
            await editor.get_by_role("button", name="Simular composição FUNIX").click()
            simulation = editor.get_by_role("region", name="Simulação financeira FUNIX").first
            await expect(simulation.get_by_text("Total simulado", exact=True).locator("..").get_by_text("R$ 100,05", exact=True)).to_be_visible()
            if partial:
                await expect(simulation.get_by_text("Referência do PDF · resumo conciliado", exact=True)).to_be_visible()
                await expect(simulation.get_by_text("Nenhuma diferença de peças/total nem desconto calculado.", exact=False)).to_be_visible()
                await expect(simulation.get_by_text("Capô · Montagem", exact=True)).to_have_count(1)
                await expect(simulation.get_by_text("Diferenças · FUNIX menos Cilia", exact=True)).to_have_count(0)
                await expect(simulation.get_by_role("region", name="Aderência de mão de obra do PDF")).to_have_count(0)
            apply = editor.get_by_role("region", name="Criar cenário Cilia")
            create = apply.get_by_role("button", name="Criar cenário Cilia")
            confirm = apply.get_by_label("Confirmo a composição", exact=False)
            await expect(create).to_be_disabled()
            if partial:
                reasons = apply.get_by_placeholder("Motivo da exclusão")
                await expect(reasons).to_have_count(2)
                await expect(confirm).to_be_disabled()
                await reasons.nth(0).fill("Operação fora do ensaio sintético")
                await expect(confirm).to_be_disabled()
                await reasons.nth(1).fill("Componente não cotado neste ensaio")
            if partial:
                # The optional sampling declaration is off by default. This grouped
                # repair was assisted, so it must not become an independent label.
                await editor.get_by_text("Registrar avaliações independentes (opcional)", exact=False).click()
                independent = editor.get_by_label("Capô · Montagem · Dimensão agrupada QA assembly · Qtd. 1", exact=True)
                await expect(independent).not_to_be_checked()
            await confirm.check()
            await expect(create).to_be_enabled()
            assert await panel.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
            assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1")
            await create.click()
            await expect(page.get_by_text("Cenário Cilia disponível. Confira no diagnóstico antes de emitir.", exact=True)).to_be_visible(timeout=15000)
            # Selection remounts the budget view. Verify persisted history after the remount.
            await expect(panel.get_by_role("button", name="Importar orçamento Cilia")).to_be_enabled()

        await review(xml_file)
        receipts = await read("/importar-cilia/recibos")
        assert len(receipts) == 1 and receipts[0]["scope"] == "complete" and receipts[0]["originalTotal"] == "100.05"
        first = receipts[0]["scenarioId"]
        await review(pdf_file, partial=True)
        receipts = await read("/importar-cilia/recibos")
        assert len(receipts) == 2
        partial = next(r for r in receipts if r["scope"] == "reviewed-partial")
        assert partial["excludedCount"] == 2 and partial["originalTotal"] == "100.05"
        after = await read("/cenarios")
        assert len(after["scenarios"]) == 3
        old = next(s for s in after["scenarios"] if s["id"] == data["original"])
        assert old["serviceFlags"][data["originalLine"]] is True
        assert next(c["total"] for c in after["calculations"] if c["scenarioId"] == old["id"]) == original_total
        for imported in (first, partial["scenarioId"]):
            scenario = next(s for s in after["scenarios"] if s["id"] == imported)
            assert scenario["serviceFlags"][data["originalLine"]] is False
            chosen = [k for k, enabled in scenario["serviceFlags"].items() if enabled]
            assert len(chosen) == 1 and old["serviceFlags"][chosen[0]] is False
            assert next(c["total"] for c in after["calculations"] if c["scenarioId"] == imported) == "100.05"
        assert await read("/orcamentos") == originals
        await panel.get_by_role("button", name="Importar orçamento Cilia").click()
        await panel.get_by_text("Importações anteriores (2)", exact=True).click()
        await expect(panel.get_by_text("1 serviços · 0 componentes · 2 exclusões", exact=False)).to_be_visible()
        await expect(panel.get_by_role("button", name="Abrir cenário")).to_have_count(2)
        # Fully reconciled PDF: prove plate + labor-only comparison without
        # emitting or creating another scenario.
        await panel.get_by_label("Arquivo Cilia").set_input_files(str(verified_pdf_file))
        await panel.get_by_label("Posição do volante").select_option("left")
        await panel.get_by_role("button", name="Conferir prévia").click()
        await expect(panel.get_by_text("Placas coincidentes", exact=False)).to_be_visible()
        labor = panel.get_by_role("region", name="Conciliação de mão de obra do PDF")
        await expect(labor.get_by_text("Todas as operações conciliadas exatamente", exact=False)).to_be_visible()
        await panel.get_by_role("button", name="Revisar composição FUNIX").click()
        editor = panel.get_by_role("region", name="Revisão técnica Cilia")
        await editor.get_by_label("Conferi o veículo e o arquivo para esta simulação").check()
        await editor.get_by_label("Simular esta operação").first.check()
        await editor.get_by_label("Serviço FUNIX", exact=False).select_option(data["paintService"])
        await editor.get_by_label("Dimensão FUNIX", exact=False).select_option(data["groupDimensions"]["paint"])
        await editor.get_by_label("Quantidade nativa").fill("1")
        await editor.get_by_label("Justificativa técnica", exact=False).fill("Revisão sintética")
        await editor.get_by_role("button", name="Simular composição FUNIX").click()
        labor_comparison = editor.get_by_role("region", name="Aderência de mão de obra do PDF")
        await expect(labor_comparison.get_by_text("39,98%", exact=True)).to_be_visible()
        await expect(editor.get_by_text("Diferenças · FUNIX menos Cilia", exact=True)).to_have_count(0)
        assert await read("/orcamentos") == originals
        assert len(await read("/importar-cilia/recibos")) == 2
        assert len([r for r in h.api_requests if r["method"] == "POST" and r["path"].endswith("/importar-cilia/aplicar")]) == 2
        assert not h.external and not h.page_errors, (h.external, h.page_errors)
        h.mark(f"{width}px: XML completo, PDF parcial, confirmação/exclusões, seleção, recibos e cenários isolados")
    finally:
        if ctx is not None:
            await ctx.close()
        h.cleanup()


async def run():
    old = {k: os.environ.get(k) for k in ("FUNIX_CILIA_PREVIEW_ENABLED", "FUNIX_CILIA_APPLY_ENABLED")}
    os.environ.update({"FUNIX_CILIA_PREVIEW_ENABLED": "true", "FUNIX_CILIA_APPLY_ENABLED": "true"})
    try:
        async with async_playwright() as p:
            options = {"executable_path": os.environ["CHROMIUM_EXECUTABLE"]} if "CHROMIUM_EXECUTABLE" in os.environ else {}
            browser = await p.chromium.launch(**options, args=["--no-sandbox"])
            try:
                for width in (1440, 390, 320):
                    await device(browser, width)
            finally:
                await browser.close()
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


if __name__ == "__main__":
    asyncio.run(run())
