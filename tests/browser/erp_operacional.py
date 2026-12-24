"""Validate the integrated ERP with a synthetic SQLite database and Chromium."""

import asyncio
import os
from pathlib import Path
from uuid import uuid4

from playwright.async_api import async_playwright, expect

from m1_atendimentos import Harness, ORIGIN

ROUTES = [
    ("/tarefas/painel", "Painel de tarefas"), ("/tarefas/catalogo", "Catálogo de tarefas"),
    ("/vendas/funil", "Funil de vendas"), ("/vendas/desempenho", "Desempenho"),
    ("/vendas/acompanhamento", "Acompanhamento de veículos"),
    ("/oficina/patio", "Pátio"), ("/oficina/planejamento", "Planejamento da produção"),
    ("/estoque/insumos", "Insumos"), ("/estoque/tintas", "Tintas"), ("/estoque/movimentacoes", "Movimentações"),
    ("/financeiro/contas-a-receber", "Contas a receber"), ("/financeiro/contas-a-pagar", "Contas a pagar"),
    ("/financeiro/fluxo-de-caixa", "Fluxo de caixa"),
    ("/biblioteca/historico", "Histórico de experiências"), ("/gestao/sac", "SAC"),
]


async def run():
    harness = Harness()
    destination = os.environ.get("FUNIX_ERP_EVIDENCE")
    evidence = Path(destination) if destination else None
    if evidence:
        evidence.mkdir(parents=True, exist_ok=True)
    try:
        harness.check_ports()
        await harness.start_api()
        seed = harness.start(["node", "--input-type=module", "-e", """
import {randomUUID} from 'node:crypto'
import {openDatabase} from './server/database.ts'
import {AtendimentoRepository} from './server/atendimentos.ts'
import {commercialFixture} from './server/tests/fixtures/commercial.ts'
import {enterForProduction,identifyForProduction,scheduleInput} from './server/tests/fixtures/production.ts'
import {BudgetRepository} from './server/tests/fixtures/budget-renderer.ts'
import {ProductionRepository} from './server/production.ts'
import {handleWorkshop} from './server/erp/workshop.ts'
const db = openDatabase(process.env.FUNIX_DATABASE_PATH,48)
import {CustomerRepository} from './server/customers.ts'
new CustomerRepository(db).save({kind:'entity',text:'Retirada QA'})
const repo = new AtendimentoRepository(db)
const insert = db.prepare(`INSERT INTO production_experiences
  (id, atendimento_id, customer_json, vehicle_json, payer_json, scheduled_entry, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
const timestamp = new Date().toISOString()
for (let i = 1; i < 15; i++) {
  const name = 'Cliente sintético ' + i
  const model = 'Modelo QA ' + i
  const at = repo.create({name, phone:"11987654123", vehicle: model, model, plate:'QAQ1A' + String(i).padStart(2,'0')})
  const ref = text => JSON.stringify({id:null, text})
  insert.run(randomUUID(), at.id, ref(name), ref(model), ref(name), timestamp.slice(0,10), timestamp, timestamp)
}
const fixture=commercialFixture(db)
identifyForProduction(db,fixture.at.id)
const budgets=new BudgetRepository(db)
const input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'}}
const version=await budgets.emit(fixture.at.id,{...input,previewToken:budgets.preview(fixture.at.id,input).token,idempotencyKey:randomUUID()})
const production=new ProductionRepository(db)
production.schedule(fixture.at.id,scheduleInput(db,fixture.at.id,[version.id]))
enterForProduction(db,fixture.at.id)
production.authorize(fixture.at.id,version.id,{confirmed:true,operator:'Supervisor QA'})
const call=(path,body,query='')=>handleWorkshop({db,path,method:body?'POST':'GET',query:new URLSearchParams(query),body,now:()=>Date.now()})
const source=call('/planning').sources[0]
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date())
const monday=new Date(Date.parse(today+'T00:00:00Z')-((new Date(today+'T00:00:00Z').getUTCDay()+6)%7)*86400000).toISOString().slice(0,10)
const wednesday=new Date(Date.parse(monday)+2*86400000).toISOString().slice(0,10)
call('/planning/setup',{action:'mapping',stageId:source.stageId,phase:'preparation'})
call('/planning/setup',{action:'resource',id:'resource',name:'Preparação QA',dailyEnergy:'4',exclusive:false})
call('/planning/segment',{sourceId:source.id,resourceId:'resource',start:monday,end:wednesday,priority:100,revision:0})
// Independent canonical fixture for the browser's entry-to-departure test.
const at=repo.create({name:'Cliente sintético 0',phone:'11987654009',vehicle:'Modelo QA 0',model:'Modelo QA 0',plate:'QAQ1A00',purpose:'commercial'})
identifyForProduction(db,at.id)
fixture.pricing.saveSettings(at.id,{revision:fixture.pricing.settings(at.id).revision,tableId:'table',colorId:'color',riskId:'risk',mrId:'mr'})
const item=fixture.commercial.add(at.id,{pieceCodes:['capo']})[0]
fixture.commercial.updateDiagnosis(at.id,item.id,{revision:item.revision,services:[{serviceId:fixture.service.id,dimensionId:fixture.dimension.id,quantity:'1'}]})
const yardInput={scenarioId:fixture.scenarios.list(at.id)[0].id,negotiation:{mode:'none'}}
const yardBudget=await budgets.emit(at.id,{...yardInput,previewToken:budgets.preview(at.id,yardInput).token,idempotencyKey:randomUUID()})
production.schedule(at.id,scheduleInput(db,at.id,[yardBudget.id]))
db.close()
"""], "seed-erp")
        assert await asyncio.to_thread(seed.wait, 12) == 0
        vite = harness.start(["node", "node_modules/vite/bin/vite.js", "--port", "5173", "--strictPort"], "vite")
        await harness.ready(ORIGIN, vite)
        async with async_playwright() as playwright:
            options = {"args": ["--no-sandbox"], "headless": True}
            if os.environ.get("FUNIX_CHROMIUM"):
                options["executable_path"] = os.environ["FUNIX_CHROMIUM"]
            elif Path("/usr/bin/chromium").exists():
                options["executable_path"] = "/usr/bin/chromium"
            browser = await playwright.chromium.launch(**options)
            context = await browser.new_context(viewport={"width": 1366, "height": 768})
            await harness.watch(context)
            page = await context.new_page()
            await harness.attach(page)
            errors = []
            page.on("response", lambda response: errors.append((response.status, response.url))
                    if response.status >= 400 and "/api/erp/" in response.url else None)
            await page.goto(ORIGIN + "/oficina/patio")
            await harness.login(page)
            yard_url = ORIGIN + "/api/erp/workshop/yard"
            yard = await (await context.request.get(yard_url)).json()
            assert len(yard["vehicles"]) == 16
            vehicle = next(v for v in yard["vehicles"] if v["plate"] == "QAQ1A00")
            for action, extra in [
                ("entry", {}), ("block", {"note": "Impedimento sintético"}),
                ("unblock", {"note": "Impedimento resolvido"}),
                ("phase", {"phase": "finished"}),
            ]:
                payload = {"experienceId": vehicle["experienceId"], "requestId": str(uuid4()),
                           "revision": vehicle["revision"], "action": action, "operator": "QA sintético", **extra}
                response = await context.request.post(ORIGIN + "/api/erp/workshop/movement",
                                                      headers={"Origin": ORIGIN}, data=payload)
                assert response.ok, await response.text()
                vehicle = await response.json()
                if action == "entry":
                    await harness.switch_role(context, True)
                    at_id = vehicle["atendimentoId"]
                    state = await (await context.request.get(ORIGIN + "/api/atendimentos/" + at_id + "/experiencia")).json()
                    budget = next(b for b in state["budgets"] if b["state"] == "consented")
                    authorized = await context.request.post(
                        ORIGIN + "/api/atendimentos/" + at_id + "/orcamentos/" + budget["id"] + "/autorizacao-tecnica",
                        headers={"Origin": ORIGIN}, data={"confirmed": True, "operator": "Supervisor QA"})
                    assert authorized.ok, await authorized.text()
                    current_yard = await (await context.request.get(yard_url)).json()
                    vehicle = next(v for v in current_yard["vehicles"] if v["experienceId"] == vehicle["experienceId"])


            await harness.switch_role(context)
            recipient = (await (await context.request.get(ORIGIN+"/api/customer-records?kind=entity&q=Retirada")).json())["items"][0]
            response = await context.request.post(ORIGIN+"/api/erp/lifecycle/delivery", headers={"Origin":ORIGIN},
                data={"experienceId":vehicle["experienceId"],"revision":vehicle["revision"],"requestId":str(uuid4()),
                      "operator":"QA","recipientId":recipient["id"],"deliveredAt":await page.evaluate("new Date().toISOString()")})
            assert response.ok, await response.text()
            vehicle=(await (await context.request.get(ORIGIN+"/api/erp/workshop/vehicle?experienceId="+vehicle["experienceId"])).json())["vehicle"]
            assert vehicle["phase"]=="departed" and not vehicle["present"]
            for width, height in [(1366, 768), (1920, 1080), (390, 844)]:
                await page.set_viewport_size({"width": width, "height": height})
                for path, name in ROUTES:
                    await page.goto(ORIGIN + path)
                    await expect(page.get_by_role("heading", name=name, exact=True).first).to_be_visible()
                    await page.wait_for_load_state("networkidle")
                    if path == "/oficina/patio":
                        await expect(page.locator(".workshop-lane")).to_have_count(12)
                        await expect(page.get_by_role("button", name="Ver mais", exact=False).filter(visible=True).first).to_have_count(1)
                    if path == "/oficina/planejamento":
                        dates = page.locator(".planning-dates .workshop-grid-date")
                        await expect(dates).to_have_count(5)
                        await expect(page.locator(".planning-timeline .workshop-segment")).to_have_count(1)
                        loads = page.locator(".planning-capacity-row .workshop-load")
                        await expect(loads).to_have_count(5)
                        for idx in range(5):
                            day_box = await dates.nth(idx).bounding_box()
                            load_box = await loads.nth(idx).bounding_box()
                            assert abs(day_box["x"] - load_box["x"]) <= 2, (day_box, load_box)
                        await expect(loads.first).to_have_attribute("data-load", "over")
                        await page.locator(".planning-timeline .workshop-segment").click()
                        await expect(page.get_by_role("button", name="Salvar programação")).to_be_visible()
                        await page.get_by_role("button", name="Fechar detalhes").click()
                    assert not await page.evaluate("document.documentElement.scrollWidth > innerWidth + 1"), path
                    if evidence:
                        await page.screenshot(path=str(evidence / f"{path.strip('/').replace('/', '-')}-{width}.png"))
                harness.mark("Rotas ERP e layout adaptável", width=width, height=height)

            # The authorized synthetic repair supports a direct receipt before a receivable is issued.
            finance_vehicle = next(v for v in yard["vehicles"] if not v["plate"].startswith("QAQ1A"))
            xp = finance_vehicle["experienceId"]
            at_id = finance_vehicle["atendimentoId"]
            endpoint = ORIGIN + "/api/atendimentos/" + at_id + "/experiencia/financeiro"
            initial = await (await context.request.get(endpoint)).json()
            assert initial["untitledCents"] > 100
            assert initial["titledCents"] == 0
            for width in [320, 390, 1366]:
                await page.set_viewport_size({"width": width, "height": 844})
                await page.goto(ORIGIN + "/vendas/experiencias/" + xp + "?aba=dados")
                tabs = page.get_by_role("navigation", name="Abas da experiência")
                await expect(tabs.get_by_role("button", name="Financeiro", exact=True)).to_be_visible()
                await tabs.get_by_role("button", name="Financeiro", exact=True).click()
                panel = page.get_by_role("region", name="Financeiro da Experiência")
                await expect(panel.get_by_role("heading", name="Financeiro da Experiência")).to_be_visible()
                await expect(panel.get_by_role("button", name="Registrar adiantamento")).to_be_enabled()
                assert not await page.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
                assert await tabs.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
                if width == 390:
                    await panel.get_by_role("button", name="Registrar adiantamento").click()
                    await panel.get_by_label("Valor que o cliente pagou").fill("1,00")
                    await panel.get_by_label("Forma de pagamento").select_option("pix")
                    await panel.get_by_role("button", name="Confirmar lançamento").click()
                    await expect(panel.get_by_text("Lançamento confirmado.")).to_be_visible()
                    result = await (await context.request.get(endpoint)).json()
                    assert result["paidCents"] == initial["paidCents"] + 100
                    assert result["untitledCents"] == initial["untitledCents"] - 100
                    assert result["titledCents"] == 0
                    assert len(result["receipts"]) == len(initial["receipts"]) + 1
                    await page.reload()
                    await expect(panel.get_by_text("Pago R$ 1,00", exact=False)).to_be_visible()
                if evidence:
                    await page.screenshot(path=str(evidence / f"experiencia-financeiro-{width}.png"))
            # Creating the remaining receivable must remain an explicit action.
            panel = page.get_by_role("region", name="Financeiro da Experiência")
            await panel.get_by_role("button", name="Gerar título do restante").click()
            await panel.get_by_label("Vencimento",exact=True).fill("2027-02-12")
            await panel.get_by_role("button", name="Criar título").click()
            await expect(panel.get_by_text("Título criado.", exact=True)).to_be_visible()
            titled = await (await context.request.get(endpoint)).json()
            assert titled["paidCents"] == initial["paidCents"] + 100
            assert titled["untitledCents"] == 0
            assert titled["titledCents"] == initial["untitledCents"] - 100
            assert titled["balanceCents"] == initial["balanceCents"] - 100
            assert len(titled["openTitles"]) == len(initial["openTitles"]) + 1
            await page.goto(ORIGIN + "/oficina/experiencias/" + xp + "?aba=dados")
            await expect(page.get_by_role("navigation", name="Abas da experiência")).to_be_visible()
            await expect(page.get_by_role("button", name="Financeiro", exact=True)).to_have_count(0)
            harness.mark("Financeiro da Experiência: adiantamento, persistência e abas de Vendas/Oficina")

            await page.set_viewport_size({"width": 390, "height": 844})
            await page.get_by_role("button", name="Registrar saída do pátio", exact=True).click()
            exit_form = page.get_by_role("form", name="Saída do pátio")
            await exit_form.get_by_label("Data desconhecida").check()
            await exit_form.get_by_label("Motivo (opcional)").fill("Retirada temporária")
            await exit_form.get_by_label("Observação (opcional)").fill("Veículo sintético")
            if evidence:
                await page.screenshot(path=str(evidence / "saida-do-patio-390.png"))
            await exit_form.get_by_role("button", name="Confirmar saída").click()
            await expect(page.get_by_text("Desconhecida", exact=True)).to_be_visible()
            present = await (await context.request.get(yard_url)).json()
            assert not any(v["experienceId"] == xp for v in present["vehicles"])
            assert await (await context.request.get(endpoint)).json() == titled

            await page.goto(ORIGIN + "/biblioteca/historico")
            await page.get_by_role("button", name=finance_vehicle["plate"], exact=False).click()
            await page.get_by_role("link", name="Abrir ficha na Oficina").click()
            await page.get_by_role("button", name="Registrar nova entrada", exact=True).click()
            await page.get_by_role("button", name="Confirmar nova entrada").click()
            await expect(page.get_by_text("Na oficina", exact=True)).to_be_visible()
            returned = await (await context.request.get(yard_url)).json()
            assert any(v["experienceId"] == xp and v["present"] for v in returned["vehicles"])
            assert await (await context.request.get(endpoint)).json() == titled
            harness.mark("Saída física sem data, reentrada pelo Histórico e financeiro preservado", width=390)

            resumed = next(v for v in returned["vehicles"] if v["experienceId"] == xp)
            await harness.switch_role(context,True)
            finish = await context.request.post(ORIGIN + "/api/erp/workshop/movement",
                headers={"Origin": ORIGIN}, data={"experienceId": xp, "revision": resumed["revision"],
                "requestId": str(uuid4()), "action": "phase", "phase": "finished",
                "note": "Conclusão conferida no cenário sintético", "operator": "Oficina QA"})
            assert finish.ok, await finish.text()
            await harness.switch_role(context)
            await page.reload()
            await page.get_by_role("button", name="Registrar saída do pátio", exact=True).click()
            await exit_form.get_by_label("Data desconhecida").check()
            await exit_form.get_by_role("button", name="Confirmar saída").click()
            await page.get_by_role("link", name="Registrar entrega em Vendas").click()
            await page.get_by_role("button", name="Registrar entrega", exact=True).click()
            handoff = page.get_by_role("form", name="Entrega ao cliente")
            await handoff.get_by_label("Responsável do Comercial").fill("Comercial QA")
            await handoff.get_by_label("Entidade que retirou").select_option(value=recipient["id"])
            await handoff.get_by_role("button", name="Confirmar entrega", exact=True).click()
            await expect(page.get_by_text("Entrega registrada por", exact=False)).to_be_visible()
            read_vehicle = ORIGIN + "/api/erp/workshop/vehicle?experienceId=" + xp
            confirmed = (await (await context.request.get(read_vehicle)).json())["vehicle"]
            assert confirmed["phase"]=="departed" and confirmed["departedAt"] and not confirmed["present"]
            closed = await (await context.request.get(read_vehicle)).json()
            assert sum(event["action"] == "reentry" for event in closed["events"]) == 1
            assert sum(event["action"] == "yard-exit" for event in closed["events"]) == 2
            delivered = await (await context.request.get(endpoint)).json()
            assert delivered["delivered"] and delivered["openTitles"]==titled["openTitles"] and delivered["balanceCents"]==titled["balanceCents"]
            harness.mark("Entrega após a segunda saída, saldo e títulos preservados", width=390)


            await page.goto(ORIGIN + "/atendimentos/" + vehicle["atendimentoId"])
            await page.get_by_role("button", name="Dados", exact=True).click()
            await expect(page.get_by_role("heading", name="Anotações", exact=True)).to_be_visible()
            await expect(page.get_by_role("button", name="Diário", exact=True)).to_have_count(0)
            await expect(page.locator(".sales-comments")).not_to_contain_text("Impedimento sintético")
            assert not errors, errors
            assert not harness.external and not harness.page_errors, (harness.external, harness.page_errors)
            await browser.close()
            harness.mark("Agendamento, Pátio, saída e Diário consultam a mesma Experiência")
    except Exception:
        for log in harness.logs:
            log.seek(0)
            print(log.read()[-3000:])
        raise
    finally:
        harness.cleanup()


if __name__ == "__main__":
    asyncio.run(run())
