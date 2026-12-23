import {hasPrincipalEntity,updatePrincipalChoices} from './primary-entity-v51.ts'
import {funnelIdentities} from './primary-contact.ts'
import {checkNewPhone,confirmedPhones} from './phone-confirmation.ts'
import {isDeepStrictEqual} from 'node:util'
import {finishPrimaryContactRewrite} from './primary-contact.ts'
import {transaction} from './scenarios.ts'
import {contactCatalog,contactOwnerColumn} from './customer-catalog.ts'
import {hasArchivedEntityReference,assertNoArchivedEntityReference} from './registry-lifecycle.ts'
import type {CustomerReferences} from '../shared/customer.ts'
import { salesChannels } from '../shared/sales.ts'
import { CustomerRepository } from './customers.ts'
import{initializeFinancialSettings}from'./financial-initialization.ts'
import{initializeVehicleComposition}from'./default-vehicle-composition.ts'
import {createHash,randomUUID} from 'node:crypto'
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite'
import { ATENDIMENTO_PURPOSES, ATENDIMENTO_STAGES, administrativeDuplicatePrefix, isAdministrativeDuplicate } from '../shared/contracts.ts'
import type { Atendimento, AtendimentoList, AtendimentoStage, DuplicateAtendimento } from '../shared/contracts.ts'
import { ServiceError } from './errors.ts'
import {parseDeliveryDate,deliveryReason,writeDeliveryDate} from './delivery-date.ts'

import {canonicalizeCustomerInputPhone} from './phone.ts'

import {closureKind} from '../shared/closure.ts'
const textLimits = { phone: 250, name: 250, vehicle: 250, brand: 150, model: 250, plate: 100, reason: 8000, notes: 8000, rejectionReason: 2000 } as const
const writable = new Set([...Object.keys(textLimits), 'fabricationYear', 'modelYear', 'stage', 'purpose', 'explicitRefusal', 'references', 'confirmedPhones', 'closed', 'deliveryDate', 'deliveryDateReason', 'channel'])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function invalid(message: string): never { throw new ServiceError(400, 'INVALID_ATENDIMENTO', message) }

export class PossibleDuplicateAtendimentoError extends ServiceError {
  readonly candidates:DuplicateAtendimento[]
  readonly confirmationToken:string
  constructor(candidates: DuplicateAtendimento[],confirmationToken:string) {
    super(409,'ATENDIMENTO_DUPLICATE_REVIEW','Já existe Atendimento em aberto para este contato e veículo. Confira antes de criar outro.')
    this.candidates=candidates
    this.confirmationToken=confirmationToken
  }
}

export function normalizedPlate(value:string) {return value.toUpperCase().replace(/[^A-Z0-9]/g,'')}

function validate(input: unknown, patch: boolean) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Envie os campos do Atendimento em um objeto JSON.')
  const source = input as Record<string, unknown>
  for (const key of Object.keys(source)) if (!writable.has(key) && !(patch && key === 'revision') && !(!patch && ['duplicateConfirmation','acquisitionSource'].includes(key))) invalid(`Campo não permitido: ${key}.`)
  if(source.duplicateConfirmation!==undefined && (patch||typeof source.duplicateConfirmation!=='string'||!/^[a-f0-9]{64}$/.test(source.duplicateConfirmation))) invalid('Confirmação de duplicidade inválida.')
  if (patch && (!Number.isSafeInteger(source.revision) || Number(source.revision) < 1)) invalid('Informe a revisão do Atendimento que está editando.')
  const output: Record<string, string | boolean | number | null> = {}
  for (const [key, limit] of Object.entries(textLimits)) {
    if (source[key] === undefined) continue
    if (typeof source[key] !== 'string' || source[key].length > limit) invalid(`Campo ${key} inválido ou maior que ${limit} caracteres.`)
    output[key] = key === 'plate' ? source[key].trim().toUpperCase() : source[key].trim()
  }
  if(typeof output.phone==='string' && output.phone && !/\d/.test(output.phone))invalid('Telefone informado inválido.')
  for (const key of ['fabricationYear', 'modelYear'] as const) {
    if (source[key] === undefined) continue
    if (source[key] === null) { output[key] = null; continue }
    if (typeof source[key] !== 'string' || (source[key] !== '' && !/^(?:19|20)\d{2}$/.test(source[key] as string))) invalid(`Campo ${key} inválido. Informe um ano de quatro dígitos.`)
    output[key] = source[key] as string
  }
  if (source.deliveryDate !== undefined) output.deliveryDate=parseDeliveryDate(source.deliveryDate)
  if(source.channel!==undefined&&(typeof source.channel!=='string'||source.channel.length>100))invalid('Canal de aquisição inválido.')
  const channelsBySource={manual:'Balcão',whatsapp:'WhatsApp',email:'Seguradora',association:'Seguradora',insurer:'Seguradora'} as const
  if(source.acquisitionSource!==undefined&&(typeof source.acquisitionSource!=='string'||!Object.hasOwn(channelsBySource,source.acquisitionSource)))invalid('Origem de aquisição inválida.')
  const channel=source.channel as string|undefined ?? (source.acquisitionSource===undefined?undefined:channelsBySource[source.acquisitionSource as keyof typeof channelsBySource])
  const dateReason=deliveryReason(source.deliveryDateReason,'Alteração manual nas configurações do Atendimento')
  if (source.purpose !== undefined) {
    if (typeof source.purpose !== 'string' || !Object.hasOwn(ATENDIMENTO_PURPOSES,source.purpose)) invalid('Finalidade inválida.')
    output.purpose = source.purpose
  }
  if (source.stage !== undefined) {
    if (!ATENDIMENTO_STAGES.some(stage => stage.id === source.stage)) invalid('Fase comercial inválida.')
    output.stage = String(source.stage)
  }
  if (source.explicitRefusal !== undefined) {
    if (typeof source.explicitRefusal !== 'boolean') invalid('A confirmação de recusa deve ser verdadeira ou falsa.')
    output.explicitRefusal = source.explicitRefusal
  }
  if(source.closed!==undefined){if(typeof source.closed!=='boolean')invalid('Encerramento inválido.')}
  if (patch && source.closed===undefined && source.references===undefined && channel===undefined && !Object.keys(output).length) invalid('Informe ao menos um campo para atualizar.')
  return { fields: output, confirmation:confirmedPhones(source.confirmedPhones), channel, dateReason, revision: Number(source.revision), references: source.references, closed: source.closed as boolean|undefined, duplicateConfirmation:source.duplicateConfirmation as string|undefined }
}

