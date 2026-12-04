import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {suggestCiliaGrouping,CILIA_GROUPING_RULE_VERSION} from '../cilia-grouping-rules.ts'
import {xml,upload,pdf,pdfLines} from './fixtures/cilia-preview.ts'
import type {CatalogItem} from '../../shared/commercial.ts'
import type {CiliaPreviewRow} from '../../shared/cilia-preview.ts'
import type {CiliaReviewPreview} from '../../shared/cilia-comparison.ts'
import type {CiliaDictionaryEntry} from '../../shared/cilia-dictionary.ts'
import {CILIA_HOURLY_NATIVE_SERVICES,initialCiliaHourlyPieces} from '../../shared/cilia-hourly.ts'
import {prepareCiliaGroupedReview,ciliaGroupPieceRequiresReview,ciliaPreparedGroupReady} from '../../shared/cilia-grouped-review.ts'

const item=(id:string,code:string,active=true):CatalogItem=>({id,code,name:'QA '+id,kind:'peca',serviceId:null,active,status:'validado',source:'operador',suggestion:false,side:'',revision:1,createdAt:'QA',updatedAt:'QA'})
const catalog=[item('bumper','para_choque_dianteiro'),item('spoiler','spoiler_dianteiro'),item('tailgate','tampa_porta_malas'),item('cargo','porta_carga_traseira'),item('left-fender','para_lama_dianteiro__motorista'),item('right-fender','para_lama_dianteiro__passageiro')]
const attendance={id:'qa',plate:'ZZZ0Z00',revision:1}
const aliasName='PARACHOQUE DIANT INFERIOR'
const xmlAlias=()=>Buffer.from(xml().toString().replace('<nome>CAPÔ</nome>','<nome>'+aliasName+'</nome>'))
const candidate=(id:string)=>{const p=catalog.find(p=>p.id===id)!;return {pieceId:p.id,code:p.code!,name:p.name}}
async function base(){return (await consultCiliaPreview(upload('xml',xml()),catalog,attendance)).rows[0]!}
function row(template:CiliaPreviewRow,id:string,name:string,area:string|null='1',pieceId?:string):CiliaPreviewRow{
 return {...structuredClone(template),id,name,area,scope:'Impacto',page:1,revisionMarker:null,grouping:undefined,piece:pieceId?{state:'candidate',candidates:[candidate(pieceId)],issues:[]}:{state:'unmapped',candidates:[],issues:['UNKNOWN_TITLE']},operations:template.operations.map((o,i)=>({...o,sourceId:id+':'+i}))}
}

