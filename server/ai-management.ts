import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {FinanceRepository} from './finance.ts'
import {handleFinance} from './erp/finance.ts'
import {handleAcquisition,listAcquisition} from './erp/acquisition.ts'
import {handleStock} from './erp/stock.ts'
import {handleTasks} from './erp/tasks.ts'
import type {ErpRequest} from './erp/contracts.ts'
import type {Task,TaskFields} from '../shared/erp-tasks.ts'
import type {StockMaterial} from '../shared/erp-stock.ts'
import type {FinancialTitle} from '../shared/finance.ts'
import type {AcquisitionComponent} from '../shared/acquisition.ts'

export const managementReadOps = [
  'financeiro.titulos.listar','financeiro.caixa.consultar','financeiro.experiencia.consultar',
  'compras.listar','compras.historico','estoque.materiais.listar','estoque.movimentacoes.listar',
  'tarefas.listar','tarefas.consultar',
] as const
export const managementWriteOps = [
  'financeiro.titulo.criar','compras.solicitar','compras.previsao.alterar','compras.anotar',
  'estoque.material.criar','estoque.material.editar','tarefas.criar','tarefas.editar',
] as const

const invalid=(message:string):never=>{throw new ServiceError(400,'AI_INPUT_INVALID',message)}
const missing=():never=>{throw new ServiceError(404,'NOT_FOUND','Registro não encontrado.')}
const conflict=():never=>{throw new ServiceError(409,'VERSION_CONFLICT','Consulte a revisão atual antes de editar.')}
function text(value:unknown,max:number):string {
  if(typeof value!=='string'||!value.trim()||value.length>max)return invalid('Informe texto válido de até '+max+' caracteres.')
  return value.trim()
}
function id(value:unknown):string {
  if(typeof value!=='string'||!/^[a-zA-Z0-9_:-]{1,160}$/.test(value))return invalid('Identificador inválido.')
  return value
}
function revision(value:unknown,min=0):number {
  if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min)return invalid('Informe a revisão atual.')
  return value
}
function req(db:DatabaseSync,now:()=>number,method:ErpRequest['method'],path:string,query=new URLSearchParams(),body:unknown=undefined):ErpRequest {
  return {db,now,method,path,query,body,participate:method==='POST'}
}
function page<T>(items:T[],offset:unknown) {
  const start=offset===undefined?0:revision(offset)
  if(start>1000000)return invalid('Página inválida.')
  return {items:items.slice(start,start+50),total:items.length,nextOffset:start+50<items.length?start+50:null}
}
function getTasks(db:DatabaseSync,now:()=>number,sort='position'){
  return (handleTasks(req(db,now,'GET','/items',new URLSearchParams({sort}))) as {items:Task[]}).items
}
function materials(db:DatabaseSync,now:()=>number){
  return (handleStock(req(db,now,'GET','/materials')) as {items:StockMaterial[]}).items
}
const contains=(a:string,b:string)=>a.toLocaleLowerCase('pt-BR').includes(b.toLocaleLowerCase('pt-BR'))
const taskFields=['title','owner','sector','work','addedValue','investment','reach','impact','confidence','effort','status','priority','position','dueDate','description'] as const
function taskData(task:Task) {
  return Object.fromEntries(taskFields.map(key=>[key,task[key]]))
}

