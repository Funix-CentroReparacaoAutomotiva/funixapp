import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync,existsSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {createRequire} from 'node:module'
const {chromium}=createRequire(import.meta.url)('playwright')
import {openDatabase} from '../server/database.ts'
import {commercialFixture} from '../server/tests/fixtures/commercial.ts'
import {ComponentRepository} from '../server/components.ts'
import {createApp} from '../server/app.ts'

// Use only an isolated SQLite connection. Neither ERP credentials nor providers are needed.
const origin='http://127.0.0.1:5173'
const password=crypto.randomUUID()
const db=openDatabase(':memory:')
const f=commercialFixture(db)
const sandbox=mkdtempSync('/tmp/funix-round-')
process.env.FUNIX_NEGOTIATION_FILE=sandbox+'/synthetic.json'
delete process.env.FUNIX_TECHNICAL_DB
writeFileSync(process.env.FUNIX_NEGOTIATION_FILE,JSON.stringify({
  source:'Synthetic QA',version:'local',fees:[0,...Array(12).fill(200)],components:[1800,1300,900],
  groups:[{name:'QA',services:[f.service.id],margins:[2800,2000,1400]}]
}))
const diagnosis=f.commercial.saveCatalog({kind:'diagnostico',name:'Diagnóstico QA',status:'validado'})
const extra=f.commercial.saveCatalog({kind:'servico',name:'Serviço adicional QA',status:'validado'})
const dimension=f.commercial.saveCatalog({kind:'dimensao',name:'Dimensão QA',serviceId:extra.id,status:'validado'})
db.prepare("INSERT INTO diagnosis_recommendations VALUES('qa','qa','row',?,'moderado',?,?,1,'valid',NULL)")
  .run(diagnosis.id,extra.id,dimension.id)
