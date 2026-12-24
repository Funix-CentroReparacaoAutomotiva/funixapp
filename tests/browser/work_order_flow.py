"""FUNIX OS browser acceptance: real local API, Chromium, synthetic SQLite only.

Checks the actual issued-budget screen, explicit authorization, persisted OS,
network uncertainty, re-open and PDF viewer on desktop and narrow touch screens.
Never contacts production, Coda, WhatsApp or an external service.
"""
import asyncio
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import traceback
from pathlib import Path
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import fitz
from playwright.async_api import async_playwright, expect
from m1_atendimentos import Harness, ROOT, ORIGIN
from document_button_colors import color_case
from confirmation_provisional import run_case as confirmation_case

ARTIFACTS = Path(os.environ.get("FUNIX_OS_BROWSER_ARTIFACTS", ROOT / "docs/evidencias/os-browser"))


async def case(browser, label: str, viewport: dict):
    h = Harness()
    ctx = None
    page = None
    marks = []
    # Keep the promised date distinct from the real PDF issue date and the later +7-day forecast.
    promised_date = (datetime.now(ZoneInfo('America/Sao_Paulo')).date() + timedelta(days=21)).isoformat()
    try:
        h.check_ports()
        script = r"""
import {writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {openDatabase} from './server/database.ts'
import {commercialFixture} from './server/tests/fixtures/commercial.ts'
import {BudgetRepository} from './server/tests/fixtures/budget-renderer.ts'
import {identifyForProduction} from './server/tests/fixtures/production.ts'
import {ProductionRepository} from './server/production.ts'
const db=openDatabase(process.argv[1])
const f=commercialFixture(db)
const original=f.atendimentos.update(f.at.id,{revision:f.at.revision,vehicle:'Veículo sintético',plate:'QAO1S01'})
// A second unselected service must never turn into authorized work.
const added=f.commercial.add(f.at.id,{pieceCodes:['alma_para_choque_dianteiro']})
const targetPiece=f.commercial.catalogs().items.find(c=>c.code==='alma_para_choque_dianteiro')
const extra=added.find(d=>d.pieceId===targetPiece?.id)
if(!extra)throw new Error('Missing synthetic secondary piece')
const omittedService=f.commercial.saveCatalog({kind:'servico',name:'NÃO EXECUTAR',status:'validado'})
const omittedDimension=f.commercial.saveCatalog({kind:'dimensao',name:'Dimensão não autorizada',serviceId:omittedService.id,status:'validado'})
f.commercial.updateDiagnosis(f.at.id,extra.id,{revision:extra.revision,services:[
 {serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1',enabled:true},
 {serviceId:omittedService.id,dimensionId:omittedDimension.id,quantity:'1',enabled:false,notes:'NÃO EXECUTAR'}
]})
const b=new BudgetRepository(db)
const request={scenarioId:f.scenario.id,negotiation:{mode:'none'}}
const preview=b.preview(f.at.id,request)
if(!preview.canEmit)throw new Error('Synthetic budget not emittable: '+JSON.stringify(preview.snapshot.calculation.errors))
const emitted=await b.emit(f.at.id,{...request,previewToken:preview.token,idempotencyKey:'synthetic-os-browser-v1'})
const rejected=await b.emit(f.at.id,{...request,previewToken:b.preview(f.at.id,request).token,idempotencyKey:'synthetic-os-browser-rejection'})
identifyForProduction(db,f.at.id)
// Exercise previously consented budgets on mobile; retain combined consent + scheduling on other viewports.
if(process.argv[3]==='mobile390') {
 const production=new ProductionRepository(db)
 for(const id of [emitted.id,rejected.id])production.confirmCommercialConsent(f.at.id,id,{confirmed:true})
}
import {CustomerRepository} from './server/customers.ts'
new CustomerRepository(db).save({kind:'entity',text:'Retirada QA'})
const walkIn=f.atendimentos.create({plate:'QAO1S02',purpose:'commercial',references:{
 person:[{id:null,text:'Cliente avaliação QA'}],vehicle:[{id:null,text:'Veículo avaliação QA',plate:'QAO1S02'}],contact:[{id:null,text:'11987654567'}],payer:[]
}},false,true)
const excluded=emitted.snapshot.calculation.lines.filter(l=>!l.included)
if(!excluded.length)throw new Error('The fixture must contain excluded work')
writeFileSync(process.argv[2],JSON.stringify({
 walkInId:walkIn.id,at:f.at.id,version:emitted.id,budgetNumber:emitted.documentNumber,rejectedNumber:rejected.documentNumber,
 originalCustomer:original.name,originalVehicle:original.vehicle,
 sourceSnapshot:emitted.snapshot,excludedIds:excluded.map(l=>l.id),
 includedIds:emitted.snapshot.calculation.lines.filter(l=>l.included).map(l=>l.id),
 originalPdfSha:createHash('sha256').update(b.pdf(f.at.id,emitted.id)).digest('hex')
}))
db.close()
"""
        subprocess.run(
            ["node", "--input-type=module", "-e", script,
             str(h.folder / "atendimentos.sqlite"), str(h.folder / "ids.json"), label],
            cwd=ROOT, check=True, timeout=60
        )
        ids = json.loads((h.folder / "ids.json").read_text())
        base = "/api/atendimentos/" + ids["at"] + "/orcamentos/" + ids["version"]
        browse = "/atendimentos/" + ids["at"] + "?aba=diagnosticos&tela=orcamentos"
        await h.start_api()
        vite = h.start(
            ["node", "node_modules/vite/bin/vite.js", "preview",
             "--host", "127.0.0.1", "--port", "5173", "--strictPort"], "preview"
        )
        await h.ready(ORIGIN, vite)
        ctx = await browser.new_context(
            viewport=viewport, is_mobile=label != "desktop",
            has_touch=label != "desktop", accept_downloads=True,
            locale="pt-BR", timezone_id="America/Sao_Paulo"
        )
        await h.watch(ctx)
        page = await ctx.new_page()
        await h.attach(page)

        def count_orders():
            with sqlite3.connect(h.folder / "atendimentos.sqlite") as db:
                return db.execute("SELECT COUNT(*) FROM work_orders").fetchone()[0]

        async def get(path):
            r = await ctx.request.get(ORIGIN + path)
            assert r.status == 200, (path, r.status, await r.text())
            return await r.json()

        def mark(message):
            marks.append(message)
            h.mark(label + ": " + message)

        async def shot(name):
            await page.screenshot(
                path=str(ARTIFACTS / (label + "-" + name + ".png")),
                animations="disabled"
            )

        await page.goto(ORIGIN + browse)
        await h.login(page)
        # Keep the promised date distinct from the real issue date, including on CI.
        promised_date = await page.evaluate("new Date(Date.now()+3*86400000).toISOString().slice(0,10)")
        history = page.get_by_role("region", name="Orçamentos emitidos")
        order_row = history.locator(".budget-history-row").filter(
            has=page.get_by_role("link", name="Visualizar orçamento " + ids["budgetNumber"])
        )
        await expect(history.locator(".budget-history-row")).to_have_count(2)
        await expect(order_row.get_by_role("button", name="OS ainda não emitida")).to_be_disabled()
        await expect(order_row.locator(".budget-action-or")).to_have_class(re.compile("budget-action-issued"))
        original_url = page.url
        assert count_orders() == 0
        await history.get_by_role("button", name="Agendar", exact=True).click()
        production = page.get_by_role("region", name="Experiência do Atendimento")
        await production.get_by_role("button", name="Agendar", exact=True).click()
        schedule = production.get_by_role("form", name="Agendamento")
        for field in ["Cliente", "Veículo", "Pagador"]:
            await expect(schedule.get_by_role("combobox", name=field, exact=True)).to_have_count(0)
        await expect(schedule.get_by_label("Finalidade da entrada")).to_have_count(0)
        await schedule.get_by_label("Data agendada", exact=True).fill("2026-11-20")
        if label != "mobile390":
            await schedule.get_by_label("Horário da entrada", exact=False).fill("10:30")
        if label != "mobile390":
            await schedule.get_by_label("Entrega combinada", exact=False).fill(promised_date)
        for number in [ids["budgetNumber"], ids["rejectedNumber"]]:
            await schedule.get_by_role("checkbox", name=re.compile(number)).check()
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert await schedule.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        await shot("01-agendamento")
        await schedule.get_by_role("button", name="Confirmar agendamento").click()
        # Initial scheduling now opens the dedicated Sales Experience.
        # Validate the committed state AND the resulting route, not a transient notice.
        await page.wait_for_url(re.compile(r"/vendas/experiencias/[^/?]+\?aba=dados$"))
        overview_path = "/api/atendimentos/" + ids["at"] + "/experiencia"
        overview = await get(overview_path)
        for budget in overview["budgets"]:
            assert budget["state"] == "consented", budget
            assert sum(event["to"] == "consented" for event in budget["history"]) == 1, budget
        experience = overview["experience"]
        experience_id = experience["id"]
        expected_entry = "2026-11-20" if label == "mobile390" else "2026-11-20T10:30"
        assert experience["scheduledEntry"] == expected_entry
        assert page.url == ORIGIN + "/vendas/experiencias/" + experience_id + "?aba=dados"
        await expect(page.get_by_role("region", name="Identificação e situação")).to_contain_text("20/11/2026")
        await expect(page.get_by_role("region", name="Recepção e entrega")).to_contain_text("Aguardando entrada do veículo")
        assert count_orders() == 0
        mark("agendamento cadastra uma Experiência, abre Vendas e consente duas versões sem emitir OS")

        # The emitted-budget screen still provides the explicit rescheduling form.
        await page.goto(original_url)
        await history.get_by_role("button", name="Agendar", exact=True).click()
        await production.get_by_role("button", name="Editar Experiência ou incluir orçamentos").click()
        await schedule.get_by_label("Data agendada", exact=True).fill("2026-11-21")
        await schedule.get_by_label("Horário da entrada", exact=False).fill("11:30")
        await schedule.get_by_role("button", name="Salvar Experiência").click()
        await expect(production.get_by_text("21/11/2026 às 11:30")).to_be_visible()
        rescheduled = (await get(overview_path))["experience"]
        assert rescheduled["id"] == experience_id
        assert rescheduled["scheduledEntry"] == "2026-11-21T11:30"
        assert count_orders() == 0
        mark("reagendamento atualiza a mesma Experiência")

        workshop_url = ORIGIN + "/oficina/experiencias/" + experience_id
        await page.goto(workshop_url + "?aba=dados")
        await expect(page.get_by_role("button", name="Registrar entrada", exact=True)).to_have_count(0)
        await page.get_by_role("link", name="Registrar entrada em Vendas").click()
        reception = page.get_by_role("region", name="Recepção e entrega")
        await reception.get_by_role("button", name="Registrar entrada").click()
        await reception.get_by_label("Responsável do Comercial").fill("Recepção QA")
        await expect(reception.get_by_label("Data prevista de entrega (opcional)", exact=True)).to_have_value(
            "" if label == "mobile390" else promised_date
        )
        await reception.get_by_role("button", name="Confirmar entrada").click()
        await expect(reception.get_by_text("Entrada registrada em")).to_be_visible()
        if label == "mobile390":
            await expect(reception.get_by_text("Previsão de entrega pendente.")).to_be_visible()
        await expect(reception.get_by_role("button", name="Registrar entrega")).to_be_visible()
        await h.switch_role(ctx, True)
        await page.goto(workshop_url + "?aba=dados")
        await expect(page.locator(".experience-tracker li[aria-current=step]")).to_contain_text("Inspeção de entrada")
        await page.get_by_role("button", name="Vistorias", exact=True).click()

        def budget_card(number):
            return page.locator(".experience-order").filter(has=page.get_by_role("heading", name=number, exact=True))

        rejected = budget_card(ids["rejectedNumber"])
        await rejected.get_by_role("button", name="Reprovar", exact=True).click()
        await rejected.get_by_label("Supervisor", exact=True).fill("Supervisor QA")
        await rejected.get_by_label("Motivo da reprovação").fill("Escopo sintético inviável")
        await rejected.get_by_role("button", name="Confirmar decisão").click()
        await expect(page.get_by_text("Orçamento reprovado e devolvido a Vendas.")).to_be_visible()
        assert count_orders() == 0
        mark("rejeição técnica exige motivo e não gera OS")

        authorized = budget_card(ids["budgetNumber"])
        await authorized.get_by_role("button", name="Aprovar e gerar OS").click()
        await authorized.get_by_label("Supervisor", exact=True).fill("Supervisor QA")
        authorize = authorized.get_by_role("button", name="Confirmar decisão")
        h.accept_dialogs = True
        if label == "mobile390":
            seen = []
            async def lost_response(route):
                seen.append(route.request.post_data_json)
                result = await route.fetch()
                assert result.status == 200, (result.status, await result.text())
                await route.abort("failed")
            await page.route("**/orcamentos/*/autorizacao-tecnica", lost_response)
            await authorize.click()
            await expect(page.get_by_role("alert")).to_contain_text("Não foi possível comunicar")
            await page.unroute("**/orcamentos/*/autorizacao-tecnica", lost_response)
            assert seen == [{"confirmed": True, "operator": "Supervisor QA"}]
            assert count_orders() == 1
            await authorize.click()
            mark("reenvio após resposta perdida retorna a OS do primeiro commit")
        else:
            await authorize.click()
        await expect(page.get_by_text("OS-000001 R01 emitida.", exact=False)).to_be_visible()
        await page.get_by_role("button", name="OSs", exact=True).click()
        await expect(page.get_by_role("heading", name="OS-000001 · R01", exact=True)).to_be_visible()
        await expect(page.get_by_text("Vigente", exact=True)).to_be_visible()
        assert count_orders() == 1
        await shot("01b-experiencia")
        await h.switch_role(ctx)
        await page.goto(original_url)
        await expect(order_row.locator(".budget-action-os")).to_have_class(re.compile("budget-action-issued"))
        mark("autorização técnica emite uma OS vinculada e permite consultá-la")
        order = await get(base + "/os")
        assert order["number"] == "OS-000001"
        assert order["experienceId"] == experience_id
        expected_date = None if label == "mobile390" else promised_date
        assert order["scope"]["deliveryDate"] == expected_date
        assert (await get("/api/atendimentos/" + ids["at"])).get("deliveryDate") == expected_date
        assert order["budgetVersionId"] == ids["version"]
        assert order["authorization"]["operatorId"] is None
        assert order["scope"]["customer"]["name"] == ids["originalCustomer"]
        assert order["scope"]["vehicle"]["plate"] == "QAO1S01"
        assert [x["id"] for x in order["scope"]["lines"]] == ids["includedIds"]
        assert not set(ids["excludedIds"]) & {x["id"] for x in order["scope"]["lines"]}
        scope_text = json.dumps(order["scope"], ensure_ascii=False)
        for forbidden in ['"unit"', '"total"', '"discount"', '"finalUnit"', '"installments"', '"energy"', '"manualPrice"', "NÃO EXECUTAR"]:
            assert forbidden not in scope_text, forbidden
        assert order["scope"]["lines"][0]["stages"][0]["name"] == "Etapa sintética"
        mark("escopo imutável coincide com snapshot emitido, exclui serviços desmarcados e dados financeiros")

        await history.get_by_role("button", name="Agendar", exact=True).click()
        await expect(production.get_by_text("Em operação", exact=True)).to_be_visible()
        await page.goto(ORIGIN + "/operacao")
        await expect(page.get_by_role("heading", name="Em operação", exact=True)).to_be_visible()
        operation_link = page.get_by_role("link", name=re.compile("Veículo sintético"))
        await expect(operation_link).to_be_visible()
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        await operation_link.click()
        await expect(production.get_by_text("Em operação", exact=True)).to_be_visible()
        await expect(production.get_by_role("button", name="Gerar título do restante")).to_be_visible()
        await page.goto(ORIGIN + "/financeiro?nova=receber&experiencia=" + experience_id)
        await expect(page.get_by_label("Experiência (opcional)")).to_have_value(experience_id)
        await expect(page.get_by_label("Contraparte")).to_have_value("Pagador sintético")
        await page.get_by_label("Descrição", exact=True).fill("Reparo sintético")
        await page.get_by_label("Valor (R$)", exact=True).fill("175,49")
        await page.get_by_label("Vencimento", exact=True).fill("2020-01-01")
        await page.get_by_role("button", name="Lançar título").click()
        receivable = page.locator(".fin-title").filter(has=page.get_by_role("heading", name="Reparo sintético"))
        await expect(receivable.get_by_text("Vencido", exact=True)).to_be_visible()
        await receivable.get_by_role("button", name="Registrar recebimento").click()
        await expect(receivable.get_by_label("Valor da baixa (R$)")).to_have_value("175,49")
        today = await page.evaluate("new Intl.DateTimeFormat('en-CA', {timeZone:'America/Sao_Paulo', year:'numeric', month:'2-digit', day:'2-digit'}).format(new Date())")
        await expect(receivable.get_by_label("Data da baixa")).to_have_value(today)
        await receivable.get_by_label("Valor da baixa (R$)").fill("25,49")
        await receivable.get_by_label("Forma de pagamento").select_option("pix")
        await receivable.get_by_role("button", name="Confirmar baixa").click()
        await expect(receivable.locator(".fin-value strong")).to_have_text("R$ 150,00 pendente")
        await receivable.get_by_role("button", name="Registrar recebimento").click()
        await expect(receivable.get_by_label("Valor da baixa (R$)")).to_have_value("150,00")
        await receivable.get_by_label("Forma de pagamento").select_option("pix")
        await receivable.get_by_role("button", name="Confirmar baixa").click()
        await expect(receivable.get_by_text("Quitado", exact=True)).to_be_visible()
        await receivable.get_by_text("Histórico de baixas (2)", exact=True).click()
        partial = receivable.locator(".fin-history-item").filter(has_text="25,49")
        await partial.get_by_role("button", name="Desfazer baixa").click()
        await expect(partial.get_by_text(re.compile("Desfeita"))).to_be_visible()

        await page.goto(ORIGIN + "/financeiro")
        await page.get_by_role("button", name="+ Novo título").click()
        expense_form = page.locator(".fin-form").filter(has=page.get_by_role("heading", name="Novo título"))
        await expense_form.get_by_label("Tipo").select_option("payable")
        await expect(expense_form.get_by_label("Experiência (opcional)")).to_have_value("")
        await expense_form.get_by_label("Contraparte").fill("Fornecedor sintético")
        await expense_form.get_by_label("Descrição").fill("Despesa sintética avulsa")
        await expense_form.get_by_label("Valor (R$)").fill("77,33")
        await expense_form.get_by_role("button", name="Lançar título").click()
        payable = page.locator(".fin-title").filter(has=page.get_by_role("heading", name="Despesa sintética avulsa"))
        await payable.get_by_role("button", name="Registrar pagamento").click()
        await expect(payable.get_by_label("Valor da baixa (R$)")).to_have_value("77,33")
        await payable.get_by_label("Forma de pagamento").select_option("pix")
        await payable.get_by_role("button", name="Confirmar baixa").click()
        await expect(payable.get_by_text("Quitado", exact=True)).to_be_visible()
        await page.goto(ORIGIN + "/financeiro")
        await expect(receivable.locator(".fin-value strong")).to_have_text("R$ 25,49 pendente")
        await expect(payable.get_by_text("Quitado", exact=True)).to_be_visible()
        open_totals = page.get_by_role("region", name="Valores em aberto")
        await expect(open_totals.get_by_text("R$ 25,49", exact=True)).to_be_visible()
        movements = page.get_by_role("region", name="Movimentações registradas")
        await expect(movements.locator(".fin-metric").filter(has_text="Recebimentos")).to_contain_text("R$ 150,00")
        await expect(movements.locator(".fin-metric").filter(has_text="Pagamentos")).to_contain_text("R$ 77,33")
        recorded = await get("/api/financeiro")
        by_kind = {title["kind"]: title for title in recorded["titles"]}
        assert by_kind["receivable"]["experienceId"] == experience_id
        assert by_kind["receivable"]["balanceCents"] == 2549
        assert by_kind["payable"]["experienceId"] is None and by_kind["payable"]["balanceCents"] == 0
        tabs = page.get_by_role("navigation", name="Páginas de Financeiro")
        assert await tabs.get_by_role("link").evaluate_all(
            "buttons => buttons.every(button => button.scrollWidth <= button.clientWidth + 1)"
        )
        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        await shot("01c-financeiro")
        mark("XP abre recebível preenchido, baixas parciais e estorno persistem, despesa avulsa pode ser quitada")

        await h.switch_role(ctx, True)
        await page.goto(workshop_url + "?aba=dados")
        future = await page.evaluate("new Date(Date.now()+7*86400000).toISOString().slice(0,10)")
        await page.get_by_label("Data prevista de entrega", exact=True).fill(future)
        await page.get_by_role("button", name="Salvar previsão").click()
        # Points are now displayed in the planning summary and phase accessibility labels,
        # not as text inside the compact timeline. Wait for the new persisted forecast.
        planning = page.get_by_role("region", name="Andamento do veículo")
        await expect(planning).to_contain_text(re.compile(r"\d+(?:[.,]\d+)? pts distribuídos pelos dias úteis"))
        await expect(planning.locator('.experience-tracker li[data-phase="finished"] time')).to_have_attribute("datetime", future)
        await expect(planning.locator('.experience-tracker li[aria-label*=" pts"]').first).to_be_visible()
        await expect(page.locator('.experience-calendar td[data-delivery="true"]')).to_have_attribute("data-date", future)
        assert (await get("/api/atendimentos/" + ids["at"]))["deliveryDate"] == future
        assert (await get(base + "/os")) == order
        await page.get_by_role("button", name="Atualizar etapa atual").click()
        await page.get_by_label("Etapa real").select_option("finished")
        await page.get_by_label("Responsável", exact=True).fill("Supervisor QA")
        await page.get_by_role("button", name="Atualizar etapa", exact=True).click()
        await expect(page.locator(".experience-tracker li[aria-current=step]")).to_contain_text("Aguardando entrega")
        await h.switch_role(ctx)
        await expect(page.get_by_text("Na oficina", exact=True)).to_be_visible()
        await page.get_by_role("link", name="Registrar entrega em Vendas").click()
        reception = page.get_by_role("region", name="Recepção e entrega")
        await expect(reception.get_by_role("button", name="Registrar entrega")).to_be_visible()
        await reception.get_by_role("button", name="Registrar entrega").click()
        await reception.get_by_label("Responsável do Comercial").fill("Entrega QA")
        await reception.get_by_label("Entidade que retirou").select_option(label="Retirada QA")
        await reception.get_by_role("button", name="Confirmar entrega").click()
        await expect(reception.get_by_text("Entregue ao cliente em")).to_be_visible()
        await page.goto(workshop_url + "?aba=dados")
        await expect(page.get_by_text("Entregue", exact=True).first).to_be_visible()
        await page.goto(ORIGIN + "/operacao")
        await expect(page.get_by_role("heading", name="Em operação", exact=True)).to_have_count(0)
        await page.goto(original_url)
        mark("Comercial registra presença e entrega, Oficina registra conclusão; programação preservada")

        pdf = await ctx.request.get(ORIGIN + base + "/os/pdf")
        assert pdf.status == 200
        assert "application/pdf" in pdf.headers["content-type"]
        assert "inline" in pdf.headers["content-disposition"]
        pdf_bytes = await pdf.body()
        assert pdf_bytes.startswith(b"%PDF-1.7")
        assert b"%%EOF" in pdf_bytes[-1024:]
        assert len(pdf_bytes) > 500
        pdf_sha = hashlib.sha256(pdf_bytes).hexdigest()
        # Preserve one real output for A4 render review, without embedding a fixture in git.
        if label == "desktop":
            (ARTIFACTS / "os-sintetica-a4.pdf").write_bytes(pdf_bytes)
            (ARTIFACTS / "os-sintetica-escopo.json").write_text(
                json.dumps(order, ensure_ascii=False, indent=2) + "\\n", encoding="utf-8"
            )
        await shot("02-detalhe-os")
        async with page.expect_popup() as popup_event:
            await history.get_by_role("link", name="Visualizar OS-000001").click()
        popup = await popup_event.value
        await popup.wait_for_url("**/os/pdf", timeout=12000)
        await popup.close()
        mark("botão Ver OS abre PDF operacional na guia de visualização/impressão")

        # The commercial history links the approved OS without restoring direct creation.
        await expect(page).to_have_url(original_url)
        await expect(history.locator(".budget-history-row")).to_have_count(2)
        await expect(history.get_by_role("link", name="Visualizar OS-000001")).to_be_visible()
        await expect(history.get_by_role("button", name="Criar OS")).to_have_count(0)
        await shot("03-lista-depois")
        assert count_orders() == 1
        mark("lista oferece a visualização da OS após autorização técnica")

        # Change live Atendimento via the real API; neither order nor historical PDF changes.
        record = await get("/api/atendimentos/" + ids["at"])
        changed = await ctx.request.patch(
            ORIGIN + "/api/atendimentos/" + ids["at"],
            headers={"Origin": ORIGIN},
            data={"revision": record["revision"], "name": "Cliente sintético alterado"}
        )
        assert changed.status == 200, await changed.text()
        await page.reload()
        await expect(history.get_by_role("link", name="Visualizar OS-000001")).to_be_visible()
        again = await get(base + "/os")
        assert again == order
        pdf_again = await ctx.request.get(ORIGIN + base + "/os/pdf")
        assert hashlib.sha256(await pdf_again.body()).hexdigest() == pdf_sha
        source_pdf = await ctx.request.get(ORIGIN + base + "/pdf")
        assert hashlib.sha256(await source_pdf.body()).hexdigest() == ids["originalPdfSha"]
        assert count_orders() == 1
        mark("reabrir Atendimento e mudar cliente não altera OS nem PDF comercial histórico")

        assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (
            viewport, await page.evaluate("({scroll:document.documentElement.scrollWidth,width:innerWidth})")
        )
        row = order_row
        controls = [
            row.locator(".budget-history-open"),
            row.locator(".budget-action-or"),
            row.locator(".budget-action-os"),
            row.locator(".budget-action-cancel")
        ]
        bounds = [await item.bounding_box() for item in controls]
        assert all(b and b["width"] > 0 and b["height"] > 0 for b in bounds), bounds
        # On 320px the action group wraps below the document identity.
        for i, a in enumerate(bounds):
            assert a["x"] >= 0 and a["x"] + a["width"] <= viewport["width"] + 1, (i, a, viewport)
            for b in bounds[i + 1:]:
                overlap_x = min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"])
                overlap_y = min(a["y"] + a["height"], b["y"] + b["height"]) - max(a["y"], b["y"])
                assert overlap_x <= 1 or overlap_y <= 1, (a, b)
        assert not h.external and not h.page_errors, (h.external, h.page_errors)
        mark("layout sem rolagem horizontal nem colisão dos controles; sem erros JS ou tráfego externo")

        # The new planning date is live. The original OS/PDF is immutable and no R02 is emitted.
        def pdf_text(data):
            with fitz.open(stream=data, filetype="pdf") as document:
                return " ".join(p.get_text() for p in document)

        # Creation/authorization may occur on the same date as the fixture.
        # Assert the frozen delivery field itself, not dates elsewhere in the PDF.
        delivery_label = "/".join(reversed(expected_date.split("-"))) if expected_date else "—"
        delivery_fields = re.findall(r"(?m)^Data prevista de entrega:\s*([^\n]+)", pdf_text(pdf_bytes))
        assert [value.strip() for value in delivery_fields] == [delivery_label], delivery_fields
        assert "R01" in pdf_text(pdf_bytes) and "R02" not in pdf_text(pdf_bytes)
        assert count_orders() == 1
        assert len(await get(base + "/os/revisoes")) == 1
        assert (await (await ctx.request.get(ORIGIN + base + "/os/pdf")).body()) == pdf_bytes
        await expect(history.get_by_role("button", name="Emitir nova revisão")).to_have_count(0)
        assert not h.external and not h.page_errors, (h.external, h.page_errors)
        mark("replanejamento não cria revisão da OS; PDF e OR preservados")

        # #475: this experience still has an active receipt and an open receivable.
        # A rejected cancellation must not modify finance, documents or lifecycle.
        finance_before = await get("/api/financeiro")
        experience_before = await get(overview_path)
        order_before = await get(base + "/os")
        revisions_before = await get(base + "/os/revisoes")
        async with page.expect_response(lambda r: r.request.method == "POST" and r.url.endswith(base + "/cancelamento")) as cancelled_response:
            await order_row.get_by_role("button", name="Cancelar orçamento e OS").click()
        response = await cancelled_response.value
        assert response.status == 409, (response.status, await response.text())
        error = (await response.json())["error"]
        assert error["code"] == "BUDGET_FINANCIAL_RECONCILIATION_REQUIRED", error
        assert "Regularize as pendências financeiras" in error["message"], error
        await expect(history.get_by_role("alert").filter(has_text=error["message"])).to_be_visible()
        await expect(order_row).not_to_have_class(re.compile("is-cancelled"))
        await expect(order_row.locator(".budget-action-or")).to_have_class(re.compile("budget-action-issued"))
        await expect(order_row.locator(".budget-action-os")).to_have_class(re.compile("budget-action-issued"))
        await shot("04-cancelamento-financeiro-bloqueado")
        await page.reload()
        await expect(order_row.locator(".budget-action-or")).to_have_class(re.compile("budget-action-issued"))
        await expect(order_row.locator(".budget-action-os")).to_have_class(re.compile("budget-action-issued"))
        await expect(order_row).not_to_have_class(re.compile("is-cancelled"))
        assert await get("/api/financeiro") == finance_before
        assert await get(overview_path) == experience_before
        assert await get(base + "/os") == order_before
        assert await get(base + "/os/revisoes") == revisions_before
        assert hashlib.sha256(await (await ctx.request.get(ORIGIN + base + "/os/pdf")).body()).hexdigest() == pdf_sha
        assert hashlib.sha256(await (await ctx.request.get(ORIGIN + base + "/pdf")).body()).hexdigest() == ids["originalPdfSha"]
        assert count_orders() == 1
        mark("cancelamento com efeitos financeiros bloqueado no backend, mensagem visível e documentos e financeiro preservados após reload")

        await page.goto(ORIGIN + "/atendimentos/" + ids["walkInId"] + "?aba=resumo")
        await page.get_by_role("button", name="Experiência do Atendimento").click()
        await production.get_by_role("button", name="Dar entrada").click()
        await schedule.get_by_label("Responsável pela entrada").fill("Recepção QA")
        await schedule.get_by_role("button", name="Confirmar entrada").click()
        await page.wait_for_url(re.compile(r"/vendas/experiencias/[^/?]+\?aba=dados$"))
        url = "/api/atendimentos/" + ids["walkInId"] + "/experiencia"
        walk_in = await get(url)
        assert walk_in["budgets"] == [] and walk_in["experience"]["scheduledEntry"] == ""
        assert walk_in["experience"]["inOperation"] is True
        handoff = page.get_by_role("region", name="Recepção e entrega")
        await expect(handoff).to_contain_text("Entrada registrada em")
        assert walk_in["experience"]["entryPurpose"] is None
        await expect(handoff).not_to_contain_text("Aguardando orçamento com aceite comercial")
        assert (await get(url))["experience"]["inOperation"] is True
        assert count_orders() == 1
        mark("avaliação sem orçamento nem data agendada entra no pátio após confirmação explícita")

    except Exception as exc:
        if page:
            try:
                await page.screenshot(path=str(ARTIFACTS / (label + "-failure.png")), timeout=3000)
            except Exception:
                pass
        h.results.append({"name": label + ": FAIL", "pass": False, "error": str(exc),
                          "traceback": traceback.format_exc()})
        raise
    finally:
        (ARTIFACTS / (label + "-resultados.json")).write_text(
            json.dumps({"synthetic": True, "viewport": viewport, "results": h.results,
                        "external": h.external, "pageErrors": h.page_errors}, ensure_ascii=False, indent=2) + "\n"
        )
        if ctx:
            await ctx.close()
        h.cleanup()


async def run():
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=os.environ.get("FUNIX_CHROMIUM", "/usr/bin/chromium"),
                                          headless=True, args=["--no-sandbox"])
        try:
            for label, viewport in [
                ("desktop", {"width": 1440, "height": 1000}),
                ("mobile390", {"width": 390, "height": 844}),
                ("mobile320", {"width": 320, "height": 844})
            ]:
                await case(browser, label, viewport)
                await color_case(browser, label, viewport, ARTIFACTS)
                await confirmation_case(browser, viewport["width"])
        finally:
            await browser.close()


if __name__ == "__main__":
    asyncio.run(run())