export function executeManagementRead(db:DatabaseSync,finance:FinanceRepository,operation:string,raw:unknown,now:()=>number) {
  switch(operation){
    case 'financeiro.titulos.listar': {
      const a=inputObject(raw,['kind','status','experienceId','q','offset'])
      if(a.kind!==undefined&&a.kind!=='payable'&&a.kind!=='receivable')invalid('Tipo financeiro inválido.')
      if(a.status!==undefined&&a.status!=='open'&&a.status!=='settled')invalid('Situação financeira inválida.')
      const xp=a.experienceId===undefined?undefined:id(a.experienceId),q=a.q===undefined?'':text(a.q,150)
      return page(finance.overview().titles.filter(t=>(a.kind===undefined||t.kind===a.kind)&&
        (a.status===undefined||(a.status==='open'?t.balanceCents>0:t.balanceCents===0))&&
        (xp===undefined||t.experienceId===xp)&&(!q||contains(t.description+' '+t.counterparty,q))),a.offset)
    }
    case 'financeiro.caixa.consultar': {
      const a=inputObject(raw,['month']),query=new URLSearchParams()
      if(a.month!==undefined)query.set('month',text(a.month,7))
      return handleFinance(req(db,now,'GET','/cash',query))
    }
    case 'financeiro.experiencia.consultar':
      return finance.experience(id(inputObject(raw,['atendimentoId']).atendimentoId))
    case 'compras.listar': {
      const a=inputObject(raw,['experienceId','budgetVersionId','status','offset'])
      const xp=a.experienceId===undefined?null:id(a.experienceId),budget=a.budgetVersionId===undefined?null:id(a.budgetVersionId)
      if(a.status!==undefined&&!['identified','requested','approved','ordered','received','resolved'].includes(String(a.status)))invalid('Situação de aquisição inválida.')
      return page(listAcquisition(db,xp,budget).filter(item=>a.status===undefined||item.status===a.status),a.offset)
    }
    case 'compras.historico': {
      const a=inputObject(raw,['experienceId','budgetVersionId','lineId','offset'])
      const data=handleAcquisition(req(db,now,'GET','/history',new URLSearchParams({
        experienceId:id(a.experienceId),budgetVersionId:id(a.budgetVersionId),lineId:id(a.lineId),
      }))) as {history:unknown[],payerHistory:unknown[]}
      return {history:page(data.history,a.offset),payerHistory:page(data.payerHistory,a.offset)}
    }
    case 'estoque.materiais.listar': {
      const a=inputObject(raw,['q','kind','reorder','offset']),q=a.q===undefined?'':text(a.q,150)
      if(a.kind!==undefined&&a.kind!=='supply'&&a.kind!=='paint')invalid('Tipo de material inválido.')
      if(a.reorder!==undefined&&typeof a.reorder!=='boolean')invalid('Filtro de reposição inválido.')
      return page(materials(db,now).filter(m=>(a.kind===undefined||m.kind===a.kind)&&
        (a.reorder===undefined||m.reorder===a.reorder)&&(!q||contains(m.name+' '+m.code+' '+m.manufacturer,q))),a.offset)
    }
    case 'estoque.movimentacoes.listar': {
      const a=inputObject(raw,['materialId','type','from','to','offset']),query=new URLSearchParams()
      for(const [key,value] of Object.entries(a))if(value!==undefined)query.set(key,key==='offset'?String(revision(value)):text(value,100))
      return handleStock(req(db,now,'GET','/movements',query))
    }
    case 'tarefas.consultar': {
      const key=id(inputObject(raw,['id']).id)
      return getTasks(db,now).find(t=>t.id===key)??missing()
    }
    case 'tarefas.listar': {
      const a=inputObject(raw,['q','status','owner','atendimentoId','sort','offset'])
      const sort=a.sort===undefined?'position':text(a.sort,20)
      if(!['position','rice','title','deadline','priority'].includes(sort))invalid('Ordenação inválida.')
      if(a.status!==undefined&&!['not-started','in-progress','blocked','done','approved'].includes(String(a.status)))invalid('Situação de tarefa inválida.')
      const q=a.q===undefined?'':text(a.q,150),owner=a.owner===undefined?'':text(a.owner,160),at=a.atendimentoId===undefined?undefined:id(a.atendimentoId)
      return page(getTasks(db,now,sort).filter(t=>(a.status===undefined||t.status===a.status)&&
        (at===undefined||t.atendimentoId===at||t.linkedIds?.includes(at))&&(!owner||contains(t.owner,owner))&&(!q||contains(t.title+' '+t.description,q))),a.offset)
    }
    default:return invalid('Operação de consulta desconhecida.')
  }
}

