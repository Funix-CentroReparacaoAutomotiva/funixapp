import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {AtendimentoRepository,normalizedPlate} from './atendimentos.ts'
import {CustomerRepository} from './customers.ts'
import {postTransaction} from './erp/finance.ts'
import {executeManagementWrite} from './ai-management.ts'
import {FinanceRepository} from './finance.ts'
import {normalizeCustomerInputPhone} from './phone.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'

export const commercialReads=['cadastro.buscar','cadastro.consultar'] as const
export const commercialWrites=['cadastro.salvar','cadastro.atendimento.completar','financeiro.recebimento.registrar','financeiro.recebimento.pendencia','cenario.consolidar_orcamentos'] as const
const invalid=(message:string):never=>{throw new ServiceError(400,'AI_INPUT_INVALID',message)}
const conflict=(message:string):never=>{throw new ServiceError(409,'AI_COMMERCIAL_CONFLICT',message)}
const fields=['text','brand','model','plate','fabricationYear','modelYear','nickname','entityId','contacts']
const kinds=['person','contact','vehicle','payer']
const hasText=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0

export function commercialRead(db:DatabaseSync,operation:string,raw:unknown,identifier:(v:unknown)=>string){
  const repo=new CustomerRepository(db)
  if(operation==='cadastro.consultar'){
    const record=repo.record(identifier(inputObject(raw,['id']).id))
    return {record,...(record.kind==='entity'?{contacts:repo.contacts(record.id)}:{})}
  }
  const {kind,q}=inputObject(raw,['kind','q'])
  if(!hasText(q)||q.length>150||!['entity','contact','vehicle','payer'].includes(String(kind)))return invalid('Informe tipo de cadastro e termo de busca.')
  const plate=normalizedPlate(q)
  return {items:kind==='vehicle'&&/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate)?
    repo.vehiclesByPlate(plate).slice(0,20):repo.search(kind==='payer'?'entity':String(kind),q.trim())}
}

