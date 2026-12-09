import {createHash,randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {AtendimentoRepository,normalizedPlate} from './atendimentos.ts'
import {CustomerRepository} from './customers.ts'
import {customerCatalog} from './customer-catalog.ts'
import {readEntityRegistration} from './entity-registry.ts'
import {registryLifecyclePreview,registryMergePreview,registryLifecycleWrite,registryHistory} from './registry-lifecycle.ts'
import {postTransaction} from './erp/finance.ts'
import {executeManagementWrite} from './ai-management.ts'
import {FinanceRepository} from './finance.ts'
import {normalizeCustomerInputPhone} from './phone.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {registryReads,registryWrites,registryLifecycleBatchWrites} from '../shared/ai-commercial-contract.ts'
import type {CustomerReference,ReferenceKind} from '../shared/customer.ts'

export const commercialReads=registryReads
export const commercialWrites=[...registryWrites,...registryLifecycleBatchWrites,'financeiro.recebimento.registrar','financeiro.recebimento.pendencia','cenario.consolidar_orcamentos'] as const
const invalid=(message:string):never=>{throw new ServiceError(400,'AI_INPUT_INVALID',message)}
const conflict=(message:string):never=>{throw new ServiceError(409,'AI_COMMERCIAL_CONFLICT',message)}
const fields=['text','brand','model','plate','fabricationYear','modelYear','nickname','entityId','contacts']
const kinds=['person','contact','vehicle','payer'] as const
const hasText=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0
const nameKey=(value:string)=>value.trim().replace(/\s+/g,' ').normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('pt-BR')

function mergeReferences(repo:CustomerRepository,id:string,raw:unknown){
  const patch=inputObject(raw,[...kinds])
  const refs=repo.references(id)
  const changes:ReferenceKind[]=[]
  if(!Object.keys(patch).length)return invalid('Informe ao menos um vínculo para completar.')
  for(const kind of kinds){
    if(!Object.hasOwn(patch,kind))continue
    const entries=patch[kind]
    if(!Array.isArray(entries)||!entries.length||entries.length>20)return invalid('Informe de 1 a 20 vínculos. A atualização preserva os existentes.')
    const seen=new Set<string>()
    for(const entry of entries){
      const candidate=repo.validateReference({text:'',...inputObject(entry,['id','text','brand','model','plate','fabricationYear','modelYear',
        'entityId','participantKey','payerType','email','vehicleRevision','editVehicle','replaceVehicle','replaceEntity'])},kind)
      if(!candidate.id||candidate.editVehicle||candidate.replaceVehicle||candidate.replaceEntity||seen.has(candidate.id))
        return invalid('Selecione cadastros existentes, uma vez por tipo e sem opções de substituição.')
      seen.add(candidate.id)
      const record=repo.record(candidate.id)
      const existing=refs[kind].find(ref=>ref.id===record.id)
      if(existing){
        if(kind==='payer'&&candidate.payerType!==undefined&&candidate.payerType!==existing.payerType)
          return conflict('O pagador já possui uma classificação nesta ficha.')
        if(candidate.participantKey&&existing.participantKey&&candidate.participantKey!==existing.participantKey)
          return conflict('O participante deste vínculo já foi definido.')
        continue
      }
      const next:CustomerReference={id:record.id,text:record.text}
      if(kind==='payer'&&candidate.payerType)next.payerType=candidate.payerType
      if(kind==='person'&&candidate.participantKey)next.participantKey=candidate.participantKey
      if(kind==='contact'){
        const owners=refs.person.filter(person=>person.id&&person.id===record.entityId)
        const owner=owners[0]
        if(owners.length!==1||!owner||candidate.participantKey&&owner.participantKey&&candidate.participantKey!==owner.participantKey)
          return conflict('Vincule o titular cadastrado antes de incluir este contato.')
        if(owner.participantKey)next.participantKey=owner.participantKey
      }
      const matches=refs[kind].flatMap((prior,index)=>{
        if(prior.id)return []
        const empty=!prior.text.trim()&&!prior.email&&(!prior.plate||kind==='vehicle'&&!/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(normalizedPlate(prior.plate)))
        const same=kind==='vehicle'?!!prior.plate&&normalizedPlate(prior.plate)===normalizedPlate(record.plate??''):
          kind==='contact'?!!normalizeCustomerInputPhone(prior.text)&&normalizeCustomerInputPhone(prior.text)===normalizeCustomerInputPhone(record.text):
          kind==='person'&&nameKey(prior.text)===nameKey(record.text)
        return same||empty?[index]:[]
      })
      if(matches.length>1||kind==='vehicle'&&!matches.length&&refs.vehicle.length)
        return conflict('O vínculo anterior exige conferência antes de selecionar outro cadastro.')
      if(matches.length){
        const index=matches[0]!,prior=refs[kind][index]!
        if(prior.participantKey&&next.participantKey&&prior.participantKey!==next.participantKey)
          return conflict('O responsável do vínculo anterior é diferente.')
        refs[kind][index]={...prior,...next}
      }else refs[kind].push(next)
      if(!changes.includes(kind))changes.push(kind)
    }
  }
  return {refs,changes}
}

export function commercialRead(db:DatabaseSync,operation:string,raw:unknown,identifier:(v:unknown)=>string){
  const repo=new CustomerRepository(db)
  if(operation==='cadastro.historico')return registryHistory(db,raw)
  if(operation==='cadastro.ciclo.previa')return registryLifecyclePreview(db,raw)
  if(operation==='cadastro.unificacao.previa')return registryMergePreview(db,raw)
  if(operation==='cadastro.duplicidades.buscar'){
    const args=inputObject(raw,['id','offset','limit'])
    const id=identifier(args.id),base=repo.record(id)
    const offset=args.offset??0,limit=args.limit??20
    if(base.kind!=='entity'||!Number.isSafeInteger(offset)||Number(offset)<0||
      !Number.isSafeInteger(limit)||Number(limit)<1||Number(limit)>50)
      return invalid('Informe uma Entidade e paginação válida.')
    if(base.registryInactiveAt)return conflict('Consulte um cadastro ativo como origem da pesquisa.')
    const registration=readEntityRegistration(db,id)
    const normalize=(name:string)=>nameKey(name).replace(/[^\p{L}\p{N}]+/gu,' ').trim()
    const baseName=normalize(base.text)
    const candidates=db.prepare("SELECT id,revision,json_extract(data,'$.text') AS name,person_type,tax_id FROM entity_registry WHERE id<>? AND json_extract(data,'$.registryInactiveAt') IS NULL ORDER BY id").all(id)
      .flatMap(row=>{
        if(typeof row.name!=='string')return []
        const candidateName=normalize(row.name)
        const exact=!!baseName&&candidateName===baseName
        const contained=baseName.length>=3&&candidateName.length>=3&&(
          (' '+candidateName+' ').includes(' '+baseName+' ')||(' '+baseName+' ').includes(' '+candidateName+' '))
        const sameDocument=!!registration?.taxId&&registration.taxId===row.tax_id
        if(!exact&&!contained&&!sameDocument)return []
        const documentConflict=!!registration?.taxId&&!!row.tax_id&&!sameDocument
        const typeConflict=!!registration?.personType&&!!row.person_type&&registration.personType!==row.person_type
        return [{id:String(row.id),revision:Number(row.revision),text:row.name,personType:row.person_type,
          evidence:sameDocument?'same_document':exact?'same_normalized_name':'name_contains',
          documentConflict,typeConflict,requiresReview:true,
          rank:sameDocument?0:exact?1:2}]
      }).sort((a,b)=>a.rank-b.rank||a.id.localeCompare(b.id))
    return {entity:{id,revision:base.revision,text:base.text},total:candidates.length,
      nextOffset:Number(offset)+Number(limit)<candidates.length?Number(offset)+Number(limit):null,
      items:candidates.slice(Number(offset),Number(offset)+Number(limit)).map(({rank,...candidate})=>{void rank;return candidate}),
      automaticMerge:false}
  }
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

export function commercialWrite(db:DatabaseSync,operation:string,raw:unknown,identifier:(v:unknown)=>string,now:()=>number,actor:string,delegated=false){
  if(registryLifecycleBatchWrites.some(op=>op===operation)){
    if(delegated)throw new ServiceError(403,'AI_SCOPE_REQUIRED','Ciclo de vida exige supervisão humana.')
    return registryLifecycleWrite(db,operation,raw,now)
  }
  if(operation==='cadastro.contato.vincular'){
    const a=inputObject(raw,['contactId','contactRevision','entityId','entityRevision','reason'])
    if(!hasText(a.reason)||a.reason.length>240)return invalid('Informe o motivo do vínculo cadastral.')
    const contactId=identifier(a.contactId),entityId=identifier(a.entityId)
    const linked=new CustomerRepository(db).attachUnownedContact(contactId,a.contactRevision,entityId,a.entityRevision,true)
    return {id:contactId,data:linked,change:{contactId,entityId,
      contactBeforeRevision:a.contactRevision,contactAfterRevision:linked.contact.revision,
      entityBeforeRevision:a.entityRevision,entityAfterRevision:linked.entity.revision,
      reasonDigest:createHash('sha256').update(a.reason.trim()).digest('hex')}}
  }
  if(operation==='cadastro.editar'){
    const a=inputObject(raw,['id','revision','fields','reason'])
    if(!hasText(a.reason)||a.reason.length>240)return invalid('Informe o motivo da correção cadastral.')
    const customers=new CustomerRepository(db)
    const id=identifier(a.id)
    const result=customers.editCadastralLabel(id,a.revision,a.fields,true)
    return {id,data:result.record,change:{kind:result.record.kind,field:result.field,
      beforeRevision:a.revision,afterRevision:result.record.revision,
      beforeDigest:createHash('sha256').update(result.before).digest('hex'),
      afterDigest:createHash('sha256').update(result.after).digest('hex'),
      reasonDigest:createHash('sha256').update(a.reason.trim()).digest('hex')}}
  }
  if(operation==='cadastro.atendimento.completar'){
    const a=inputObject(raw,['id','revision','references'])
    const repo=new AtendimentoRepository(db)
    const at=repo.get(identifier(a.id),true)
    if(at.closedAt||at.stage==='rejeitados')return conflict('Atendimento encerrado exige tratamento humano.')
    if(delegated&&(db.prepare('SELECT 1 FROM production_experiences WHERE atendimento_id=?').get(at.id)||db.prepare('SELECT 1 FROM work_orders WHERE atendimento_id=?').get(at.id)))
      return conflict('Vínculo operacional existente. Não altere a identidade da ficha sem conferir o caso.')
    if(a.revision!==at.revision)return conflict('Confira a revisão atual do Atendimento.')
    const customers=new CustomerRepository(db)
    const before=customers.references(at.id)
    const {refs,changes}=mergeReferences(customers,at.id,a.references)
    if(!changes.length)return {id:at.id,data:at,change:{beforeRevision:at.revision,afterRevision:at.revision,kinds:[]}}
    const saved=repo.update(at.id,{revision:a.revision,references:refs},true,true,true)
    const after=customers.references(at.id)
    for(const kind of kinds)if(before[kind].some(ref=>ref.id&&!after[kind].some(link=>link.id===ref.id)))
      return conflict('A alteração removeria um vínculo existente.')
    if(!changes.includes('contact')&&at.phone&&saved.phone!==at.phone)
      return conflict('A alteração mudaria o contato principal. Confira os vínculos do titular.')
    if(changes.includes('vehicle')&&(['brand','model','fabricationYear','modelYear'] as const).some(key=>at[key]&&nameKey(String(at[key]))!==nameKey(String(saved[key]??''))))
      return conflict('O veículo cadastrado diverge dos dados anteriores na ficha.')
    return {id:saved.id,data:saved,change:{beforeRevision:at.revision,afterRevision:saved.revision,kinds:changes}}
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
      // Search is active-only; an archived duplicate must not be recreated
      // simply because it no longer appears in the selection UI.
      if(db.prepare(`SELECT json_extract(data,'$.text') AS name FROM ${customerCatalog(db)} WHERE kind='entity'`).all()
        .some(existing=>typeof existing.name==='string'&&nameKey(existing.name)===nameKey(name)))
        return conflict('Há cadastro ativo ou histórico com este nome. Consulte a identidade antes de criar outro.')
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
    if(db.prepare("SELECT 1 FROM ai_tool_mutations WHERE operation='financeiro.recebimento.pendencia' AND COALESCE(json_extract(change_json,'$.change.evidenceHash'),json_extract(change_json,'$.evidenceHash'))=? AND COALESCE(json_extract(change_json,'$.change.atendimentoId'),json_extract(change_json,'$.atendimentoId'))=?").get(evidenceHash,at.id))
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