export function executeManagementWrite(db:DatabaseSync,operation:string,raw:unknown,actor:string,now:()=>number) {
  if(!db.isTransaction)throw new Error('A auditoria exige transação externa.')
  if(operation==='financeiro.titulo.criar'){
    const args=inputObject(raw,['kind','counterparty','description','amountCents','dueDate','experienceId','competenceDate','category','expectedPaymentMethod'])
    const data=handleFinance(req(db,now,'POST','/titles',undefined,{...args,id:randomUUID()})) as FinancialTitle
    // Idempotency handles repeated requests with the same key. A second key
    // with indistinguishable economic data is stopped for human reconciliation.
    const duplicate=db.prepare(`SELECT 1 FROM financial_titles WHERE id<>? AND kind=? AND counterparty=? AND description=?
      AND amount_cents=? AND due_date=? AND experience_id IS ? AND competence_date IS ? LIMIT 1`).get(
        data.id,data.kind,data.counterparty,data.description,data.amountCents,data.dueDate,data.experienceId,data.competenceDate??null)
    if(duplicate)throw new ServiceError(409,'AI_FINANCE_DUPLICATE','Título equivalente já cadastrado. Confira antes de lançar outro.')
    return {id:data.id,data,change:{before:null,after:data}}
  }
  if(operation==='estoque.material.criar'||operation==='estoque.material.editar'){
    const create=operation==='estoque.material.criar'
    const a=inputObject(raw,create?['fields']:['id','revision','fields'])
    const patch=inputObject(a.fields,create?['kind','code','name','manufacturer','unit','minimum','unitCost']:['name','manufacturer','minimum'])
    if(!Object.keys(patch).length)invalid('Informe campos do material.')
    const key=create?randomUUID():id(a.id)
    const before=create?null:materials(db,now).find(m=>m.id===key)??missing()
    if(before&&before.revision!==revision(a.revision,1))return conflict()
    const fields=before?{kind:before.kind,code:before.code,name:before.name,manufacturer:before.manufacturer,unit:before.unit,
      minimum:before.minimum,unitCost:before.unitCost,released:before.released}:{manufacturer:'',minimum:'0',released:false}
    const data=handleStock(req(db,now,'POST','/materials',undefined,{...fields,...patch,id:key,revision:before?.revision??0})) as StockMaterial
    return {id:key,data,change:{before,after:data}}
  }
  if(operation==='tarefas.criar'||operation==='tarefas.editar'){
    const create=operation==='tarefas.criar'
    const a=inputObject(raw,create?['fields','atendimentoId']:['id','revision','fields','atendimentoId','linkAtendimentoId'])
    const patch=inputObject(a.fields,[...taskFields])
    if(!Object.keys(patch).length&&a.atendimentoId===undefined&&a.linkAtendimentoId===undefined)invalid('Informe campos da tarefa.')
    if(patch.status==='approved')throw new ServiceError(403,'AI_TASK_APPROVAL_REQUIRED','Aprovação de tarefa exige decisão humana.')
    const key=create?randomUUID():id(a.id),before=create?null:getTasks(db,now).find(t=>t.id===key)??missing()
    if(before&&before.revision!==revision(a.revision,1))return conflict()
    if(before?.status==='approved')throw new ServiceError(409,'AI_TASK_PROTECTED','Tarefa aprovada exige tratamento humano.')
    const at=a.atendimentoId===undefined?before?.atendimentoId??null:id(a.atendimentoId)
    if(before?.atendimentoId&&at!==before.atendimentoId)throw new ServiceError(409,'AI_TASK_LINK_PROTECTED','Vínculo existente deve ser preservado.')
    const defaults:TaskFields={title:'',owner:'',sector:'',work:'',addedValue:'',investment:'',reach:'',impact:'',confidence:'',effort:'',
      status:'not-started',priority:'',position:'',dueDate:'',description:''}
    const data=handleTasks({...req(db,now,'POST','/items',undefined,{...(before?taskData(before):defaults),...patch,
      id:key,revision:before?.revision??0,atendimentoId:at,linkChange:a.linkAtendimentoId===undefined?undefined:{id:id(a.linkAtendimentoId),linked:true}}),actor:'IA:'+actor}) as Task
    return {id:key,data,change:{before,after:data}}
  }
  if(['compras.solicitar','compras.previsao.alterar','compras.anotar'].includes(operation)){
    const extra=operation==='compras.solicitar'?'origin':operation==='compras.previsao.alterar'?'arrivalDate':'note'
    const a=inputObject(raw,['experienceId','budgetVersionId','lineId','revision',extra])
    const experienceId=id(a.experienceId),budgetVersionId=id(a.budgetVersionId),lineId=id(a.lineId)
    const before=listAcquisition(db,experienceId,budgetVersionId).find(item=>item.lineId===lineId)??missing()
    if(before.revision!==revision(a.revision))return conflict()
    if(before.cancelled)throw new ServiceError(409,'AI_ACQUISITION_PROTECTED','Aquisição cancelada exige tratamento humano.')
    if(a[extra]===undefined)invalid('Informe o campo necessário para a operação.')
    const data=handleAcquisition(req(db,now,'POST','/update',undefined,{
      experienceId,budgetVersionId,lineId,revision:before.revision,operator:'IA:'+actor,
      action:operation==='compras.solicitar'?'request':operation==='compras.previsao.alterar'?'forecast':'annotate',[extra]:a[extra],
    })) as AcquisitionComponent
    const audit=(v:AcquisitionComponent)=>({revision:v.revision,status:v.status,origin:v.origin,arrivalDate:v.arrivalDate,custody:v.custody,pieceNotes:v.pieceNotes})
    return {id:lineId,data,change:{experienceId,budgetVersionId,lineId,before:audit(before),after:audit(data)}}
  }
  return invalid('Operação de gestão desconhecida.')
}
