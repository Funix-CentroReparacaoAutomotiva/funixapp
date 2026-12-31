import type{DatabaseSync}from'node:sqlite'
import{commercialFixture}from'./commercial.ts'
import{codaServiceId}from'../../../shared/commercial-curation.ts'
// Synthetic QA only: no private export, prices or production database are read.
export function curationFixture(db:DatabaseSync){
 const f=commercialFixture(db),ids={decontamination:codaServiceId('i-lMM5GA_1uz'),protection:codaServiceId('i-odnULcJj8z'),third:codaServiceId('i-6FW6UIOr8H'),hidden:codaServiceId('i-qCp1gLfJn4'),legacy:codaServiceId('i-JPNGbPVOdw'),technical:codaServiceId('i-GsuErCDZgL'),inspection:codaServiceId('i-dMshyG5NMo')}
 const names={decontamination:'Descontaminação QA',protection:'Proteção QA',third:'Elétrica QA',hidden:'Interna QA',legacy:'Encantamento QA',technical:'Diagnóstico Técnico QA',inspection:'Inspeção técnica QA'}
 const insert=db.prepare("INSERT INTO catalog_items(id,kind,name,service_id,status,source,created_at,updated_at) VALUES(?,?,?,?,'proposta','operador','QA','QA')")
 const dimensions:Record<keyof typeof ids,string>={} as Record<keyof typeof ids,string>
 const config=structuredClone(f.pricing.get().config)
 for(const key of Object.keys(ids) as (keyof typeof ids)[]){
  insert.run(ids[key],'servico',names[key],null);const dimension='qa-curation-dimension:'+key;insert.run(dimension,'dimensao','Dimensão QA '+key,ids[key]);dimensions[key]=dimension
  config.services.push({serviceId:ids[key],billable:true,discountable:true,colorFactorEnabled:true,base:'100.01',dimensions:[{dimensionId:dimension,fd:'1',stages:[{id:'qa-step:'+key,name:'Etapa QA',dimension:'Técnica QA',presentation:{stageId:null,stageDimensionId:null,clusterId:null,cluster:'Preparação técnica' as const,order:null},baseEnergy:'2',dimensionEnergy:'3'}]}]})
 }
 f.pricing.save({revision:f.pricing.get().revision,config})
 return{...f,ids,dimensions}
}

// Seed an existing unbilled technical line without making it selectable for new work.
export function legacyTechnicalLine(db:DatabaseSync,f:ReturnType<typeof curationFixture>,item:ReturnType<typeof curationFixture>['item'],mixed:boolean,quantity:string){
 const updated=f.commercial.updateDiagnosis(f.at.id,item.id,{revision:item.revision,services:[
  ...(mixed?item.services:[]),{serviceId:f.ids.decontamination,dimensionId:f.dimensions.decontamination,quantity}
 ]})
 db.prepare('UPDATE diagnosis_services SET service_id=?,dimension_id=? WHERE id=?').run(f.ids.technical,f.dimensions.technical,updated.services.at(-1)!.id)
 return f.commercial.list(f.at.id).find(row=>row.id===item.id)!
}