test('XML preserves original ambiguous physical candidates and money while adding a provisional native scope suggestion',async()=>{
 const p=await consultCiliaPreview(upload('xml',xmlAlias()),catalog,attendance),r=p.rows[0]!
 assert.equal(r.piece.state,'review')
 assert.deepEqual(r.piece.candidates,[candidate('bumper'),candidate('spoiler')])
 assert.deepEqual(r.grouping,{...candidate('bumper'),reason:r.grouping?.reason,version:CILIA_GROUPING_RULE_VERSION,kind:'alias'})
 assert.ok(r.grouping!.reason)
 assert.equal(p.financialIntegrity,'verified');assert.equal(r.operations[0]!.amount,'80')
 assert.equal(p.canWrite,false)
})
test('PDF parser retains source name, ambiguity and unknown amounts while suggesting native scope',{skip:!existsSync('/usr/bin/pdftotext')||!existsSync('/usr/bin/pdfinfo')},async()=>{
 const bytes=pdf(pdfLines().map(l=>l.replace('CAPÔ'.padEnd(46),aliasName.padEnd(46))))
 const p=await consultCiliaPreview(upload('pdf',bytes),catalog,attendance),r=p.rows[0]!
 assert.equal(r.name,aliasName);assert.equal(r.piece.state,'review');assert.equal(r.piece.candidates.length,2)
 assert.equal(r.grouping?.pieceId,'bumper');assert.equal(r.operations[0]!.hours,'0.80');assert.equal(r.operations[0]!.amount,null)
})
test('exact aliases cannot bypass catalog uniqueness, usability, steering, scope, or revision and multi/manual restrictions',async()=>{
 const r=row(await base(),'alias',aliasName)
 const suggest=(r:CiliaPreviewRow,c=catalog,s:'left'|'right'|'unknown'='left')=>suggestCiliaGrouping([r],c,s)[0]!
 assert.equal(suggest(r).grouping?.pieceId,'bumper')
 assert.equal(suggest({...r,name:aliasName+' KIT'}).grouping,undefined)
 assert.equal(suggest({...r,scope:'Sob análise'}).grouping,undefined)
 assert.equal(suggest({...r,revisionMarker:'NOVA'}).grouping,undefined)
 for(const issue of ['SOURCE_CANCELLED_PART_REVIEW','SOURCE_MULTI_PIECE_REVIEW','SOURCE_SERVICE_NOT_PART_REVIEW','REVISION_MARKER_REVIEW']){
  assert.equal(suggest({...r,piece:{...r.piece,issues:[issue]}}).grouping,undefined)
  assert.equal(suggest({...r,issues:[issue]}).grouping,undefined)
 }
 assert.equal(suggest({...r,operations:r.operations.map(o=>({...o,kind:'manual'}))}).grouping,undefined)
 assert.equal(suggest(r,[...catalog,item('duplicate','para_choque_dianteiro',false)]).grouping,undefined)
 assert.equal(suggest(r,catalog.map(c=>c.id==='bumper'?{...c,active:false}:c)).grouping,undefined)
 assert.equal(suggest(r,catalog.filter(c=>c.id!=='bumper')).grouping,undefined)
 const lateral={...r,name:'LANTERNA DO PARALAMA DIANT ESQ'}
 assert.equal(suggest(lateral).grouping?.pieceId,'left-fender')
 assert.equal(suggest(lateral,catalog,'unknown').grouping,undefined)
 assert.equal(suggest(lateral,catalog,'right').grouping,undefined)
 const original={...r,piece:{state:'candidate' as const,candidates:[candidate('spoiler')],issues:[]}}
 assert.strictEqual(suggest(original),original)
})
test('context requires a direct, consistent parent within the same identified impact area, never chained or guessed',async()=>{
 const template=await base(),child=row(template,'child','DOBRADIÇA DIR DA TAMPA TRAS'),parent=row(template,'parent','TAMPA TRASEIRA','1','tailgate')
 const suggest=(entries:CiliaPreviewRow[])=>suggestCiliaGrouping(entries,catalog,'left')[0]!
 const before=structuredClone(child)
 const result=suggest([child,parent])
 assert.equal(result.grouping?.pieceId,'tailgate');assert.equal(result.grouping?.anchorRowId,'parent');assert.equal(result.grouping?.kind,'context')
 assert.deepEqual(child,before);assert.deepEqual(result.piece,child.piece)
 for(const entries of [[child],[child,{...parent,area:'2'}],[child,{...parent,scope:'Sem cobertura'}],[child,{...parent,piece:{...parent.piece,state:'review' as const}}],[child,parent,row(template,'other','PORTA TRASEIRA','1','cargo')],[{...child,area:null},{...parent,area:null}],[child,{...parent,revisionMarker:'EDITADA'}]])assert.equal(suggest(entries).grouping,undefined)
})
test('grouping selection prioritizes reviewed dictionary and never auto-approves technical valuation',async()=>{
 const raw=await consultCiliaPreview(upload('xml',xmlAlias()),catalog,attendance),r=raw.rows[0]!
 const preview:CiliaReviewPreview={...raw,reviewContext:{catalogDigest:'0'.repeat(64),configurationRevision:1,settingsRevision:1},dictionary:{revision:0,matches:[],learnableOperationIds:[]},reviewCatalog:{pieces:catalog.map(c=>({id:c.id,code:c.code!,name:c.name})),services:Object.entries(CILIA_HOURLY_NATIVE_SERVICES).map(([k,id])=>({id,name:k,dimensions:[{id:k+'-dim',name:'QA'}]}))}}
 const initial=initialCiliaHourlyPieces(preview)
 assert.equal(initial[r.id],'bumper')
 const result=prepareCiliaGroupedReview(preview,initial);assert.equal(result.state,'ready');if(result.state!=='ready')return
 const {groups,pieces,operations}=result.draft,g=groups[0]!,d=operations[g.anchorId]!
 assert.equal(ciliaGroupPieceRequiresReview(preview,r.id,'bumper'),true)
 assert.equal(d.dimensionId,'');assert.equal(d.quantity,'');assert.equal(d.reason,'');assert.equal(pieces[r.id]!.reason,'')
 assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)
 d.dimensionId='assembly-dim';d.quantity='1';d.reason='QA'
 assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)
 pieces[r.id]!.reason='Vínculo conferido';assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),true)
 const entry:CiliaDictionaryEntry={id:1,format:'xml',steering:'left',kind:'T',fingerprint:'qa',pieceId:'spoiler',pieceName:'QA',serviceId:CILIA_HOURLY_NATIVE_SERVICES.assembly,serviceName:'QA',state:'active',savedAt:'QA'}
 const memory=(entries:CiliaDictionaryEntry[])=>({...preview,dictionary:{...preview.dictionary,matches:entries.map(e=>({operationId:r.operations[0]!.sourceId,entry:e}))}})
 assert.equal(initialCiliaHourlyPieces(memory([entry]))[r.id],'spoiler')
 assert.equal(initialCiliaHourlyPieces(memory([{...entry,state:'stale'}]))[r.id],'')
 assert.equal(initialCiliaHourlyPieces(memory([entry,{...entry,pieceId:'bumper'}]))[r.id],'')
 assert.equal(initialCiliaHourlyPieces(memory([{...entry,pieceId:'missing'}]))[r.id],'')
 const changed=structuredClone(preview);for(const o of changed.rows[0]!.operations){o.hours=null;o.rate='999';o.amount=null}
 assert.deepEqual(initialCiliaHourlyPieces(changed),initial)
})