for(const stage of ['aguardando-dados','em-negociacao','morno','frio']){
  f.atendimentos.create({name:'Teste de etapa '+stage,purpose:'commercial',stage})
}
const piece=f.commercial.add(f.at.id,{pieceCodes:['para_choque_dianteiro']}).find(item=>item.id!==f.item.id)
new ComponentRepository(db).save(f.at.id,{pieceId:piece.id,name:'farol dianteiro esquerdo',quantity:'2',manualPrice:'10',notes:'',scenarioId:f.scenario.id,scenarioRevision:f.scenarios.list(f.at.id)[0].revision})
const app=createApp({atendimentos:f.atendimentos,origin,password,voiceProvider:null})
await new Promise((ok,fail)=>app.listen(8787,'127.0.0.1',ok).once('error',fail))
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5173','--strictPort'],{stdio:'inherit'})
let browser
try{
  for(let n=0;n<150;n++){
    if(vite.exitCode!==null)throw Error('Vite indisponível')
    try{if((await fetch(origin)).ok)break}catch{}
    await new Promise(r=>setTimeout(r,100))
  }
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH??(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':undefined),args:['--no-sandbox']})
  for(const [width,height] of [[1440,900],[390,844]]){
    const ctx=await browser.newContext({viewport:{width,height}})
    const login=await ctx.request.post(origin+'/api/session',{headers:{Origin:origin},data:{password}})
    assert.equal(login.status(),200)
    const page=await ctx.newPage(),errors=[]
    page.setDefaultTimeout(25000)
    page.on('pageerror',e=>errors.push(e.message))
    const shot=async name=>{
      await page.screenshot({path:'/tmp/central-'+name+'-'+width+'.png'})
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
      console.log(width,name)
    }
    const go=tab=>page.goto(origin+'/atendimentos/'+f.at.id+'?aba='+tab)
    try{
      await page.goto(origin+'/vendas/funil')
      await page.locator('.erp-funnel-chip').first().waitFor()
      await shot('funil')
      await page.getByText('Cadastros',{exact:true}).click()
      await page.locator('dialog[open]').first().waitFor()
      const directory=page.locator('dialog.central-directory')
      await directory.getByText('Veículos',{exact:true}).click()
      await directory.getByText('Novo veículo').click()
      const plate=width===390?'QAB1C23':'QAC4D56'
      await directory.getByLabel('Placa',{exact:true}).fill(plate)
      await directory.getByText('Salvar veículo').click()
      await directory.getByText('Cadastro salvo.').waitFor()
      await shot('cadastros')
      await go('resumo')
      const links=page.locator('.journey-links')
      await links.getByText('Tarefas').click()
      await page.getByRole('button',{name:'Nesta jornada',pressed:true}).waitFor()
      await page.getByLabel('Fechar central').click()
      await links.getByText('Conversa interna').click()
      const editor=page.locator('.sales-comments textarea[name=comment]')
      await editor.fill('Mensagem de teste '+width)
      await links.getByText('Anotações').click()
      assert.equal(await editor.inputValue(),'')
      await links.getByText('Conversa interna').click()
      assert.equal(await editor.inputValue(),'Mensagem de teste '+width)
      await page.getByText('Registrar mensagem interna').click()
      await page.locator('.sales-comments li').filter({hasText:'Mensagem de teste '+width}).waitFor()
      await shot('diario')
      await go('diagnosticos')
      const input=page.getByLabel('Buscar na composição')
      await input.fill('farol')
      assert.equal(await page.locator('.diagnosis-open').count(),1)
      await input.fill('capo')
      assert.match(await page.locator('.diagnosis-open').innerText(),/capô/i)
      await input.clear()
      await shot('livre')
      await page.locator('.approved-finance .summary[aria-expanded=false]').click()
      await page.locator('.neg-head').click()
      await page.locator('.negotiation-map').waitFor()
      await page.locator('.offer-head input').fill('50,00')
      await page.locator('.negotiation-map button[data-health="Saudável"]').first().waitFor()
      await shot('negociacao')
      await page.locator('.negotiation-map tbody tr').first().locator('button').nth(2).click()
      await page.locator('.offer-summary').first().waitFor()
      await page.waitForFunction(()=>!!document.querySelector('.negotiation-map button[aria-pressed=true]:enabled'))
      const draft=f.scenarios.list(f.at.id)[0].negotiationDraft
      assert.deepEqual(draft.payment,{deposit:'50.00',installments:2})
      await go('diagnosticos')
      await page.locator('.guide-trigger').first().click()
      await page.locator('.guided-dialog').getByText('Veículo completo',{exact:true}).first().click()
      await shot('mapa')
      await page.locator('.guided-dialog button').filter({hasText:/capô/i}).first().click()
      await page.locator('.approved-editor .guide-trigger').click()
      await page.locator('.approved-editor .guided').waitFor()
      await shot('guiada')
      if(width===390){
        const guide=page.locator('.approved-editor .guided')
        assert.equal(await guide.locator('.guide-svg').count(),0)
        await guide.getByRole('combobox',{name:'Diagnóstico'}).selectOption(diagnosis.id)
        await guide.getByRole('combobox',{name:'Intensidade'}).selectOption('moderado')
        const first=guide.locator('.guide-service select')
        await first.waitFor()
        assert.equal(await first.inputValue(),dimension.id)
        await guide.getByText('Rever diagnóstico ou detalhar regiões').click()
        await guide.getByText('Detalhar regiões e acesso · opcional',{exact:true}).click()
        await guide.locator('.guide-options button').first().click()
        await guide.getByLabel('Como é o acesso interno?').selectOption('restricted')
        await guide.getByText('Revisar serviços').click()
        const offer=guide.locator('.guide-service')
        await offer.locator('select').waitFor()
        assert.equal(await offer.locator('select').inputValue(),dimension.id)
        assert.equal(f.commercial.list(f.at.id).find(i=>i.id===f.item.id).services.length,1)
        await guide.locator('.guide-apply').click()
        await page.locator('.approved-editor[data-save-state=confirmed] #issue-service-1-service').waitFor()
        const stored=f.commercial.list(f.at.id).find(i=>i.id===f.item.id)
        assert.equal(stored.services[0].id,f.item.services[0].id)
        assert.equal(stored.services[1].dimensionId,dimension.id)
        await shot('aplicada')
        await go('diagnosticos')
        await page.locator('.diagnosis-open').filter({hasText:/para[- ]?choque/i}).first().click()
        await page.getByLabel('Diagnóstico da peça',{exact:true}).selectOption(diagnosis.id)
        await page.getByLabel('Intensidade do diagnóstico',{exact:true}).selectOption('moderado')
        await page.getByText('Ver serviços sugeridos · 1').click()
        assert.equal(f.commercial.list(f.at.id).find(i=>i.id===piece.id).services.length,0)
        await page.getByText('Adicionar selecionados').click()
        await page.locator('.approved-editor[data-save-state=confirmed] #issue-service-0-service').waitFor()
        assert.equal(f.commercial.list(f.at.id).find(i=>i.id===piece.id).services[0].recommendationRuleId,'qa')
        await shot('assistida')
      }
      assert.deepEqual(errors,[])
    }catch(e){
      console.error(errors,(await page.locator('body').innerText()).slice(-650))
      await shot('falha')
      throw e
    }finally{await ctx.close()}
  }
}finally{
  await browser?.close()
  vite.kill()
  app.closeAllConnections()
  await new Promise(ok=>app.close(ok))
  db.close()
  rmSync(sandbox,{recursive:true})
}
