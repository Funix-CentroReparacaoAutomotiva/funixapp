import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {createServer} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {aiDocumentCatalog} from '../ai-documents.ts'
import {aiToolsHmlOrigin,aiToolsPath,aiToolsTokenHeader,initAiTools} from '../ai-tools.ts'
import {createApp} from '../app.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {openDatabase} from '../database.ts'
import {appendExperienceDiary} from '../erp/experiences.ts'
import {WorkOrderPdfCache} from '../os-pdf-cache.ts'
import {ProductionRepository} from '../production.ts'
import {workOrderPdf} from '../work-order-pdf.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {enterForProduction,identifyForProduction,scheduleInput} from './fixtures/production.ts'

test('documentos autenticados são localizados e entregues como arquivos originais ou ZIP',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-docs-')),path=join(dir,'funix.sqlite'),db=openDatabase(path)
  const token=randomBytes(32).toString('base64url'),reader=randomBytes(32).toString('base64url')
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
  const delegated=randomBytes(32).toString('base64url')
  const legacyEntries=[
    {actor:'qa-documentos',sha256:hash(token),scopes:['read','operate-read','operate-write','supervise']},
    {actor:'qa-restrito',sha256:hash(reader),scopes:['read','operate-write','supervise']}
  ]
  const grant={actor:'qa-doc-delegated',sha256:hash(delegated),environment:'hml',
    scopes:['read','operate-read','delegate'],delegation:{id:'qa-documents',operations:['operacoes.listar','documentos.buscar','documentos.entrega']}}
  const save=(entries:unknown[])=>writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify(entries),{mode:0o600})
  save([...legacyEntries,grant])
  const f=commercialFixture(db)
  f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'QAZ1B23',vehicle:'Veículo sintético'})
  const at=identifyForProduction(db,f.at.id).id
  const b=new BudgetRepository(db),p=new ProductionRepository(db)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const preview=b.preview(at,input)
  const budget=await b.emit(at,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
  const ex=p.schedule(at,scheduleInput(db,at,[budget.id])).experience!
  enterForProduction(db,at)
  const order=p.authorize(at,budget.id,{confirmed:true,operator:'Supervisor QA'})
  const pdf=workOrderPdf(order)
  new WorkOrderPdfCache(db).save(order.id,pdf)
  const note=Buffer.from('Anexo sintético para homologação do fluxo de arquivos.\n')
  const attachment=appendExperienceDiary(db,{atendimentoId:at,source:'atendimento',sourceId:randomUUID(),kind:'note',
    body:'Nota sintética',author:'QA',occurredAt:new Date().toISOString(),
    attachments:[{name:'anexo-qa.txt',type:'text/plain',data:note.toString('base64')}]})
  let now=Date.now()
  const password='senha-sintetica-qa-documentos'
  const reservation=createServer().listen(0,'127.0.0.1')
  await once(reservation,'listening')
  const reserved=reservation.address()
  assert(reserved&&typeof reserved==='object')
  await new Promise<void>(resolve=>reservation.close(()=>resolve()))
  const origin='http://127.0.0.1:'+reserved.port
  const app=createApp({atendimentos:new AtendimentoRepository(db),password,origin,now:()=>now,
    aiToolCredentials:initAiTools(db,aiToolsHmlOrigin,path,{mode:'hml'})})
  app.listen(reserved.port,'127.0.0.1')
  await once(app,'listening')
  const address=app.address()
  assert(address&&typeof address==='object')
  const call=(operation:string,args:unknown,credential:string|null=token,endpoint=aiDocumentCatalog.path)=>
    fetch('http://127.0.0.1:'+address.port+endpoint,{method:'POST',headers:{'content-type':'application/json',
      ...(credential?{[aiToolsTokenHeader]:credential}:{})},body:JSON.stringify({operation,arguments:args})})
  try{
    assert.equal((await call('documentos.buscar',{atendimentoId:at},null)).status,401)
    assert.equal((await call('documentos.buscar',{atendimentoId:at},reader)).status,403)
    const catalog=await (await call('operacoes.listar',{},token,aiToolsPath)).json()
    assert.deepEqual(catalog.data.documents.operations,aiDocumentCatalog.operations)
    const found=await (await call('documentos.buscar',{plate:'qaz-1b23',experienceId:ex.id})).json()
    const refs=[`orcamento:${budget.id}`,`os:${order.id}`,`anexo:${attachment.id}:0`]
    assert.deepEqual(new Set(found.data.items.map((row:{ref:string})=>row.ref)),new Set(refs))
    assert.ok(found.data.items.every((row:{originalAvailable:boolean})=>row.originalAvailable))
    const byNumber=await (await call('documentos.buscar',{q:f.atendimentos.get(at)!.displayNumber})).json()
    assert.equal(byNumber.data.items.length,3)
    assert.equal((await call('documentos.entrega',{format:'zip',filters:{q:'orcamento:00000000-0000-4000-8000-000000000406'}})).status,404)
    assert.equal((await call('documentos.buscar',{})).status,400)
    const budgetOriginal=await call('documentos.baixar',{ref:refs[0]})
    assert.equal(budgetOriginal.status,200)
    assert.equal(budgetOriginal.headers.get('content-type'),'application/pdf')
    assert.equal(budgetOriginal.headers.get('cache-control'),'no-store')
    assert.deepEqual(Buffer.from(await budgetOriginal.arrayBuffer()),b.pdf(at,budget.id))
    const osOriginal=await call('documentos.baixar',{ref:refs[1]})
    assert.deepEqual(Buffer.from(await osOriginal.arrayBuffer()),pdf)
    const attached=await call('documentos.baixar',{ref:refs[2]})
    assert.deepEqual(Buffer.from(await attached.arrayBuffer()),note)
    assert.equal((await call('documentos.baixar',{ref:'https://example.invalid/arquivo'})).status,400)
    assert.equal((await call('documentos.baixar',{ref:'orcamento:'+randomUUID()})).status,404)
    const zip=await call('documentos.zip',{refs})
    assert.equal(zip.status,200)
    assert.equal(zip.headers.get('content-type'),'application/zip')
    const zipped=Buffer.from(await zip.arrayBuffer())
    assert.equal(zipped.readUInt32LE(0),0x04034b50)
    assert.equal(zipped.readUInt16LE(zipped.length-12),4)
    assert.ok(zipped.includes(b.pdf(at,budget.id)))
    assert.ok(zipped.includes(pdf))
    assert.ok(zipped.includes(note))
    assert.equal((await call('documentos.zip',{refs:[refs[0],refs[0]]})).status,400)
    const format={format:'arquivo',filters:{plate:'QAZ1B23',kind:'orcamento'}}
    assert.equal((await call('documentos.entrega',format,reader)).status,403)
    assert.equal((await call('documentos.entrega',{format:'arquivo',filters:{plate:'QAZ1B23'}})).status,409)
    const single=await (await call('documentos.entrega',format)).json()
    const bundle=await (await call('documentos.entrega',{format:'zip',filters:{plate:'QAZ1B23'}})).json()
    assert.equal(single.data.count,1)
    assert.equal(bundle.data.count,3)
    const base='http://127.0.0.1:'+address.port
    const page=await fetch(base+single.data.path)
    assert.match(page.headers.get('Content-Security-Policy')??'',/script-src 'sha256-/)
    assert.doesNotMatch(await page.text(),new RegExp(budget.id))
    const login=await fetch(base+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({password})})
    assert.equal(login.status,200)
    const cookie=login.headers.get('set-cookie')!.split(';')[0]!
    const redeem=(path:string,session?:string,requestOrigin=origin)=>{
      const [endpoint,ticket]=path.split('#')
      assert.match(ticket??'',/^[A-Za-z0-9_-]{43}$/)
      return fetch(base+endpoint,{method:'POST',headers:{origin:requestOrigin,'content-type':'application/json',...(session?{cookie:session}:{})},body:JSON.stringify({ticket})})
    }
    assert.equal((await redeem(single.data.path)).status,401)
    assert.equal((await redeem(single.data.path,cookie,'https://example.invalid')).status,403)
    const delivered=await redeem(single.data.path,cookie)
    assert.equal(delivered.status,200)
    assert.deepEqual(Buffer.from(await delivered.arrayBuffer()),b.pdf(at,budget.id))
    const grantedCatalog=await (await call('operacoes.listar',{},delegated,aiToolsPath)).json()
    assert.deepEqual(grantedCatalog.data.documents.operations,['documentos.buscar','documentos.entrega'])
    assert.equal((await call('documentos.buscar',{atendimentoId:at},delegated)).status,200)
    assert.equal((await call('documentos.baixar',{ref:refs[0]},delegated)).status,403)
    assert.equal((await call('documentos.zip',{refs},delegated)).status,403)
    const delegatedDelivery=await (await call('documentos.entrega',format,delegated)).json()
    assert.equal(delegatedDelivery.ok,true)
    assert.equal((await redeem(delegatedDelivery.data.path,cookie)).status,200)
    save([...legacyEntries,{...grant,delegation:{...grant.delegation,operations:['operacoes.listar','documentos.buscar']}}])
    assert.equal((await call('documentos.entrega',format,delegated)).status,403)
    assert.equal((await redeem(delegatedDelivery.data.path,cookie)).status,403)
    const bundled=await redeem(bundle.data.path,cookie)
    assert.equal(bundled.status,200)
    const deliveredZip=Buffer.from(await bundled.arrayBuffer())
    assert.equal(deliveredZip.readUInt32LE(0),0x04034b50)
    for(const contents of [b.pdf(at,budget.id),pdf,note])assert.ok(deliveredZip.includes(contents))
    if(process.env.FUNIX_DOCUMENT_CHROMIUM){
      const {chromium}=createRequire(import.meta.url)('playwright')
      const browser=await chromium.launch({executablePath:process.env.FUNIX_DOCUMENT_CHROMIUM,args:['--no-sandbox']})
      try{
        const context=await browser.newContext()
        const browserPage=await context.newPage()
        browserPage.setDefaultTimeout(4000)
        await browserPage.goto(base+single.data.path)
        await browserPage.getByRole('button',{name:'Baixar arquivo'}).click()
        await browserPage.getByText('Entre no FunixApp pelo link abaixo e tente novamente nesta página.').waitFor()
        await context.addCookies([{name:'funix_session',value:cookie.split('=')[1],url:base}])
        for(const [link,name] of [[single.data.path,/\.pdf$/],[bundle.data.path,/\.zip$/]] as const){
          await browserPage.goto(base+link)
          const [download]=await Promise.all([
            browserPage.waitForEvent('download').catch(async(error:Error)=>{throw Error(await browserPage.getByRole('status').textContent(),{cause:error})}),
            browserPage.getByRole('button',{name:'Baixar arquivo'}).click()
          ])
          assert.match(download.suggestedFilename(),name)
        }
      }finally{await browser.close()}
    }
    now+=901000
    assert.equal((await redeem(single.data.path,cookie)).status,404)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    const evidence=process.env.FUNIX_DOCUMENT_PROOF_DIR
    if(evidence){
      mkdirSync(evidence,{recursive:true})
      writeFileSync(join(evidence,'FUNIX-documentos-sinteticos.zip'),zipped)
      writeFileSync(join(evidence,'FUNIX-orcamento-sintetico.pdf'),b.pdf(at,budget.id))
    }
  }finally{
    app.close()
    await once(app,'close')
    db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
