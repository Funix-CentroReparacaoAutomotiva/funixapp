import test from 'node:test'
import assert from 'node:assert/strict'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {xml,upload} from './fixtures/cilia-preview.ts'
import type {CiliaReviewPreview} from '../../shared/cilia-comparison.ts'
import {CILIA_HOURLY_NATIVE_SERVICES,initialCiliaHourlyPieces} from '../../shared/cilia-hourly.ts'
import {prepareCiliaGroupedReview,ciliaPreparedGroupReady,ciliaGroupPieceRequiresReview} from '../../shared/cilia-grouped-review.ts'

async function fixture(){
 const raw=await consultCiliaPreview(upload('xml',xml()),[],{id:'qa',plate:'ZZZ0Z00',revision:1})
 const existing={pieceId:'hood',code:'capo',name:'Capô'},row=raw.rows[0]!,op=row.operations[0]!
 row.piece={state:'candidate',candidates:[existing],issues:[]}
 const copy=(id:string,kind:typeof op.kind,hours:string|null)=>({...structuredClone(row),id,operations:[{...op,sourceId:id+':op',kind,hours}]})
 const alias=copy('alias','RI',null)
 alias.piece={state:'review',candidates:[existing],issues:['GROUP_SCOPE_REVIEW']}
 const repair=copy('repair','R','3'),paint=copy('paint','P','2'),unmatched=copy('unmatched','T','1'),manual=copy('manual','manual','1'),outside=copy('outside','P','2')
 unmatched.piece={state:'unmapped',candidates:[],issues:['UNKNOWN_TITLE']}
 outside.scope='Sem cobertura'
 raw.rows.push(alias,repair,paint,unmatched,manual,outside)
 const preview:CiliaReviewPreview={...raw,reviewContext:{catalogDigest:'0'.repeat(64),configurationRevision:1,settingsRevision:1},
  dictionary:{revision:0,matches:[],learnableOperationIds:[]},
  reviewCatalog:{pieces:[{id:'hood',code:'capo',name:'Capô'},{id:'door',code:'qa-door',name:'Porta QA'}],services:Object.entries(CILIA_HOURLY_NATIVE_SERVICES).map(([k,id])=>({id,name:k,dimensions:[{id:k+'-dim',name:'Dimensão QA'},{id:k+'-blocked',name:'Pendente',configurationIssue:'MISSING_STAGES'}]}))}}
 return {preview,row,alias,repair,paint,unmatched,manual,outside}
}
test('prepared draft carries selected native pieces and all source operations once, with no automatic dimension, quantity, justification or price',async()=>{
 const {preview,row,alias,repair,paint,unmatched,manual,outside}=await fixture()
 const before=JSON.stringify(preview),assignments=initialCiliaHourlyPieces(preview)
 assignments[repair.id]='door' // explicit choice replacing a candidate
 const result=prepareCiliaGroupedReview(preview,assignments)
 assert.equal(result.state,'ready');if(result.state!=='ready')return
 const {pieces,operations,groups}=result.draft
 assert.equal(groups.length,3);assert.equal(groups.flatMap(g=>g.operationIds).length,4)
 const assembly=groups.find(g=>g.serviceId===CILIA_HOURLY_NATIVE_SERVICES.assembly)!
 assert.deepEqual(assembly.operationIds,[row.operations[0]!.sourceId,alias.operations[0]!.sourceId])
 assert.equal(operations[alias.operations[0]!.sourceId]!.joinTo,assembly.anchorId)
 assert.equal(pieces[repair.id]!.pieceId,'door');assert.equal(pieces[unmatched.id]!.pieceId,'')
 for(const g of groups){assert.equal(operations[g.anchorId]!.dimensionId,'');assert.equal(operations[g.anchorId]!.quantity,'');assert.equal(operations[g.anchorId]!.reason,'');assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)}
 for(const r of [unmatched,manual,outside])assert.equal(operations[r.operations[0]!.sourceId]!.enabled,false)
 assert.equal(operations[paint.operations[0]!.sourceId]!.serviceId,CILIA_HOURLY_NATIVE_SERVICES.paint)
 assert.equal(JSON.stringify(preview),before)
 const newPrice=structuredClone(preview)
 for(const r of newPrice.rows)for(const o of r.operations){o.rate='9999';o.amount='9999';o.hours=null}
 assert.deepEqual(prepareCiliaGroupedReview(newPrice,assignments),result)
})
test('prepared group requires native configuration, independent positive quantity, technical reason and reviewed non-direct piece links',async()=>{
 const {preview,alias}=await fixture(),result=prepareCiliaGroupedReview(preview,initialCiliaHourlyPieces(preview))
 assert.equal(result.state,'ready');if(result.state!=='ready')return
 const {groups,pieces,operations}=result.draft,g=groups.find(g=>g.serviceId===CILIA_HOURLY_NATIVE_SERVICES.assembly)!,d=operations[g.anchorId]!
 assert.equal(ciliaGroupPieceRequiresReview(preview,alias.id,'hood'),true)
 d.dimensionId='assembly-dim';d.quantity='1,5';d.reason='Avaliação técnica QA'
 assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)
 pieces[alias.id]!.reason='Mesmo elemento físico, verificado.'
 assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),true)
 for(const invalid of ['0','-1','1e3','1.0000001','']){d.quantity=invalid;assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)}
 d.quantity='1';d.dimensionId='assembly-blocked';assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)
 d.dimensionId='assembly-dim';d.reason='';assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)
 d.reason='QA';operations[alias.operations[0]!.sourceId]!.enabled=false
 assert.equal(ciliaPreparedGroupReady(preview,g,pieces,operations),false)
})
test('preparation fails closed for vehicle mismatch, no native mappings, missing services or duplicated source IDs',async()=>{
 const {preview,row}=await fixture(),assignments=initialCiliaHourlyPieces(preview)
 assert.equal(prepareCiliaGroupedReview({...preview,plateComparison:'mismatch'},assignments).state,'blocked')
 assert.equal(prepareCiliaGroupedReview(preview,{}).state,'blocked')
 assert.equal(prepareCiliaGroupedReview({...preview,reviewCatalog:{...preview.reviewCatalog,services:[]}},assignments).state,'blocked')
 assert.equal(prepareCiliaGroupedReview({...preview,rows:[...preview.rows,structuredClone(row)]},assignments).state,'blocked')
})
