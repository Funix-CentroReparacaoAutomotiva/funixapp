import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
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
import {identifyForProduction,scheduleInput} from './fixtures/production.ts'

test('documentos autenticados são localizados e entregues como arquivos originais ou ZIP',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-docs-')),path=join(dir,'funix.sqlite'),db=openDatabase(path)
  const token=randomBytes(32).toString('base64url'),reader=randomBytes(32).toString('base64url')
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
  writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([
    {actor:'qa-documentos',sha256:hash(token),scopes:['read','operate-read']},
    {actor:'qa-restrito',sha256:hash(reader),scopes:['read']}
  ]),{mode:0o600})
  const f=commercialFixture(db)
  f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'QAZ1B23',vehicle:'Veículo sintético'})
  const at=identifyForProduction(db,f.at.id).id
  const b=new BudgetRepository(db),p=new ProductionRepository(db)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const preview=b.preview(at,input)
  const budget=await b.emit(at,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
  const ex=p.schedule(at,scheduleInput(db,at,[budget.id])).experience!
  const order=p.authorize(at,budget.id,{confirmed:true})
  const pdf=workOrderPdf(order)
  new WorkOrderPdfCache(db).save(order.id,pdf)
  const note=Buffer.from('Anexo sintético para homologação do fluxo de arquivos.\n')
  const attachment=appendExperienceDiary(db,{atendimentoId:at,source:'atendimento',sourceId:randomUUID(),kind:'note',
    body:'Nota sintética',author:'QA',occurredAt:new Date().toISOString(),
    attachments:[{name:'anexo-qa.txt',type:'text/plain',data:note.toString('base64')}]})
  const app=createApp({atendimentos:new AtendimentoRepository(db),password:'senha-sintetica-qa-documentos',origin:aiToolsHmlOrigin,
    aiToolCredentials:initAiTools(db,aiToolsHmlOrigin,path,{mode:'hml'})})
  app.listen(0,'127.0.0.1')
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