export function commercialWrite(db:DatabaseSync,operation:string,raw:unknown,identifier:(v:unknown)=>string,now:()=>number,actor:string){
  if(operation==='cadastro.atendimento.completar'){
    const a=inputObject(raw,['id','revision','references'])
    const repo=new AtendimentoRepository(db)
    const at=repo.get(identifier(a.id),true)
    if(at.closedAt||at.stage==='rejeitados')return conflict('Atendimento encerrado exige tratamento humano.')
    if(a.revision!==at.revision)return conflict('Confira a revisão atual do Atendimento.')
    const patch=inputObject(a.references,kinds)
    if(!Object.keys(patch).length)return invalid('Informe ao menos um vínculo para completar.')
    const saved=repo.update(at.id,{revision:a.revision,references:{...new CustomerRepository(db).references(at.id),...patch}},true,true,true)
    return {id:saved.id,data:saved,change:{beforeRevision:at.revision,afterRevision:saved.revision,kinds:Object.keys(patch)}}
  }
  if(operation==='cadastro.salvar'){
    const a=inputObject(raw,['id','kind','revision','fields'])
    const patch=inputObject(a.fields,fields)
    if(!Object.keys(patch).length)return invalid('Informe os campos do cadastro.')
    const customers=new CustomerRepository(db)
    const id=a.id===undefined?undefined:identifier(a.id)
    const old=id?customers.record(id):null
    const kind=old?.kind??a.kind
    if(!['entity','contact','vehicle'].includes(String(kind))||a.kind!==undefined&&a.kind!==kind||old?.revision!==a.revision)return invalid('Informe tipo e revisão válidos.')
    const retained=old?Object.fromEntries(fields.filter(key=>key!=='contacts'&&Object.hasOwn(old,key)).map(key=>[key,old[key as keyof typeof old]])):{}
    const record:Record<string,unknown>={...retained,...patch,kind,revision:a.revision}
    if(kind==='vehicle'){
      if(!hasText(record.plate))return invalid('Informe a placa do veículo.')
      const plate=normalizedPlate(record.plate)
      if(!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(plate))return invalid('Placa inválida.')
      if(customers.vehiclesByPlate(plate).some(v=>v.id!==id))return conflict('Placa já cadastrada. Selecione o veículo existente.')
      record.plate=plate
      if(record.text===undefined)record.text=[record.brand,record.model].filter(hasText).join(' ')
    }
    if(kind==='contact'&&(!hasText(record.text)||!normalizeCustomerInputPhone(record.text)))return invalid('Informe um telefone válido.')
    if(!old&&kind==='entity'&&hasText(record.text)){
      const name=record.text.trim()
      if(customers.search('entity',name).some(existing=>existing.text.localeCompare(name,'pt-BR',{sensitivity:'base'})===0))
        return conflict('Há cadastro com este nome. Confirme a identidade antes de criar outro.')
    }
    const data=customers.save(record,id,true)
    return {id:data.id,data,change:{kind:data.kind,beforeRevision:old?.revision??null,afterRevision:data.revision,fields:Object.keys(patch)}}
  }
  if(operation==='financeiro.recebimento.pendencia'){
    const a=inputObject(raw,['atendimentoId','amountCents','missing','evidence'])
    const at=new AtendimentoRepository(db).get(identifier(a.atendimentoId))
    if(at.closedAt||!Number.isSafeInteger(a.amountCents)||Number(a.amountCents)<=0||!hasText(a.evidence)||a.evidence.length>240||
      !Array.isArray(a.missing)||!a.missing.length||new Set(a.missing).size!==a.missing.length||
      a.missing.some(field=>!['date','paymentMethod','account','title'].includes(String(field))))
      return invalid('Informe Atendimento, valor comunicado, evidência e dados faltantes.')
    const evidenceHash=createHash('sha256').update(a.evidence.trim()).digest('hex')
    if(db.prepare("SELECT 1 FROM ai_tool_mutations WHERE operation='financeiro.recebimento.pendencia' AND json_extract(change_json,'$.evidenceHash')=? AND json_extract(change_json,'$.atendimentoId')=?").get(evidenceHash,at.id))
      return conflict('Já existe pendência para essa referência no Atendimento.')
    const task=executeManagementWrite(db,'tarefas.criar',{atendimentoId:at.id,fields:{title:'Regularizar recebimento informado',
      description:'Valor informado em centavos: '+a.amountCents+'. Dados a conferir: '+a.missing.join(', ')+'. Referência: '+a.evidence.trim()}},actor,now)
    return {id:task.id,data:task.data,change:{atendimentoId:at.id,amountCents:a.amountCents,missing:a.missing,evidenceHash}}
  }
  const a=inputObject(raw,['titleId','expectedBalanceCents','amountCents','date','paymentMethod','installments','account','evidence','receivedConfirmed'])
  const titleId=identifier(a.titleId)
  if(a.receivedConfirmed!==true||!hasText(a.date)||!hasText(a.paymentMethod)||!hasText(a.account)||
    !hasText(a.evidence)||a.evidence.length>240)return invalid('Confirme o recebimento ocorrido e informe data, forma, conta e referência da evidência.')
  const finance=new FinanceRepository(db,now)
  const before=finance.title(titleId)
  if(before.kind!=='receivable'||before.balanceCents!==a.expectedBalanceCents)
    return conflict('Confira o título a receber e o saldo atualizado.')
  const evidenceHash=createHash('sha256').update(a.evidence.trim()).digest('hex')
  if(db.prepare("SELECT 1 FROM ai_tool_mutations WHERE operation='financeiro.recebimento.registrar' AND json_extract(change_json,'$.evidenceHash')=?").get(evidenceHash)||
    before.settlements.some(row=>row.reversedAt===null&&row.amountCents===a.amountCents&&row.date===a.date&&row.paymentMethod===a.paymentMethod))
    return conflict('Recebimento ou evidência já registrado. Consulte a conciliação antes de repetir.')
  const tx=postTransaction(db,now(),{id:randomUUID(),kind:'receivable',date:a.date,paymentMethod:a.paymentMethod,
    installments:a.installments,targetAccount:a.account,allocations:[{titleId,amountCents:a.amountCents}]},true)
  const data=finance.title(titleId)
  return {id:tx.id,data,change:{titleId,balanceBeforeCents:before.balanceCents,balanceAfterCents:data.balanceCents,evidenceHash}}
}