function map(row: Record<string, SQLOutputValue>): Atendimento {
  return {
    ...(row.purpose==null?{}:{purpose:row.purpose as Atendimento['purpose']}),
    ...(row.closed_at==null?{}:{closedAt:String(row.closed_at)}),
    ...(row.display_number==null?{}:{displayNumber:'AT'+String(row.display_number).padStart(6,'0')}),
    id: String(row.id), phone: String(row.phone??''), phoneNormalized: row.phone_normalized == null ? null : String(row.phone_normalized),
    name: String(row.name), vehicle: String(row.vehicle), brand: String(row.brand), model: String(row.model),
    fabricationYear: row.fabrication_year == null ? null : String(row.fabrication_year),
    modelYear: row.model_year == null ? null : String(row.model_year),
    ...(row.delivery_date==null?{}:{deliveryDate:String(row.delivery_date)}), plate: String(row.plate),
    reason: String(row.reason), notes: String(row.notes), stage: String(row.funnel_stage??row.stage) as AtendimentoStage,
    rejectionReason: String(row.rejection_reason), explicitRefusal: row.explicit_refusal === 1,
    createdAt: String(row.created_at), updatedAt: String(row.updated_at), revision: Number(row.revision),
  }
}

function checkRefusal(record: Atendimento) {
  if (record.purpose==='non_commercial' && record.stage!=='novo-lead' && record.stage!=='rejeitados')
    invalid('Classifique o Atendimento como comercial antes de alterar a fase comercial.')
  if(record.stage!=='rejeitados' && record.explicitRefusal)invalid('Recusa exige a etapa Rejeitados.')
  if (record.stage === 'rejeitados' && !record.rejectionReason.trim()) invalid('Registre o motivo do encerramento.')
}

// Scheduling alone no longer implies a sale. Only operational records leave
// the commercial funnel. Complementary documents have their own sales cards.
export const operationalAtendimentos=`
  SELECT e.atendimento_id FROM production_experiences e
  LEFT JOIN erp_workshop_events w ON w.sequence=(
    SELECT max(sequence) FROM erp_workshop_events WHERE experience_id=e.id)
  WHERE EXISTS (SELECT 1 FROM current_commercial c WHERE c.experience_id=e.id AND c.amount IS NOT NULL) OR w.commercial_closed_at IS NOT NULL OR EXISTS (
    SELECT 1 FROM production_budget_transitions t JOIN budget_versions b ON b.id=t.budget_version_id
    WHERE json_extract(b.snapshot,'$.fixedPriceRevision') IS NULL AND t.atendimento_id=e.atendimento_id AND t.state IN ('consented','authorized','executed')
      AND t.id=(SELECT max(latest.id) FROM production_budget_transitions latest
        WHERE latest.atendimento_id=t.atendimento_id AND latest.budget_version_id=t.budget_version_id)
      AND NOT EXISTS(SELECT 1 FROM budget_cancellations c WHERE c.budget_version_id=t.budget_version_id)
  )`

