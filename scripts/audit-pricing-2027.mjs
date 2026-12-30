import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {PricingConfigurationRepository} from '../server/pricing-config.ts'
import {financialDefaults} from '../shared/financial-defaults.ts'
const path=process.env.FUNIX_DATABASE_PATH
if(!path)throw Error('Informe FUNIX_DATABASE_PATH de homologação.')
const db=new DatabaseSync(path,{readOnly:true})
try{
 const candidate=JSON.parse(readFileSync(new URL('../config/pricing-2027-candidate.json',import.meta.url),'utf8'))
 const current=new PricingConfigurationRepository(db).get()
 const issues=[], rows=[]
 const lookup=db.prepare('SELECT id,kind,name,service_id,active FROM catalog_items WHERE id=?')
 const dimensions=db.prepare("SELECT id,name,active FROM catalog_items WHERE kind='dimensao' AND service_id=?")
 const norm=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim()
 for(const r of candidate.rows){
  const service=lookup.get(r.serviceId)
  if(!service||service.kind!=='servico'||!service.active){issues.push({service:r.serviceCode,reason:'serviço ausente ou inativo'});continue}
  const found=r.dimensionId?lookup.get(r.dimensionId):null
  const matches=dimensions.all(r.serviceId).filter(d=>d.active&&norm(d.name)===norm(r.dimensionName))
  const id=found?.kind==='dimensao'&&found.service_id===r.serviceId&&found.active?found.id:matches.length===1?matches[0].id:null
  if(!id){issues.push({service:r.serviceCode,dimension:r.dimensionCode,reason:'identidade operacional não confirmada'});continue}
  const old=current.config.services.find(s=>s.serviceId===r.serviceId)?.dimensions.find(d=>d.dimensionId===id)
  rows.push({...r,dimensionId:id,stages:old?.stages??null})
  if(!old)issues.push({service:r.serviceCode,dimension:r.dimensionCode,reason:'etapas técnicas não confirmadas'})
 }
 const factors={}
 for(const [key,field] of [['risk','risks'],['color','colors'],['sale','tables']]){
  factors[field]=current.config[field].map(o=>({...o,factor:Object.hasOwn(candidate.factors[key],o.name)?String(candidate.factors[key][o.name]):o.factor}))
  for(const name of Object.keys(candidate.factors[key]))if(current.config[field].filter(o=>o.name===name).length!==1)issues.push({field,name,reason:'fator ausente ou ambíguo'})
 }
 console.log(JSON.stringify({revision:current.revision,matched:rows.length,issues,factors,defaults:{...financialDefaults(current.config),mrPercent:'30'},rows},null,2))
 if(issues.length)process.exitCode=2
}finally{db.close()}