test('expanded exact scope destinations preserve component identity and require a human link review',async()=>{
 const template=await base()
 const cases=[
  ['CALOTA DA RODA TRAS ESQ ARO 14','roda_traseira__motorista'],
  ['FAIXA DA COLUNA DA PORTA TRAS ESQ','porta_traseira__motorista'],
  ['FORRO DA PORTA TRASEIRA ESQ (COM VIDRO ELETRICO)','interno_porta_traseira__motorista'],
  ['LATERAL EXTERNA ESQ - CORTE PARCIAL COLUNA C (COM FURO)','lateral_traseira__motorista'],
  ['VIDRO FIXO LATERAL TRAS DIR','lateral_traseira__passageiro'],
 ] as const
 for(const [title,code] of cases){
  const native=item('native',code),r=row(template,'expanded',title)
  const suggested=suggestCiliaGrouping([r],[native],'left')[0]!
  assert.equal(suggested.grouping?.pieceId,'native')
  assert.equal(suggested.grouping?.code,code)
  assert.deepEqual(suggested.piece,r.piece)
  assert.deepEqual(suggested.operations,r.operations)
  assert.equal(ciliaGroupPieceRequiresReview({rows:[suggested]} as CiliaReviewPreview,r.id,'native'),true)
  assert.equal(suggestCiliaGrouping([r],[native],'unknown')[0]!.grouping,undefined)
  assert.equal(suggestCiliaGrouping([{...r,revisionMarker:'NOVA'}],[native],'left')[0]!.grouping,undefined)
 }
 const pieces=cases.map(([,code],i)=>item('piece-'+i,code))
 for(const title of ['PARABARRO LD','PORTINHOLA DO TANQUE','ALINHAR DIRECAO','ESTRIBO DIR','PINTURA RODAS LD DIANT E TRAS'])assert.equal(suggestCiliaGrouping([row(template,'pending',title)],pieces,'left')[0]!.grouping,undefined)
})