export class AtendimentoRepository {
  readonly db: DatabaseSync
  constructor(db: DatabaseSync) { this.db = db }
  // Only used for historical V1 test fixtures. A missing column is a
  // schema mismatch; other SQLite failures must surface unchanged.
  private oldSchema(error: unknown): boolean {
    return error instanceof Error && /no column named fabrication_year|no such column: fabrication_year/.test(error.message)
  }

  ready() { this.db.prepare('SELECT 1 FROM atendimentos LIMIT 1').get() }

  list({ q = '', limit = 50, offset = 0, funnel = false, stage }: { q?: string; limit?: number; offset?: number; funnel?: boolean; stage?: AtendimentoStage } = {}): AtendimentoList {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(offset) || offset < 0) invalid('Parâmetros de busca inválidos.')
    const matched=this.searchCondition(q)
    if(stage!==undefined&&!ATENDIMENTO_STAGES.some(item=>item.id===stage))invalid('Etapa inválida.')
    const stageColumn=stage!==undefined && this.db.prepare("SELECT 1 FROM pragma_table_xinfo('atendimentos') WHERE name='funnel_stage'").get()?'funnel_stage':'stage'
    const where=(funnel ? `id NOT IN (${operationalAtendimentos}) AND ` : '')+(stage===undefined?'':stageColumn+'=? AND ')+matched.where
    const values=stage===undefined?matched.values:[stage,...matched.values]
    const total = Number(this.db.prepare(`SELECT count(*) AS total FROM atendimentos WHERE ${where}`).get(...values)!.total)
    const items = this.db.prepare(`SELECT ${this.selectColumns()} FROM atendimentos WHERE ${where} ORDER BY updated_at DESC,id ASC LIMIT ? OFFSET ?`).all(...values, limit, offset).map(map)
    return { items, total, nextOffset: offset + items.length < total ? offset + items.length : null, stages: ATENDIMENTO_STAGES }
  }

  matchingIds(q: string) {
    const {where,values}=this.searchCondition(q)
    return this.db.prepare(`SELECT id FROM atendimentos WHERE ${where}`).all(...values).map(row=>String(row.id))
  }

  private searchCondition(q: string) {
    if (q.length > 150) invalid('Parâmetros de busca inválidos.')
    const term=q.trim()
    const escaped = fold(term).replace(/[\\%_]/g, '\\$&')
    const search = `%${escaped}%`
    const digits = /^[+\d\s().-]+$/.test(term) ? term.replace(/[^\d+]/g, '') : ''
    const legacy=!new CustomerRepository(this.db).storesKnownPhones()
    let where = `(search_text LIKE ? ESCAPE '\\'`
    if(legacy)where+=` OR (? != '' AND replace(replace(replace(replace(phone,' ',''),'(',''),')',''),'-','') LIKE ?)`
    const values: (string|number)[] = [search,...(legacy?[digits,`%${digits}%`]:[])]
    if (digits&&this.db.prepare("SELECT count(*) AS total FROM sqlite_schema WHERE name IN ('atendimento_references','customer_records')").get()?.total===2) {
      where+=` OR EXISTS (
        SELECT 1 FROM atendimento_references r JOIN ${contactCatalog(this.db)} c ON c.id=r.record_id
        WHERE r.atendimento_id=atendimentos.id AND r.kind='contact' AND coalesce(json_extract(c.data,'$.civilPhone'),c.phone_normalized) LIKE ?
      )`
      values.push(`%${digits}%`)
    }
    const displayNumber=/^AT\s*0*(\d{1,12})$/i.exec(term)
    if (displayNumber&&this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_numbers'").get()) {
      values.push(Number(displayNumber[1]))
      return {where:where+' OR id=(SELECT atendimento_id FROM atendimento_numbers WHERE number=?))',values}
    }
    return {where:where+')',values}
  }

  private selectColumns() {return this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_numbers'").get()?"atendimentos.*, (SELECT number FROM atendimento_numbers WHERE atendimento_id=atendimentos.id) AS display_number":'atendimentos.*'}

  get(id: string, includeReferences = false): Atendimento {
    if (!uuid.test(id)) throw new ServiceError(404, 'NOT_FOUND', 'Atendimento não encontrado.')
    const row = this.db.prepare(`SELECT ${this.selectColumns()} FROM atendimentos WHERE id=?`).get(id)
    if (!row) throw new ServiceError(404, 'NOT_FOUND', 'Atendimento não encontrado.')
    const record=map(row)
    const customers=new CustomerRepository(this.db)
    if(includeReferences && customers.available())record.references=customers.references(id)
    if(includeReferences&&hasPrincipalEntity(this.db))record.principalIdentity=funnelIdentities(this.db,[id]).get(id)
    if(includeReferences&&this.hasOriginTable()){
      const metadata=this.db.prepare('SELECT origin,channel FROM erp_experience_origin WHERE atendimento_id=?').get(id)
      if(metadata){record.origin=metadata.origin as Atendimento['origin'];record.channel=String(metadata.channel??'')}
    }
    return includeReferences||!Object.hasOwn(row,'phone') ? customers.present([record])[0]! : record
  }

  private hasOriginTable() {return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_experience_origin'").get()}
  private saveChannel(id:string,channel:string|undefined) {
    if(channel===undefined)return
    if(!this.hasOriginTable())invalid('Cadastro de canal indisponível nesta versão do banco.')
    const old=this.db.prepare('SELECT channel FROM erp_experience_origin WHERE atendimento_id=?').get(id)
    if(channel&&channel!==old?.channel&&!salesChannels.some(candidate=>candidate===channel))invalid('Selecione um canal de aquisição válido.')
    this.db.prepare(`INSERT INTO erp_experience_origin(atendimento_id,origin,previous_experience_id,channel) VALUES(?,'initial',NULL,?)
      ON CONFLICT(atendimento_id) DO UPDATE SET channel=excluded.channel`).run(id,channel||null)
    if((old?.channel??'')!==channel&&this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='erp_sales_context'").get())
      this.db.prepare('UPDATE erp_sales_context SET revision=revision+1 WHERE atendimento_id=?').run(id)
  }

  private possibleDuplicates(record:{phoneNormalized:string|null;plate:string},refs:CustomerReferences|undefined):DuplicateAtendimento[] {
    const phone=record.phoneNormalized,contactIds=[...new Set((refs?.contact??[]).flatMap(ref=>ref.id?[ref.id]:[]))]
    if(!phone&&!contactIds.length)return []
    const refIdMatch=contactIds.length?`r.record_id IN (${contactIds.map(()=>'?').join(',')})`:'0'
    const refPhoneMatch=phone?`(r.record_id IS NULL AND funix_customer_phone(json_extract(r.data,'$.text'))=?
      OR EXISTS(SELECT 1 FROM ${contactCatalog(this.db)} c WHERE c.id=r.record_id
        AND c.kind='contact' AND coalesce(json_extract(c.data,'$.civilPhone'),c.phone_normalized)=?))`:'0'
    const legacy=!new CustomerRepository(this.db).storesKnownPhones()
    const conditions=[...(phone&&legacy?['a.phone_normalized=?']:[]),
      `EXISTS (SELECT 1 FROM atendimento_references r WHERE r.atendimento_id=a.id AND r.kind='contact'
        AND (${refIdMatch} OR (${refPhoneMatch})))`]
    const args=[...(phone&&legacy?[phone]:[]),...contactIds,...(phone?[phone,phone]:[])]
    const rows=this.db.prepare(`SELECT a.id,a.name,a.vehicle,a.plate,a.stage,a.revision
      FROM atendimentos a WHERE a.closed_at IS NULL AND a.stage<>'rejeitados'
      AND (${conditions.join(' OR ')}) ORDER BY a.created_at DESC,a.id ASC`).all(...args)
    const plate=normalizedPlate(record.plate)
    return rows.filter(row=>!plate||!normalizedPlate(String(row.plate))||normalizedPlate(String(row.plate))===plate)
      .map(row=>({id:String(row.id),name:String(row.name),vehicle:String(row.vehicle),
        plate:String(row.plate),stage:String(row.stage),revision:Number(row.revision)}))
  }

  /** Validate the resolved identity before committing the manual opening.
   * Inbound triage and historical imports can still carry partial identities. */
  createFromForm(input:unknown):Atendimento {
    return transaction(this.db,()=>{
      const saved=this.create(input,true,true)
      if(contactOwnerColumn(this.db)==='owner_entity_id'){
        const identity=saved.principalIdentity
        if(!identity?.entityId||!identity.contactId||!identity.phone)
          throw new ServiceError(422,'PRIMARY_CONTACT_REQUIRED','Defina uma entidade principal com telefone válido para abrir o Atendimento.')
      }
      return saved
    })
  }

  create(input: unknown, inTransaction = false, manual = false): Atendimento {
    const { fields, confirmation, channel, references, closed, dateReason, duplicateConfirmation } = validate(input, false)
    if(duplicateConfirmation&&!manual)invalid('Confirmação de duplicidade indisponível para criação automática.')
    const customers=new CustomerRepository(this.db)
    if (!inTransaction) this.db.exec('BEGIN IMMEDIATE')
    try {
      // Check before mutating shared customer references: a manual lead using an existing
      // number must see the open case warning before the ownership gate for new records.
      if(manual){
        const draftRefs=references===undefined?undefined:customers.validate(references)
        const draftIdentity=draftRefs?customers.primaryFields(draftRefs):fields
        const candidatePhone=typeof draftIdentity.phone==='string'?customers.normalizeContactPhone(draftIdentity.phone,true):null
        const candidatePlate=typeof draftIdentity.plate==='string'?draftIdentity.plate:''
        const candidates=this.possibleDuplicates({phoneNormalized:candidatePhone,plate:candidatePlate},draftRefs)
        if(candidates.length){
          const confirmationToken=createHash('sha256').update(JSON.stringify([
            candidatePhone,normalizedPlate(candidatePlate),
            [...new Set((draftRefs?.contact??[]).flatMap(ref=>ref.id?[ref.id]:[]))].sort(),
            candidates.map(({id,revision})=>[id,revision]),
          ])).digest('hex')
          if(confirmationToken!==duplicateConfirmation)
            throw new PossibleDuplicateAtendimentoError(candidates,confirmationToken)
        }
      }
      const {refs}=this.manualReferences(customers,fields,references,manual,confirmation)
      if(refs)Object.assign(fields,references===undefined?this.identityFields(customers,refs):customers.primaryFields(refs))
      const now = new Date().toISOString()
      const record: Atendimento = { id: randomUUID(), phone: '', phoneNormalized: null, name: '', vehicle: '', brand: '', model: '', fabricationYear: null, modelYear: null, plate: '', reason: '', notes: '', stage: 'novo-lead', rejectionReason: '', explicitRefusal: false, createdAt: now, updatedAt: now, revision: 1, ...fields }
      record.phoneNormalized = customers.normalizeContactPhone(record.phone)
      if(record.rejectionReason.startsWith(administrativeDuplicatePrefix))invalid('Motivo reservado à regularização de duplicidade.')
      checkRefusal(record)
      const administrative=record.stage==='rejeitados'&&!record.explicitRefusal
      if(record.stage==='ultimo-contato'||manual&&(administrative||record.explicitRefusal||closed||record.purpose==='non_commercial'||record.rejectionReason))invalid('Crie o contato antes de encaminhar ou encerrar.')
      const storedStage=administrative?'novo-lead':record.stage
      try {
        const legacy=!customers.storesKnownPhones()
        this.db.prepare(`INSERT INTO atendimentos(id,${legacy?'phone,phone_normalized,':''}name,vehicle,brand,model,fabrication_year,model_year,plate,reason,notes,search_text,stage,rejection_reason,explicit_refusal,created_at,updated_at,revision) VALUES (?,${legacy?'?,?,':''}?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(record.id, ...(legacy?[record.phone,record.phoneNormalized]:[]), record.name, record.vehicle, record.brand, record.model, record.fabricationYear, record.modelYear, record.plate, record.reason, record.notes, searchText(record,!customers.storesKnownPhones()), storedStage, record.rejectionReason, record.explicitRefusal ? 1 : 0, now, now, 1)
      } catch(error) {
        if(!this.oldSchema(error)) throw error
        if(record.fabricationYear!==null && record.fabricationYear!=='' || record.modelYear!==null && record.modelYear!=='') invalid('Banco antigo não aceita anos independentes; migração necessária.')
        this.db.prepare(`INSERT INTO atendimentos(id,phone,phone_normalized,name,vehicle,brand,model,plate,reason,notes,search_text,stage,rejection_reason,explicit_refusal,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(record.id, record.phone, record.phoneNormalized, record.name, record.vehicle, record.brand, record.model, record.plate, record.reason, record.notes, searchText(record,!customers.storesKnownPhones()), storedStage, record.rejectionReason, record.explicitRefusal ? 1 : 0, now, now, 1)
      }
      if(record.purpose)this.db.prepare('UPDATE atendimentos SET purpose=? WHERE id=?').run(record.purpose,record.id)
      if(record.deliveryDate)writeDeliveryDate(this.db,record.id,null,record.deliveryDate,dateReason,now,false)
      if(this.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='pricing_configuration'").get())initializeFinancialSettings(this.db,record.id,true)
      if(closed!==undefined||administrative)this.db.prepare('UPDATE atendimentos SET closed_at=? WHERE id=?').run(closed||administrative?now:null,record.id)
      if(refs)customers.saveReferences(record.id,refs)
      this.saveChannel(record.id,channel)
      initializeVehicleComposition(this.db,record.id,now)
      const saved=this.get(record.id,manual)
      if (!inTransaction) this.db.exec('COMMIT')
      return saved
    }catch(error){if (!inTransaction) this.db.exec('ROLLBACK');throw error}
  }

  update(id: string, input: unknown, includeReferences = false, manual = false, inTransaction = false): Atendimento {
    if(!inTransaction)this.db.exec('BEGIN IMMEDIATE')
    try {const saved=this.updateRecord(id,input,manual);const result=includeReferences?this.get(id,true):saved;if(!inTransaction)this.db.exec('COMMIT');return result}
    catch(error){if(!inTransaction)this.db.exec('ROLLBACK');throw error}
  }
  private identityFields(customers:CustomerRepository,refs:CustomerReferences) {
    const {name,phone}=customers.primaryFields(refs)
    return {name,phone}
  }

  private manualReferences(customers:CustomerRepository,fields:Record<string,unknown>,references:unknown,manual:boolean,confirmation:string[],previous?:CustomerReferences):{refs?:CustomerReferences;choiceOnly?:{contact?:string;entity?:string}} {
    if(references!==undefined){
      let refs=customers.validate(references)
      if(manual&&hasPrincipalEntity(this.db))for(const contact of refs.contact)
        if(!contact.id&&!previous?.contact.some(c=>!c.id&&c.text===contact.text))checkNewPhone(contact.text,confirmation)
      const selected=refs.contact.find(ref=>ref.makePrimary)
      const entity=refs.person.find(ref=>ref.makePrincipalEntity)
      if(previous&&entity&&!entity.id)invalid('Selecione uma entidade já vinculada.')
      if((selected||entity)&&previous){
        const withoutSelection={...refs,contact:refs.contact.map(({makePrimary:_command,...contact})=>contact),person:refs.person.map(({makePrincipalEntity:_command,...person})=>person)}
        if(isDeepStrictEqual(withoutSelection,customers.validate(previous)))
          return {refs:previous,choiceOnly:{contact:selected?.id??undefined,entity:entity?.id??undefined}}
      }
      if(manual)refs=customers.resolveManualVehicleReference(refs,previous)
      const resolved=manual||customers.storesKnownPhones()||refs.person.some(ref=>ref.id)?customers.resolveManualContactReferences(refs,previous):refs
      if(entity&&!resolved.person.some(ref=>ref.id&&ref.makePrincipalEntity&&(entity.id?ref.id===entity.id:ref.participantKey===entity.participantKey)))invalid('Entidade principal inválida.')
      if(selected&&!resolved.contact.some(ref=>ref.id===selected.id&&ref.makePrimary))invalid('Contato principal inválido.')
      return {refs:resolved}
    }
    if(manual&&hasPrincipalEntity(this.db)&&!previous&&typeof fields.name==='string'&&fields.name&&!fields.phone)
      return {refs:customers.resolveManualContactReferences({person:[{id:null,text:fields.name}],contact:[],vehicle:[],payer:[]})}
    if((!manual&&!customers.storesKnownPhones())||!customers.available()||typeof fields.phone!=='string')return {}
    if(manual&&hasPrincipalEntity(this.db)&&!previous?.contact.some(c=>c.text===fields.phone))checkNewPhone(fields.phone,confirmation)
    const normalized=manual?customers.cadastralPhone(fields.phone):customers.normalizeContactPhone(fields.phone,true)
    if(!normalized){
      if(customers.storesKnownPhones()){
        if(fields.phone.trim())invalid('Telefone inválido.')
        if(previous?.contact.some(ref=>ref.id))
          throw new ServiceError(409,'SHARED_CUSTOMER_REFERENCE','Remova o vínculo na seleção de Contatos do Atendimento.')
      }
      return {}
    }
    const inputPhone=customers.storesKnownPhones()?normalized:canonicalizeCustomerInputPhone(fields.phone)
    fields.phone=inputPhone
    const person=previous?.person??[]
    if(person[0]?.id&&typeof fields.name==='string'&&fields.name!==person[0].text)
      throw new ServiceError(409,'SHARED_CUSTOMER_REFERENCE','Edite o titular no cadastro compartilhado.')
    const contact=previous?.contact??[]
    const primary=contact[0]
    return {refs:customers.resolveManualContactReferences({
      person:typeof fields.name==='string'&&!person[0]?.id?[{id:null,text:fields.name},...person.slice(1)]:
        manual&&!previous&&contactOwnerColumn(this.db)==='owner_entity_id'?[{id:null,text:''}]:person,
      contact:[primary?.id&&customers.normalizeContactPhone(primary.text)===customers.normalizeContactPhone(inputPhone)?primary:{id:null,text:inputPhone},...contact.slice(1)],
      vehicle:previous?.vehicle??[],payer:previous?.payer??[],
    },previous)}
  }

  rejectDuplicate(duplicate: Atendimento, canonical: Atendimento, occurredAt: string) {
    if(!this.db.isTransaction)throw new Error('A regularização exige transação com auditoria.')
    const result=this.db.prepare(`UPDATE atendimentos SET closed_at=?, explicit_refusal=0,
      rejection_reason=?, updated_at=?, revision=revision+1 WHERE id=? AND revision=?`)
      .run(occurredAt,administrativeDuplicatePrefix+(canonical.displayNumber??canonical.id),
        occurredAt,duplicate.id,duplicate.revision)
    if(!result.changes)throw new ServiceError(409,'VERSION_CONFLICT','Releia o Atendimento antes de regularizar.')
    return this.get(duplicate.id,true)
  }

  private updateRecord(id: string, input: unknown, manual:boolean): Atendimento {
    const { fields, confirmation, channel, revision, references, closed: requestedClosed, dateReason } = validate(input, true)
    let closed=requestedClosed
    const customers=new CustomerRepository(this.db)
    const old=this.get(id)
    if(old.revision!==revision)throw new ServiceError(409,'VERSION_CONFLICT','Este Atendimento mudou em outra edição. Reabra o registro antes de salvar novamente; seus campos não foram gravados.')
    const kind=closureKind(String(fields.rejectionReason??''))
    if(manual){
      if(fields.stage===undefined&&(fields.explicitRefusal!==undefined||fields.rejectionReason!==undefined))invalid('Informe a etapa da decisão.')
      if(fields.purpose!==undefined&&fields.purpose!==old.purpose&&fields.purpose!=='commercial')invalid('Selecione os motivos não comerciais ao encerrar.')
      if(closed===true&&fields.stage!=='rejeitados')invalid('Use Encerrar atendimento.')
      if(fields.stage==='rejeitados'){
        if(old.stage==='rejeitados')invalid('Reabra o atendimento antes de outra decisão.')
        if(!kind||fields.explicitRefusal)invalid('Selecione motivos compatíveis para o encerramento.')
        if(kind==='conversation'){
          if(this.db.prepare('SELECT 1 FROM production_experiences WHERE atendimento_id=?').get(id))invalid('A Experiência exige vínculo comercial.')
          fields.purpose='non_commercial'
        }
      }else if(fields.rejectionReason)invalid('Informe os motivos somente ao finalizar o atendimento.')
      if(fields.stage!==undefined&&fields.stage!==old.stage&&old.stage==='ultimo-contato'&&fields.stage!=='rejeitados')fields.rejectionReason=''
    }
    const previous=customers.available()?customers.references(id):undefined
    const previousContacts=previous?.contact??[]
    // Keep the closed historical case readable and allow a notes-only update.
    // No reopening, reference rewrite, or identity/stage changes through this path.
    if(hasArchivedEntityReference(this.db,id)&&(references!==undefined||closed!==undefined||channel!==undefined||
      Object.keys(fields).some(key=>key!=='notes')))assertNoArchivedEntityReference(this.db,id)
    const {refs,choiceOnly}=this.manualReferences(customers,fields,references,manual,confirmation,previous)
    if(manual&&references!==undefined&&refs&&previous&&this.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='production_experiences'").get()){
      const experience=this.db.prepare("SELECT vehicle_json,customer_json FROM production_experiences WHERE atendimento_id=?").get(id)
      if(experience){
        const beforeVehicle=previous.vehicle[0],afterVehicle=refs.vehicle[0]
        const capturedCustomer=JSON.parse(String(experience.customer_json)) as {id?:string|null}
        const vehicleChanged=!!beforeVehicle?.id&&afterVehicle?.id!==beforeVehicle.id
        const customerRemoved=!!capturedCustomer.id&&previous.person.some(p=>p.id===capturedCustomer.id)&&!refs.person.some(p=>p.id===capturedCustomer.id)
        if(vehicleChanged||customerRemoved)throw new ServiceError(409,'EXPERIENCE_IDENTITY_LOCKED','A Experiência já possui veículo e cliente registrados. Corrija o cadastro existente ou trate a troca em uma nova ficha sem alterar a Experiência.')
      }
    }
    if(refs)Object.assign(fields,references===undefined?this.identityFields(customers,refs):customers.primaryFields(refs,old))
    const record: Atendimento = { ...old, ...fields, revision: revision + 1, updatedAt: new Date().toISOString() }
    record.phoneNormalized = customers.normalizeContactPhone(record.phone)
    if (fields.purpose && record.purpose!=='commercial' && fields.stage===undefined) record.stage='novo-lead'
    if(fields.rejectionReason?.toString().startsWith(administrativeDuplicatePrefix)&&
       (!isAdministrativeDuplicate(old)||fields.rejectionReason!==old.rejectionReason||closed===true))
      invalid('Motivo reservado à regularização de duplicidade.')
    if(fields.stage==='rejeitados'){
      record.explicitRefusal=fields.explicitRefusal===true
      closed=!(manual&&kind==='conversation')
    }else if(closed===false || (fields.stage!==undefined && closed!==true && (old.closedAt||old.stage==='rejeitados'))){
      closed=false
      if(record.stage==='rejeitados')record.stage='novo-lead'
      record.explicitRefusal=false
      record.rejectionReason=''
    }
    if(fields.stage!==undefined && record.stage!=='rejeitados' && (record.stage!=='novo-lead'||old.stage==='rejeitados') && fields.purpose===undefined && old.purpose && old.purpose!=='commercial'){
      fields.purpose=record.purpose='commercial'
    }
    if(fields.stage!==undefined || !old.closedAt)checkRefusal(record)
    if((record.stage!==old.stage || closed===false && old.closedAt || fields.stage==='rejeitados') &&
       this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='production_experiences'").get() &&
       this.db.prepare(`SELECT 1 WHERE ? IN (${operationalAtendimentos})`).get(id))
      throw new ServiceError(409,'AI_EXPERIENCE_PROTECTED','A etapa de uma Experiência é controlada na operação.')
    // NULL keeps the last active legacy stage on administrative closure.
    // Converting a historical refusal must also satisfy the original CHECK.
    const legacyStage=record.stage==='ultimo-contato'||record.stage==='rejeitados'&&!record.explicitRefusal?null:record.stage
    const extension=record.stage==='ultimo-contato'?'ultimo-contato':record.stage==='rejeitados'&&!record.explicitRefusal&&closed===false?'conversation':null
    const stageAssignment="stage=coalesce(?,CASE WHEN stage='rejeitados' THEN 'novo-lead' ELSE stage END)"
    if(!customers.available())closed=undefined // pre-V19 databases have no closed_at
    const extensionChanged=fields.stage!==undefined||closed!==undefined||record.stage!==old.stage
    const useExtension=extensionChanged&&customers.available()&&this.db.prepare("SELECT 1 FROM pragma_table_xinfo('atendimentos') WHERE name='sales_extension'").get()
    const closure=(useExtension?'sales_extension=?,':'')+(closed===undefined?'':'closed_at=?,')
    const closureValues=closed===undefined?[]:[closed?old.closedAt??record.updatedAt:null]
    if(useExtension)closureValues.unshift(extension)
    let result
    try {
      const legacy=!customers.storesKnownPhones()
      result = this.db.prepare(`UPDATE atendimentos SET ${closure}${legacy?'phone=?,phone_normalized=?,':''}name=?,vehicle=?,brand=?,model=?,fabrication_year=?,model_year=?,plate=?,reason=?,notes=?,search_text=?,${stageAssignment},rejection_reason=?,explicit_refusal=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?`).run(...closureValues,...(legacy?[record.phone,record.phoneNormalized]:[]), record.name, record.vehicle, record.brand, record.model, record.fabricationYear, record.modelYear, record.plate, record.reason, record.notes, searchText(record,!customers.storesKnownPhones()), legacyStage, record.rejectionReason, record.explicitRefusal ? 1 : 0, record.updatedAt, id, revision)
    } catch(error) {
      if(!this.oldSchema(error)) throw error
      if(fields.fabricationYear!==undefined || fields.modelYear!==undefined) invalid('Banco antigo não aceita anos independentes; migração necessária.')
      result = this.db.prepare(`UPDATE atendimentos SET ${closure}phone=?,phone_normalized=?,name=?,vehicle=?,brand=?,model=?,plate=?,reason=?,notes=?,search_text=?,${stageAssignment},rejection_reason=?,explicit_refusal=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?`).run(...closureValues,record.phone, record.phoneNormalized, record.name, record.vehicle, record.brand, record.model, record.plate, record.reason, record.notes, searchText(record,!customers.storesKnownPhones()), legacyStage, record.rejectionReason, record.explicitRefusal ? 1 : 0, record.updatedAt, id, revision)
    }
    if (!result.changes) throw new ServiceError(409, 'VERSION_CONFLICT', 'Este Atendimento mudou em outra edição. Reabra o registro antes de salvar novamente; seus campos não foram gravados.')
    if(manual&&fields.stage==='rejeitados'&&useExtension){
      this.db.prepare(`UPDATE erp_sales_stage_events SET reason_version=1
        WHERE atendimento_id=? AND record_revision=? AND stage='rejeitados'`).run(id,record.revision)
    }
    if(fields.purpose!==undefined)this.db.prepare('UPDATE atendimentos SET purpose=? WHERE id=?').run(record.purpose!,id)
    if(fields.deliveryDate!==undefined)writeDeliveryDate(this.db,id,old.deliveryDate??null,record.deliveryDate??null,dateReason,record.updatedAt,false)
    this.saveChannel(id,channel)
    if(choiceOnly){
      if(hasPrincipalEntity(this.db))updatePrincipalChoices(this.db,id,choiceOnly.entity,choiceOnly.contact)
      else finishPrimaryContactRewrite(this.db,id,null,choiceOnly.contact)
    }
    else if(refs)customers.saveReferences(id,refs,previousContacts)
    else if(customers.available()){customers.applyLegacyFields(id,fields,manual);customers.invalidateContactContexts(id,previousContacts,customers.references(id).contact)}
    return this.get(id)
  }
}

function fold(text: string) { return text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR') }
export function searchText(record: Atendimento, includeLegacyPhone=false) {
  return fold([record.id,...(includeLegacyPhone?[record.phone]:[]),record.name,record.vehicle,record.brand,record.model,record.plate].join('\n'))
}
