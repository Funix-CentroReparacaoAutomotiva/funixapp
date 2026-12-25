import {canonicalSegment,identityView,preferContact,r2Ready} from './r2-schema.ts'
import {listEntitySegments} from './entity-registry.ts'
import {capturePrincipalChoices,hasPrincipalEntity,updatePrincipalChoices} from './primary-entity-v51.ts'
import {checkNewPhone,confirmedPhones} from './phone-confirmation.ts'
import {normalizeCadastralPhone} from './phone.ts'
import {finishPrimaryContactRewrite,supportsPrimaryContact} from './primary-contact.ts'
import {customerCatalog,contactCatalog,contactChannelCatalog,contactOwnerColumn,separatedContactPhones,cadastralContactPhoneSql} from './customer-catalog.ts'
import {saveEntityRegistration,validateEntityRegistration} from './entity-registry.ts'
import {assertRegistryActive,inactiveRegistrySql,assertNoArchivedEntityReference} from './registry-lifecycle.ts'
import {captureHistoryBoundary} from './chat/history-boundary.ts'
import {withConfirmedOwnerChange,registerCustomerInputPhoneFunction} from './customer-identity-schema.ts'
import {normalizeCustomerPhone as normalizePhone,normalizeCustomerInputPhone,canonicalizeCustomerInputPhone,normalizeKnownContactPhone,phoneSearchFragment} from './phone.ts'
import {AtendimentoRepository,searchText} from './atendimentos.ts'
import type {Atendimento} from '../shared/contracts.ts'
import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {EntityContactInput,CustomerRecord,CustomerReferences,CustomerReference,ReferenceKind} from '../shared/customer.ts'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {ServiceError} from './errors.ts'
import {inputObject,transaction} from './scenarios.ts'
const invalid=():never=>{throw new ServiceError(400,'INVALID_REFERENCE','Referência inválida.')}
const kinds=['person','contact','vehicle','payer'] as const
const normalizedVehiclePlate=(value:string)=>(value.trim().toUpperCase().replace(/[-\s]/g,''))
const validPlate=(value:string)=>/^[A-Z]{3}[0-9][A-Z0-9][0-9]{2}$/.test(value)
const comparable=(value:string)=>value.trim().normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('pt-BR')
export function pendingShortNumber(db:DatabaseSync,conversationId:string) {
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_confirmed_short_numbers'").get())return null
  return db.prepare(`SELECT COALESCE((SELECT a.pn FROM chat_provider_alias_evidence a WHERE a.instance=p.instance AND a.lid=p.remote_jid),p.remote_jid) AS jid,
    EXISTS(SELECT 1 FROM customer_channel_contacts v JOIN v20_associations a USING(conversation_id)
      WHERE v.contact_id=c.id AND a.unlinked_at IS NULL) AS active
    FROM ${contactCatalog(db)} c JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE c.kind='contact' AND c.conversation_id=? AND json_extract(c.data,'$.shortNumberReviewPending')=1`).get(conversationId)??null
}
export class CustomerRepository {
  readonly db:DatabaseSync
  constructor(db:DatabaseSync){this.db=db}
  available(){return !!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_records'").get()}
  storesKnownPhones() {
    return !!this.db.prepare("SELECT 1 FROM schema_migrations WHERE version=49").get()
  }
  normalizeContactPhone(value:string, input=false) {
    if(this.storesKnownPhones()){
      const operational=normalizeKnownContactPhone(value)
      // Confirming atypical syntax does not authorize a different dialed number.
      return hasPrincipalEntity(this.db)&&normalizeCadastralPhone(value)!==operational?null:operational
    }
    return input?normalizeCustomerInputPhone(value):normalizePhone(value)
  }
  cadastralPhone(value:string) {
    return hasPrincipalEntity(this.db)?normalizeCadastralPhone(value):this.normalizeContactPhone(value,true)
  }
  record(id:string):CustomerRecord {
    const record=this.readRecord(id)
    if(record.retiredContact)throw new ServiceError(409,'CONTACT_ARCHIVED','Este telefone foi retirado do cadastro.')
    if(!record.canonicalContactId)return record
    const canonical=this.readRecord(record.canonicalContactId)
    if(canonical.kind!=='contact'||canonical.canonicalContactId||canonical.retiredContact)invalid()
    return canonical
  }
  private readRecord(id:string,storedPhoneText=false):CustomerRecord&{segment?:string;canonicalContactId?:string;channelProvisional?:number;retiredContact?:unknown;transferChannelReview?:number;ownershipEndedAt?:string;ownershipStartedAt?:string;civilPhone?:string} {
    const catalog=customerCatalog(this.db)
    const r=this.db.prepare(`SELECT * FROM ${catalog} WHERE id=?`).get(id)
    if(!r)throw new ServiceError(404,'NOT_FOUND','Cadastro não encontrado.')
    const data=JSON.parse(String(r.data))
    // In the separated cadastral catalog, ordinary complete phones are read
    // from their indexed key, not from a redundant presentation string.
    // Civil regularization and unnumbered/legacy records still need their
    // existing exceptional representation until the structural migration.
    const indexedPhone=!storedPhoneText&&catalog==='customer_catalog'&&r.kind==='contact'?r.phone_normalized:null
    return {...data,text:data.civilPhone??indexedPhone??data.text??'',id:String(r.id),kind:r.kind,revision:Number(r.revision),conversationId:r.conversation_id,entityId:r.entity_id}
  }
  // Resolve homonyms without loading every channel or exposing contact history.
  withDisplayPhones(items:CustomerRecord[]):CustomerRecord[] {
    if(!items.length)return items
    const owner=contactOwnerColumn(this.db)
    const primary=r2Ready(this.db)?'id IN (SELECT contact_id FROM entity_current_preference WHERE entity_id=?) DESC,':''
    const lookup=this.db.prepare(`SELECT id FROM ${contactCatalog(this.db)}
      WHERE kind='contact' AND ${owner}=? AND ${inactiveRegistrySql}
        AND json_extract(data,'$.canonicalContactId') IS NULL AND json_extract(data,'$.retiredContact') IS NULL
        AND json_extract(data,'$.ownershipEndedAt') IS NULL
        AND coalesce(nullif(json_extract(data,'$.civilPhone'),''),nullif(phone_normalized,''),nullif(json_extract(data,'$.text'),'')) IS NOT NULL
      ORDER BY ${primary} rowid LIMIT 1`)
    return items.map(item=>{
      if(item.kind!=='entity')return item
      const found=primary?lookup.get(item.id,item.id):lookup.get(item.id)
      return found?{...item,displayPhone:this.record(String(found.id)).text}:item
    })
  }
  search(kind:string,q:string):CustomerRecord[] {
    if(!['entity','vehicle','contact'].includes(kind)||q.length>150)invalid()
    if(kind==='entity'&&phoneSearchFragment(q)){
      const owners=new Map<string,CustomerRecord>()
      for(const contact of this.search('contact',q)){
        if(!contact.entityId||contact.ownershipEndedAt)continue
        const owner=this.record(contact.entityId)
        if(!owner.registryInactiveAt)owners.set(owner.id,owner)
      }
      if(owners.size)return [...owners.values()]
    }
    if(kind==='vehicle'&&validPlate(normalizedVehiclePlate(q))){
      const exact=this.vehiclesByPlate(normalizedVehiclePlate(q)).filter(r=>!r.registryInactiveAt)
      if(exact.length)return exact.slice(0,20)
    }
    const phone=kind==='contact'?this.cadastralPhone(q):null
    if(phone)return this.phoneMatches(phone).filter(record=>!record.registryInactiveAt).slice(0,20)
    const digits=kind==='contact'?phoneSearchFragment(q):null
    if(digits){
      return this.db.prepare(`SELECT id FROM ${contactCatalog(this.db)} WHERE kind='contact'
        AND json_extract(data,'$.canonicalContactId') IS NULL AND json_extract(data,'$.retiredContact') IS NULL
        AND json_extract(data,'$.ownershipEndedAt') IS NULL
        AND ${inactiveRegistrySql} AND instr(${cadastralContactPhoneSql(this.db)},?)>0
        ORDER BY id LIMIT 20`).all(digits).map(r=>this.record(String(r.id)))
    }
    return this.db.prepare("SELECT id FROM "+customerCatalog(this.db)+" WHERE kind=? AND json_extract(data,'$.canonicalContactId') IS NULL AND json_extract(data,'$.retiredContact') IS NULL AND json_extract(data,'$.ownershipEndedAt') IS NULL AND "+inactiveRegistrySql+" AND data LIKE ? ESCAPE '\\' ORDER BY id LIMIT 20").all(kind,'%'+q.replace(/[\\%_]/g,'\\$&')+'%').map(r=>this.record(String(r.id)))
  }
  validateReference(raw:unknown,kind:ReferenceKind):CustomerReference {
    const r=inputObject(raw,['id','text','brand','model','plate','fabricationYear','modelYear','entityId','participantKey','payerType','email','commercialRecipient','primaryContact','legacyPrimary','primaryEligible','makePrimary','principalEntity','makePrincipalEntity','ownershipEndedAt','vehicleRevision','editVehicle','replaceVehicle','replaceEntity'])
    if(r.id!==null&&(typeof r.id!=='string'||r.id.length>100))invalid()
    if(typeof r.text!=='string'||r.text.length>250)invalid()
    const result:CustomerReference={id:r.id as string|null,text:String(r.text).trim()}
    if(r.payerType!==undefined){if(kind!=='payer'||!['Particular','Terceiro','Associação','Seguradora'].includes(String(r.payerType)))return invalid();result.payerType=r.payerType as CustomerReference['payerType']}
    if(r.participantKey!==undefined){if((kind!=='person'&&kind!=='contact')||typeof r.participantKey!=='string'||!/^[a-zA-Z0-9:_-]{1,120}$/.test(r.participantKey))return invalid();result.participantKey=r.participantKey}
    if(r.makePrincipalEntity!==undefined){
      if(kind!=='person'||r.makePrincipalEntity!==true||(!result.id&&!result.participantKey)||!hasPrincipalEntity(this.db))return invalid()
      result.makePrincipalEntity=true
    }
    if(r.makePrimary!==undefined){
      if(kind!=='contact'||r.makePrimary!==true||!result.id||!supportsPrimaryContact(this.db))return invalid()
      result.makePrimary=true
    }
    if(r.commercialRecipient!==undefined){
      if(kind!=='contact'||r.commercialRecipient!==true||!result.id)return invalid()
      result.commercialRecipient=true
    }
    if(r.email!==undefined){
      if(kind!=='contact'||typeof r.email!=='string')return invalid()
      const email=r.email.trim()
      if(email&&(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||(!result.id&&!result.text)))
        throw new ServiceError(400,'INVALID_CONTACT_EMAIL','Informe um e-mail válido para este contato.')
      result.email=email
    }
    if(r.vehicleRevision!==undefined){
      if(kind!=='vehicle'||!result.id||typeof r.vehicleRevision!=='number'||!Number.isSafeInteger(r.vehicleRevision)||r.vehicleRevision<1)return invalid()
      result.vehicleRevision=r.vehicleRevision
    }
    if(r.editVehicle!==undefined){
      if(kind!=='vehicle'||r.editVehicle!==true||result.vehicleRevision===undefined)return invalid()
      result.editVehicle=true
    }
    if(r.replaceVehicle!==undefined){if(kind!=='vehicle'||r.replaceVehicle!==true||r.editVehicle)return invalid();result.replaceVehicle=true}
    if(r.replaceEntity!==undefined){if(kind!=='person'||r.replaceEntity!==true)return invalid();result.replaceEntity=true}
    if(kind==='vehicle'){
      for(const key of ['brand','model'] as const){
        const value=r[key]
        if(value===undefined)continue
        if(typeof value!=='string'||value.length>120)return invalid()
        result[key]=value.trim()
      }
      if(result.brand!==undefined||result.model!==undefined)
        result.text=[result.brand,result.model].filter(Boolean).join(' ')
      if(r.plate!==undefined&&(typeof r.plate!=='string'||r.plate.length>100))invalid()
      result.plate=String(r.plate??'').trim().toUpperCase()
      for(const key of ['fabricationYear','modelYear']as const){if(r[key]!==undefined&&r[key]!==null&&(typeof r[key]!=='string'||(r[key]!==''&&!/^(19|20)\d{2}$/.test(String(r[key])))))invalid();result[key]=r[key] as string|null|undefined}
    }
    if(result.id){assertRegistryActive(this.db,result.id);const found=this.record(result.id);if(found.kind!==(kind==='person'||kind==='payer'?'entity':kind))invalid();result.id=found.id}
    return result
  }
  validate(raw:unknown):CustomerReferences {
    const source=inputObject(raw,[...kinds]),result={} as CustomerReferences
    for(const kind of kinds){if(!Array.isArray(source[kind])||source[kind].length>100)invalid();result[kind]=(source[kind] as unknown[]).map(r=>this.validateReference(r,kind))}
    if(result.contact.filter(c=>c.commercialRecipient).length>1||result.contact.filter(c=>c.makePrimary).length>1||result.person.filter(p=>p.makePrincipalEntity).length>1)invalid()
    for(const c of result.contact.filter(c=>c.commercialRecipient)){
      const stored=this.record(c.id!)
      if(!this.normalizeContactPhone(stored.text,true)||!stored.entityId||!result.person.some(p=>p.id===stored.entityId&&(!c.participantKey||p.participantKey===c.participantKey)))
        throw new ServiceError(400,'INVALID_COMMERCIAL_RECIPIENT','Selecione um telefone cadastrado de uma Entidade deste Atendimento.')
    }
    return result
  }
  vehiclesByPlate(plate:string) {
    return this.db.prepare("SELECT id FROM "+customerCatalog(this.db)+" WHERE kind='vehicle' AND upper(replace(replace(trim(coalesce(json_extract(data,'$.plate'),'')),'-',''),' ',''))=?").all(plate)
      .map(row=>this.record(String(row.id)))
  }

  /** Resolve or edit the vehicle in the same transaction as the Atendimento. */
  resolveManualVehicleReference(refs:CustomerReferences,previous?:CustomerReferences):CustomerReferences {
    if(refs.vehicle.length>Math.max(1,previous?.vehicle.length??0))
      throw new ServiceError(400,'SINGLE_VEHICLE','Cada Atendimento admite apenas um veículo.')
    const [draft,...historical]=refs.vehicle
    if(!draft)return refs
    const plate=normalizedVehiclePlate(draft.plate??'')
    if(draft.replaceVehicle){
      const prior=previous?.vehicle[0]
      if(!prior||(!prior.id&&!prior.plate))return invalid()
      if(draft.id&&draft.id===prior.id||plate&&plate===normalizedVehiclePlate(prior.plate??''))
        throw new ServiceError(409,'SAME_VEHICLE','Para corrigir o veículo atual, utilize Editar.')
      if(!draft.id&&validPlate(plate)&&this.vehiclesByPlate(plate).length)
        throw new ServiceError(409,'VEHICLE_PLATE_CONFLICT','Selecione explicitamente o veículo já cadastrado.')
    }
    if(draft.id){
      if(!draft.editVehicle)return refs
      if(draft.id!==previous?.vehicle[0]?.id)return invalid()
      const {text,brand,model,fabricationYear,modelYear}=draft
      const saved=this.saveRecord({kind:'vehicle',text,brand,model,plate,fabricationYear,modelYear,revision:draft.vehicleRevision},draft.id)
      return {...refs,vehicle:[{id:saved.id,text:saved.text,brand:saved.brand,model:saved.model,
        plate:saved.plate,fabricationYear:saved.fabricationYear,modelYear:saved.modelYear,vehicleRevision:saved.revision},...historical]}
    }
    if(!validPlate(plate))return refs
    const matches=this.vehiclesByPlate(plate)
    if(matches.length>1)throw new ServiceError(409,'VEHICLE_PLATE_CONFLICT','Há mais de um cadastro com essa placa. Selecione o cadastro correto.')
    const found=matches[0]
    const keys=['brand','model','fabricationYear','modelYear'] as const
    let resolved:CustomerRecord
    if(!found){
      resolved=this.saveRecord({kind:'vehicle',text:draft.text,plate,...Object.fromEntries(keys.map(key=>[key,draft[key]]))})
    }else{
      const conflict=keys.some(key=>!!draft[key]&&!!found[key]&&comparable(String(draft[key]))!==comparable(String(found[key])))||
        !!draft.text&&!!found.text&&!found.brand&&!found.model&&comparable(draft.text)!==comparable(found.text)
      if(conflict)throw new ServiceError(409,'VEHICLE_PLATE_CONFLICT','Essa placa já está cadastrada com outros dados. Selecione o veículo existente e revise o cadastro.')
      const fields=Object.fromEntries(keys.map(key=>[key,found[key]||draft[key]]))
      const enriched=keys.some(key=>!found[key]&&draft[key])||!found.text&&!!draft.text
      resolved=enriched?this.saveRecord({kind:'vehicle',text:found.text||draft.text,plate:found.plate,revision:found.revision,...fields},found.id):found
    }
    const {id,text,brand,model,fabricationYear,modelYear}=resolved
    return {...refs,vehicle:[{id,text,brand,model,plate:resolved.plate,fabricationYear,modelYear},...historical]}
  }
  primaryFields(refs:CustomerReferences,previous?:Atendimento) {
    const value=(kind:ReferenceKind)=>{const r=refs[kind][0];return r?.id?this.record(r.id):r}
    const person=value('person'),vehicle=value('vehicle')
    const first=refs.person[0]
    const selected=refs.contact.find(reference=>{
      const record=reference.id?this.record(reference.id):reference
      if(!record.text.trim())return false
      if(record.entityId&&first?.id!==record.entityId&&(first?.participantKey||refs.person.length>1))return false
      if(first?.participantKey)return reference.participantKey===first.participantKey||
        !reference.participantKey&&!!first.id&&first.id===record.entityId
      return !reference.participantKey&&(!!record.entityId||refs.person.length<=1)
    })
    const old=previous?this.references(previous.id,false).vehicle[0]:undefined,next=refs.vehicle[0]
    const unchanged=!!previous&&!next?.id&&old?.id===next?.id&&old?.text===next?.text&&old?.brand===next?.brand&&old?.model===next?.model&&(old?.plate??'')===(next?.plate??'')&&(old?.fabricationYear??null)===(next?.fabricationYear??null)&&(old?.modelYear??null)===(next?.modelYear??null)
    const vehicleFields=unchanged?{vehicle:previous.vehicle,model:previous.model,brand:previous.brand,plate:previous.plate,fabricationYear:previous.fabricationYear,modelYear:previous.modelYear}:{vehicle:vehicle?.text??'',model:vehicle?.model??vehicle?.text??'',brand:vehicle?.brand??'',plate:vehicle?.plate??'',fabricationYear:vehicle?.fabricationYear??null,modelYear:vehicle?.modelYear??null}
    return {name:person?.text??'',phone:(selected?.id?this.record(selected.id).text:selected?.text)??'',...vehicleFields}
  }
  commercialRecipient(atendimentoId:string) {
    const refs=this.references(atendimentoId)
    const legacyContact=!hasPrincipalEntity(this.db)?refs.contact.find(c=>c.primaryContact):undefined
    const person=refs.person.find(p=>p.principalEntity)??refs.person.find(p=>!!legacyContact?.entityId&&p.id===legacyContact.entityId)??(refs.person.length===1?refs.person[0]:undefined)??(refs.person.every(p=>!!p.id)?refs.person[0]:undefined)
    const ambiguous=()=>{throw new ServiceError(422,'COMMERCIAL_RECIPIENT_REQUIRED','Selecione o destinatário: defina a entidade e o contato principal.')}
    if(!person?.id){
      if(refs.person.filter(p=>p.id||p.text.trim()).length>1)ambiguous()
      return null
    }
    const eligible=(c:CustomerReference)=>!!c.id&&!c.ownershipEndedAt&&!!this.normalizeContactPhone(c.text,true)
    const contacts=r2Ready(this.db)?this.contacts(person.id).filter(eligible):refs.contact.filter(c=>eligible(c)&&(c.entityId===person.id||(!c.entityId&&refs.person.length===1)))
    const preferred=r2Ready(this.db)?this.db.prepare('SELECT contact_id FROM entity_current_preference WHERE entity_id=?').get(person.id)?.contact_id:null
    const global=preferred?this.contacts(person.id).find(c=>c.id===preferred&&!c.ownershipEndedAt&&this.normalizeContactPhone(c.text,true)):undefined
    const chosen=global??(r2Ready(this.db)?contacts[0]:contacts.find(c=>c.primaryContact)??(contacts.length===1?contacts[0]:undefined))
    if(!chosen?.id){
      if(contacts.length>1)ambiguous()
      return null
    }
    return {entityId:person.id,contactId:chosen.id,name:person.text,phone:chosen.text,explicit:false}
  }

  /** Revoke working context, retaining auditable N:N links and all messages. */
  invalidateContactContexts(at:string,before:CustomerReference[],after:CustomerReference[]) {
    const key=(r:CustomerReference|undefined)=>r?.id?'id:'+r.id:'text:'+(r?.text??'')
    const primaryChanged=key(before[0])!==key(after[0])
    const removed=before.filter(r=>r.id&&!after.some(n=>n.id===r.id))
    if(!primaryChanged&&!removed.length)return
    const channels=new Set<string>()
    if(primaryChanged)for(const row of this.db.prepare('SELECT conversation_id FROM v20_associations WHERE atendimento_id=? AND unlinked_at IS NULL').all(at))channels.add(String(row.conversation_id))
    for(const r of removed){const cid=this.record(r.id!).conversationId;if(cid)channels.add(cid)}
    const identities=new ConversationIdentities(this.db)
    for(const cid of [...channels]){
      const jid=identities.providerJid(cid),members=jid?identities.identityJids(jid):null
      if(members)for(const row of this.db.prepare(`SELECT id FROM chat_provider_conversations WHERE instance='funix_comercial' AND remote_jid IN (${members.map(()=>'?').join(',')})`).all(...members))channels.add(String(row.id))
    }
    for(const cid of channels){
      this.db.prepare('DELETE FROM v20_active_context WHERE conversation_id=? AND link_id IN (SELECT id FROM v20_associations WHERE atendimento_id=?)').run(cid,at)
      this.db.prepare('UPDATE v20_conversations SET context_revision=context_revision+1 WHERE id=?').run(cid)
    }
  }
  /** Resolve the participant's own numbers as a unit, never by global
   * person[0]/contact[0] positions. Flat references are a compatibility adapter.
   * Existing unkeyed clients retain their legacy behavior until migrated.
   */
  resolveManualContactReferences(refs:CustomerReferences,previous?:CustomerReferences) {
    refs={...refs,contact:refs.contact.map(ref=>{
      if(ref.id||previous?.contact.some(old=>!old.id&&old.text===ref.text&&old.participantKey===ref.participantKey))return ref
      const phone=this.cadastralPhone(ref.text)
      if(phone)this.assertNoUnindexedDialingContact(phone)
      return {...ref,text:this.storesKnownPhones()?phone??ref.text:canonicalizeCustomerInputPhone(ref.text)}
    })}
    if(!refs.person.some(p=>p.participantKey)&&!refs.contact.some(c=>c.participantKey)){
      const resolved=this.resolveLegacyContactReferences(refs,previous)
      return {...resolved,person:resolved.person.map(person=>this.materializeNamedPerson(person,previous))}
    }
    // Incoming WhatsApp and older clients may have appended a canonical
    // participant since the last grouped edit. Adopt only explicit ownership;
    // retain unmatched historical rows for review and never infer by position.
    const v51=hasPrincipalEntity(this.db)
    const groupedPeople=refs.person.map(person=>{
      if(!person.participantKey)return {...person,participantKey:randomUUID()}
      const saved=v51&&!person.id?previous?.person.find(p=>p.id&&p.participantKey===person.participantKey&&p.text===person.text):undefined
      return saved?{...person,id:saved.id}:person
    })
    const groupedPhones=refs.contact.map(c=>{
      if(c.participantKey||!c.id)return c
      const owner=this.record(c.id).entityId
      const matches=owner?groupedPeople.filter(p=>p.id===owner):[]
      return matches.length===1?{...c,participantKey:matches[0]!.participantKey}:c
    })
    refs={...refs,person:groupedPeople,contact:groupedPhones}
    const keys=new Set<string>(),used=new Set<string>(),people:CustomerReference[]=[],phones:CustomerReference[]=[]
    for(const person of refs.person){
      const key=person.participantKey
      if(!key||keys.has(key))return invalid()
      keys.add(key)
      const own=refs.contact.filter(c=>c.participantKey===key).map(c=>{
        if(!c.id)return c
        const stored=this.record(c.id)
        // Explicitly selected unowned civil number may be claimed by this
        // participant through the same ownership resolver, never by guessing.
        if(!stored.entityId&&!stored.conversationId&&this.cadastralPhone(stored.text))return {...c,id:null,text:stored.text}
        return c
      })
      // A selected Contact is authoritative about its owner, not the client key.
      for(const c of own)if(c.id){
        const stored=this.record(c.id)
        if(stored.entityId&&person.id&&stored.entityId!==person.id)
          throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','Este telefone pertence a outra pessoa. Adicione essa pessoa separadamente.')
      }
      const knownOwners=new Set(own.flatMap(c=>{
        const normalized=this.cadastralPhone(c.text)
        const stored=c.id?this.record(c.id):normalized?this.phoneMatches(normalized)[0]:null
        return stored?.entityId?[stored.entityId]:[]
      }))
      if(knownOwners.size>1||person.id&&knownOwners.size&&!knownOwners.has(person.id))
        throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','Os telefones deste bloco pertencem a pessoas diferentes.')
      let selected=person
      if(!selected.id&&knownOwners.size===1){
        const owner=this.record([...knownOwners][0]!)
        selected={id:owner.id,text:owner.text,participantKey:key}
      }
      if(!selected.id&&!selected.text.trim()&&own.some(c=>!c.id&&!!this.cadastralPhone(c.text))){
        const owner=contactOwnerColumn(this.db)==='owner_entity_id'?this.saveRecord({kind:'entity',text:''}):this.provisionalChannelOwner('')
        selected={id:owner.id,text:owner.text,participantKey:key}
      }
      // Preserve unnumbered observed Contacts, incomplete text and draft keys.
      // Resolve each group separately; the legacy resolver can only see this owner.
      const resolved=this.resolveLegacyContactReferences({person:[selected],contact:own,vehicle:[],payer:[]})
      const owner=this.materializeNamedPerson(resolved.person[0]??selected,previous)
      if(person.replaceEntity){
        const old=previous?.person.find(p=>(p.participantKey??(p.id?'entity:'+p.id:''))===key)
        if(!old?.id||!owner.id||owner.id===old.id||previous?.person.some(p=>p.id===owner.id))
          throw new ServiceError(409,'SAME_ENTITY','Selecione uma entidade diferente, ainda não vinculada à ficha.')
      }
      const already=owner.id?people.find(p=>p.id===owner.id):undefined
      const effectiveKey=already?.participantKey??key
      if(!already)people.push({...owner,participantKey:key,...(person.makePrincipalEntity?{makePrincipalEntity:true as const}:{})})
      for(const c of resolved.contact){
        const stored=c.id?this.record(c.id):null
        if(stored?.entityId&&owner.id!==stored.entityId)
          throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','Contato fora da pessoa selecionada.')
        const identity=c.id?'id:'+c.id:this.cadastralPhone(c.text)?'phone:'+this.cadastralPhone(c.text):null
        if(identity&&used.has(identity))continue
        if(identity)used.add(identity)
        phones.push({...c,participantKey:effectiveKey,...(stored?.entityId?{entityId:stored.entityId}:{})})
      }
    }
    for(const c of refs.contact)if(!c.participantKey){
      // Old ambiguous rows may survive an unrelated edit, but new orphan
      // numbers may not be introduced by the grouped form.
      if(!previous?.contact.some(p=>p.id===c.id&&p.text===c.text&&!p.participantKey))
        throw new ServiceError(409,'CONTACT_OWNER_REQUIRED','Informe o telefone dentro da pessoa correspondente.')
      phones.push(c)
    }else if(!keys.has(c.participantKey))invalid()
    return {...refs,person:people,contact:phones}
  }

  private resolveLegacyContactReferences(refs:CustomerReferences,previous?:CustomerReferences) {
    if(!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_contact_phone_unique'").get())return refs
    const person=[...refs.person]
    let ownerIds=[...new Set(person.flatMap(ref=>ref.id?[ref.id]:[]))]
    const selectExistingOwner=(entityId:string)=>{
      if(ownerIds.some(id=>id!==entityId)||ownerIds.length>1||!ownerIds.length&&person.length>1)
        throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','O número pertence a outro titular. Revise os responsáveis desta ficha.')
      if(!ownerIds.length){
        const owner=this.record(entityId)
        if(person.length)person[0]={id:owner.id,text:owner.text}
        else person.push({id:owner.id,text:owner.text})
        ownerIds=[owner.id]
      }
    }
    const contact=refs.contact.map((ref,index)=>{
      if(ref.id){
        const selected=this.record(ref.id)
        if(selected.kind!=='contact')throw new ServiceError(400,'INVALID_REFERENCE','A referência deve ser um telefone cadastrado.')
        // Explicitly selected third-party numbers may coexist with a different
        // responsible person (e.g. someone calling on the owner's behalf).
        // Auto-select an owner only when the person is still free text.
        if(selected.entityId&&!ownerIds.length&&person.length<=1)selectExistingOwner(selected.entityId)
        return ref
      }
      const phone=this.cadastralPhone(ref.text)
      if(!phone)return ref
      // Existing unresolved legacy text may survive unrelated edits.
      if(previous?.contact[index]?.id===null&&previous.contact[index]?.text===ref.text)return ref
      const matches=this.phoneMatches(phone),existing=matches[0]
      if(existing)assertRegistryActive(this.db,existing.id)
      if(matches.length>1||ownerIds.length>1)
        throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','Este número possui mais de uma referência ou titular. Revise o cadastro.')
      // A unique canonical phone is sufficient to reuse its known person and
      // contact. Free-text names do not create a second owner for the same number.
      if(existing?.entityId)selectExistingOwner(existing.entityId)
      let ownerId=ownerIds[0]
      if(!ownerId){
        if(person.length!==1||!person[0]!.text&&contactOwnerColumn(this.db)!=='owner_entity_id')
          throw new ServiceError(409,'CONTACT_OWNER_REQUIRED','Informe ou selecione o titular deste número, ou deixe o telefone em branco.')
        const owner=this.saveRecord({kind:'entity',text:person[0]!.text})
        ownerId=owner.id
        ownerIds=[ownerId]
        person[0]={id:owner.id,text:owner.text}
      }
      const saved=existing?.entityId?existing:this.saveRecord({kind:'contact',text:existing?.text??ref.text,entityId:ownerId,revision:existing?.revision},existing?.id)
      return {id:saved.id,text:saved.text,...(ref.email!==undefined?{email:ref.email}:{})}
    })
    return {...refs,person,contact}
  }

  private materializeNamedPerson(person:CustomerReference,previous?:CustomerReferences) {
    if(person.id||!person.text.trim()||!hasPrincipalEntity(this.db)||
      previous?.person.some(p=>!p.id&&p.text===person.text&&(!p.participantKey||p.participantKey===person.participantKey)))return person
    const entity=this.saveRecord({kind:'entity',text:person.text})
    return {...person,id:entity.id}
  }

  writeReference(at:string,kind:ReferenceKind,position:number,recordId:string|null,data:string) {
    if(recordId)assertRegistryActive(this.db,recordId)
    // Protect every typed reference, including direct internal contact and vehicle writes.
    assertNoArchivedEntityReference(this.db,at)
    if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_reference_links'").get()){
      if(kind==='contact'&&this.storesKnownPhones()&&JSON.parse(data).text?.trim()
        && (!recordId||!this.db.prepare('SELECT 1 FROM contacts WHERE id=?').get(recordId)))
        throw new ServiceError(409,'CONTACT_OWNER_REQUIRED','Vincule um Contato cadastrado antes de salvar o telefone.')
      this.db.prepare(`WITH input(id,kind) AS (VALUES(?,?)),
        typed AS (
          SELECT id,kind,
            (SELECT id FROM entity_registry e WHERE e.id=input.id AND kind IN ('person','payer')) AS entity_id,
            (SELECT id FROM contacts c WHERE c.id=input.id AND input.kind='contact') AS contact_id,
            (SELECT id FROM vehicles v WHERE v.id=input.id AND input.kind='vehicle') AS vehicle_id FROM input
        )
        INSERT INTO atendimento_reference_links(atendimento_id,kind,position,entity_id,contact_id,vehicle_id,unresolved_id,data)
        SELECT ?,kind,?,entity_id,contact_id,vehicle_id,
          CASE WHEN coalesce(entity_id,contact_id,vehicle_id) IS NULL THEN id END,
          CASE WHEN kind='contact' AND EXISTS(SELECT 1 FROM schema_migrations WHERE version=49)
            THEN json_remove(payload,'$.text','$.id') ELSE payload END
        FROM typed CROSS JOIN (SELECT ? AS payload) WHERE true
        ON CONFLICT(atendimento_id,kind,position) DO UPDATE SET entity_id=excluded.entity_id,
          contact_id=excluded.contact_id,vehicle_id=excluded.vehicle_id,unresolved_id=excluded.unresolved_id,data=excluded.data`)
        .run(recordId,kind,at,position,data)
      return
    }
    this.db.prepare(`INSERT INTO atendimento_references VALUES(?,?,?,?,?)
      ON CONFLICT(atendimento_id,kind,position) DO UPDATE SET record_id=excluded.record_id,data=excluded.data`)
      .run(at,kind,position,recordId,data)
  }

  saveReferences(at:string,refs:CustomerReferences,previous=this.references(at,false).contact) {
    assertNoArchivedEntityReference(this.db,at)
    const principalEntity=hasPrincipalEntity(this.db)?capturePrincipalChoices(this.db,at):undefined
    const primaryEnabled=!principalEntity&&supportsPrimaryContact(this.db)
    const primary=primaryEnabled?this.db.prepare('SELECT primary_contact_id FROM atendimentos WHERE id=?').get(at)?.primary_contact_id as string|null:null
    this.invalidateContactContexts(at,previous,refs.contact)
    const table=this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_reference_links'").get()
      ?'atendimento_reference_links':'atendimento_references'
    this.db.prepare(`DELETE FROM ${table} WHERE atendimento_id=?`).run(at)
    for(const kind of kinds)refs[kind].forEach((r,i)=>{
      const prior=kind==='contact'?previous.find(item=>r.id?item.id===r.id:!item.id&&item.text===r.text&&item.participantKey===r.participantKey):undefined
      if(kind==='contact'&&r.id&&!prior&&this.contactOwnershipEnded(r.id))
        throw new ServiceError(409,'CONTACT_ARCHIVED','Escolha um Contato ativo para um novo vínculo.')
      const data={...(r.email===undefined&&prior?.email?{...r,email:prior.email}:r)}
      delete data.replaceVehicle;delete data.replaceEntity
      delete data.makePrimary;delete data.primaryContact;delete data.primaryEligible
      delete data.makePrincipalEntity;delete data.principalEntity
      // With a linked Contact the owner and closed period come from its record.
      if(kind==='contact'&&r.id){delete data.entityId;delete data.ownershipEndedAt}
      this.writeReference(at,kind,i,r.id,JSON.stringify(data))
      // Selecting a known channel Contact is explicit; a textual phone match never reaches here.
      const cid=kind==='contact'&&r.id?this.record(r.id).conversationId:null
      if(cid&&!this.contactOwnershipEnded(r.id!)&&!this.hasConversationReference(cid,at)&&!this.wasConversationRevoked(cid,at)){
        this.resolveChannelContact(cid,r.id!)
        // A Contact can be verified before any commercial V20 conversation row
        // exists. Materialize the exact provider handle before linking history.
        this.db.prepare(`INSERT OR IGNORE INTO v20_conversations(id,instance,remote_jid,created_at)
          SELECT id,instance,remote_jid,? FROM chat_provider_conversations WHERE id=?`)
          .run(new Date().toISOString(),cid)
        this.db.prepare('INSERT INTO v20_associations(id,conversation_id,atendimento_id,linked_at,linked_by,link_reason) VALUES(?,?,?,?,?,?)').run(randomUUID(),cid,at,new Date().toISOString(),'operator','explicit_contact_reference')
        this.db.prepare('UPDATE v20_conversations SET revision=revision+1 WHERE id=?').run(cid)
      }
    })
    if(principalEntity)updatePrincipalChoices(this.db,at,refs.person.find(r=>r.makePrincipalEntity)?.id??undefined,
      refs.contact.find(r=>r.makePrimary)?.id??undefined,principalEntity)
    else if(primaryEnabled)finishPrimaryContactRewrite(this.db,at,primary,refs.contact.find(r=>r.makePrimary)?.id??undefined)
    this.updateSearch(at)
  }
  private hasConversationReference(conversationId:string,at:string) {
    const identities=new ConversationIdentities(this.db)
    const jid=identities.providerJid(conversationId),members=jid?identities.identityJids(jid):null
    if(!members)return !!this.db.prepare('SELECT 1 FROM v20_associations WHERE conversation_id=? AND atendimento_id=? AND unlinked_at IS NULL').get(conversationId,at)
    return !!this.db.prepare(`SELECT 1 FROM v20_associations a JOIN v20_conversations c ON c.id=a.conversation_id
      WHERE a.atendimento_id=? AND a.unlinked_at IS NULL AND c.instance='funix_comercial'
      AND c.remote_jid IN (${members.map(()=>'?').join(',')}) LIMIT 1`).get(at,...members)
  }

  /** Automatic contact selection never resurrects a deliberately revoked chat link.
   * Re-association after revocation goes through the explicit, auditable Chat action.
   */
  private wasConversationRevoked(conversationId:string,at:string) {
    const identities=new ConversationIdentities(this.db)
    const jid=identities.providerJid(conversationId),members=jid?identities.identityJids(jid):null
    if(!members)return !!this.db.prepare('SELECT 1 FROM v20_associations WHERE conversation_id=? AND atendimento_id=? AND unlinked_at IS NOT NULL').get(conversationId,at)
    return !!this.db.prepare(`SELECT 1 FROM v20_associations a JOIN v20_conversations c ON c.id=a.conversation_id
      WHERE a.atendimento_id=? AND a.unlinked_at IS NOT NULL AND c.instance='funix_comercial'
        AND c.remote_jid IN (${members.map(()=>'?').join(',')}) LIMIT 1`).get(at,...members)
  }

  references(at:string,projectPrimary=true):CustomerReferences {
    const row=this.db.prepare('SELECT * FROM atendimentos WHERE id=?').get(at)!
    const refs:CustomerReferences={person:[{id:null,text:String(row.name)}],contact:[{id:null,text:String(row.phone??'')}],vehicle:[{id:null,text:String(row.vehicle),plate:String(row.plate),fabricationYear:row.fabrication_year as string|null,modelYear:row.model_year as string|null}],payer:[]}
    const hasTypedTargets=!!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_catalog_targets'").get()
    const hasCanonicalLinks=!!this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_reference_links'").get()
    const stored=hasCanonicalLinks
      ?this.db.prepare(`SELECT kind,data,coalesce(entity_id,contact_id,vehicle_id) AS record_id
        FROM atendimento_reference_links WHERE atendimento_id=? ORDER BY position`).all(at)
      :hasTypedTargets
      ?this.db.prepare(`SELECT r.kind,r.data,coalesce(t.entity_id,t.contact_id,t.vehicle_id) AS record_id
        FROM atendimento_references r LEFT JOIN atendimento_catalog_targets t USING(atendimento_id,kind,position)
        WHERE r.atendimento_id=? ORDER BY r.position`).all(at)
      :contactCatalog(this.db)==='contacts'
        ?this.db.prepare(`SELECT kind,data,coalesce(entity_id,contact_id,vehicle_id) AS record_id
          FROM atendimento_catalog_references WHERE atendimento_id=? ORDER BY position`).all(at)
        :this.db.prepare('SELECT kind,data,record_id FROM atendimento_references WHERE atendimento_id=? ORDER BY position').all(at)
    for(const kind of kinds){const rows=stored.filter(r=>r.kind===kind);if(rows.length)refs[kind]=rows.map(r=>{const data=JSON.parse(String(r.data));if(!r.record_id)return kind==='contact'?{id:null,text:'',...data}:data;const found=this.record(String(r.record_id));return {id:found.id,text:found.text,...(data.participantKey?{participantKey:data.participantKey}:{}),...(kind==='payer'&&data.payerType?{payerType:data.payerType}:{}),...(kind==='contact'&&found.entityId?{entityId:found.entityId}:{}),...(kind==='contact'&&data.email?{email:data.email}:{}),...(kind==='contact'&&data.commercialRecipient===true?{commercialRecipient:true as const}:{}),...(kind==='contact'&&found.ownershipEndedAt?{ownershipEndedAt:found.ownershipEndedAt}:{}),...(kind==='vehicle'?{brand:found.brand,model:found.model,plate:found.plate,fabricationYear:found.fabricationYear,modelYear:found.modelYear,vehicleRevision:found.revision}:{})}})}
    if(projectPrimary&&Object.hasOwn(row,'primary_entity_id')){
      for(const person of refs.person)if(person.id&&person.id===row.primary_entity_id)person.principalEntity=true
      if(r2Ready(this.db)){
        // Current cadastral contacts are a projection of entity ownership. Stored
        // links remain available to historical/channel reconciliation callers.
        for(const person of refs.person)if(person.id){
          for(const contact of this.contacts(person.id))if(!refs.contact.some(c=>c.id===contact.id))
            refs.contact.push({id:contact.id,text:contact.text,entityId:person.id,...(person.participantKey?{participantKey:person.participantKey}:{})})
        }
      }
      const eligible=new Set(r2Ready(this.db)
        ?refs.contact.filter(c=>c.id&&c.entityId===row.primary_entity_id&&!c.ownershipEndedAt).map(c=>c.id)
        :this.db.prepare('SELECT contact_id FROM eligible_atendimento_contacts WHERE atendimento_id=? AND owner_entity_id=?').all(at,row.primary_entity_id!).map(c=>c.contact_id))
      for(const contact of refs.contact)if(eligible.has(contact.id))contact.primaryEligible=true
      const identity=this.db.prepare(`SELECT * FROM ${identityView(this.db)} WHERE id=?`).get(at)
      const primary=refs.contact.find(c=>c.primaryEligible&&c.id===identity?.contact_id)
      if(primary)primary.primaryContact=true
      if(primary&&identity?.legacy_primary)primary.legacyPrimary=true
    } else if (projectPrimary&&Object.hasOwn(row,'primary_contact_id')) {
      const eligible=new Set(this.db.prepare('SELECT contact_id FROM eligible_atendimento_contacts WHERE atendimento_id=?').all(at).map(r=>r.contact_id))
      for (const contact of refs.contact) if (eligible.has(contact.id)) {
        contact.primaryEligible=true
      }
      const primary=refs.contact.find(c=>c.primaryEligible&&c.id===row.primary_contact_id)
      if(primary)primary.primaryContact=true
    }
    return refs
  }
  present(items:Atendimento[]):Atendimento[] {
    if(!items.length)return items
    const rows=this.db.prepare(`SELECT DISTINCT atendimento_id FROM atendimento_references
      WHERE atendimento_id IN (${items.map(()=>'?').join(',')})`).all(...items.map(i=>i.id))
    const withReferences=new Set(rows.map(row=>row.atendimento_id))
    return items.map(item=>{
      const fields=withReferences.has(item.id)?this.primaryFields(item.references??this.references(item.id,false),item):null
      return {...item,...fields,phoneNormalized:this.normalizeContactPhone(fields?.phone??item.phone)}
    })
  }

  applyLegacyFields(at:string,fields:Record<string,string|boolean|number|null>,manual=false) {
    for(const [kind,key]of [['person','name'],['contact','phone'],['vehicle','vehicle']]as const){
      if(kind==='contact'&&this.storesKnownPhones())continue
      if(fields[key]===undefined&&!(kind==='vehicle'&&['plate','fabricationYear','modelYear'].some(k=>fields[k]!==undefined)))continue
      const row=this.db.prepare('SELECT data,record_id FROM atendimento_references WHERE atendimento_id=? AND kind=? AND position=0').get(at,kind)
      if(!row)continue
      const r=row.record_id?this.record(String(row.record_id)):JSON.parse(String(row.data))
      if(kind!=='vehicle'&&fields[key]===r.text)continue
      if(row.record_id&&(
        manual&&kind!=='vehicle'||
        kind==='person'&&!this.channelOwnerIsProvisional(String(row.record_id))||
        kind==='contact'&&r.entityId&&!this.channelOwnerIsProvisional(r.entityId)
      ))throw new ServiceError(409,'SHARED_CUSTOMER_REFERENCE','Edite o cadastro compartilhado ou selecione outra referência neste Atendimento.')
      // Explicit textual correction detaches this ficha reference, never moves messages or edits a shared record.
      const data={id:null,text:fields[key]??r.text,...(kind==='vehicle'?{plate:fields.plate??r.plate??'',fabricationYear:fields.fabricationYear??r.fabricationYear??null,modelYear:fields.modelYear??r.modelYear??null}:{})}
      assertNoArchivedEntityReference(this.db,at)
      this.db.prepare('UPDATE atendimento_references SET record_id=NULL,data=? WHERE atendimento_id=? AND kind=? AND position=0').run(JSON.stringify(data),at,kind)
    }
  }
  contacts(entityId:string) {
    if(this.record(entityId).kind!=='entity')invalid()
    return this.db.prepare(`SELECT id FROM ${contactCatalog(this.db)} WHERE kind='contact' AND ${contactOwnerColumn(this.db)}=? AND json_extract(data,'$.canonicalContactId') IS NULL AND json_extract(data,'$.retiredContact') IS NULL AND json_extract(data,'$.ownershipEndedAt') IS NULL AND ${inactiveRegistrySql} ORDER BY rowid`).all(entityId).map(r=>this.record(String(r.id)))
  }
  /** Prevent a new manual registration from duplicating a historical, unindexed
   * dialing-prefix contact. Keep those cases in the offline reconciliation queue. */
  hasUnindexedDialingContact(phone:string,exceptId?:string) {
    registerCustomerInputPhoneFunction(this.db)
    // Transitional guard: keep incomplete/legacy contacts from duplicating a civil number.
    // Evaluate in SQLite and stop at the first match; never materialize every legacy row in JS.
    return !!this.db.prepare(`SELECT 1 FROM ${contactCatalog(this.db)} WHERE kind='contact'
      AND phone_normalized IS NULL AND json_extract(data,'$.canonicalContactId') IS NULL
      AND json_extract(data,'$.retiredContact') IS NULL AND json_extract(data,'$.ownershipEndedAt') IS NULL
      AND id IS NOT ? AND ${this.storesKnownPhones()?'funix_known_contact_phone':'funix_customer_input_phone'}(json_extract(data,'$.text'))=? LIMIT 1`).get(exceptId??null,phone)
  }
  private assertNoUnindexedDialingContact(phone:string,exceptId?:string) {
    if(this.hasUnindexedDialingContact(phone,exceptId))
      throw new ServiceError(409,'CONTACT_PHONE_RECONCILIATION_REQUIRED','Este número coincide com um telefone antigo ainda não normalizado. Revise o cadastro existente antes de criar outro.')
  }
  /** Exact full international number only. Existing duplicates remain reviewable, never merged. */
  phoneMatches(phone:string) {
    if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='index' AND name='customer_contact_phone_unique'").get())
      return this.db.prepare(`SELECT id FROM ${contactCatalog(this.db)} WHERE kind='contact' AND json_extract(data,'$.ownershipEndedAt') IS NULL AND ${cadastralContactPhoneSql(this.db)}=?`).all(phone)
        .map(row=>this.record(String(row.id)))
    return this.db.prepare(`SELECT id,data FROM ${contactCatalog(this.db)} WHERE kind='contact' AND json_extract(data,'$.retiredContact') IS NULL AND json_extract(data,'$.ownershipEndedAt') IS NULL`).all()
      .filter(r=>this.normalizeContactPhone(String(JSON.parse(String(r.data)).text??''))===phone).map(r=>this.record(String(r.id)))
  }
  /** Narrow MCP edit: preserve every identity/channel attribute instead of
   * rebuilding the contact payload through the generic save path. */
  editCadastralLabel(id:string,revision:unknown,raw:unknown,participate=false) {
    return transaction(this.db,()=>{
      assertRegistryActive(this.db,id)
      const old=this.readRecord(id)
      if(old.canonicalContactId||old.retiredContact||old.ownershipEndedAt||old.channelProvisional===1)
        throw new ServiceError(409,'AI_CADASTRO_PROTECTED','Cadastro histórico ou provisório exige revisão humana.')
      if(!Number.isSafeInteger(revision)||revision!==old.revision)
        throw new ServiceError(409,'VERSION_CONFLICT','Cadastro alterado em outra edição.')
      if(old.kind!=='entity'&&old.kind!=='contact')return invalid()
      const field=old.kind==='entity'?'text':'nickname'
      const patch=inputObject(raw,[field])
      const value=patch[field]
      if(typeof value!=='string'||value.length>250||old.kind==='entity'&&!value.trim())return invalid()
      const next=value.trim()
      if(old.kind==='entity'){
        // Compare the complete entity catalog, not the capped operational search.
        const candidates=this.db.prepare(`SELECT id,json_extract(data,'$.text') AS name FROM ${this.entityWriteTable()} WHERE id<>?`).all(id)
        if(comparable(next)===comparable('Sem nome')||candidates.some(item=>typeof item.name==='string'&&comparable(item.name)===comparable(next)))
          throw new ServiceError(409,'AI_CADASTRO_PROTECTED','Nome provisório ou possível duplicidade exige revisão humana.')
      }
      const before=field==='text'?old.text:old.nickname??''
      if(before===next)return {record:old,field,before,after:next}
      const table=old.kind==='entity'?this.entityWriteTable():contactCatalog(this.db)
      const changed=this.db.prepare(`UPDATE ${table} SET data=json_set(data,?,?),revision=revision+1 WHERE id=? AND revision=?`)
        .run('$.'+field,next,id,old.revision)
      if(changed.changes!==1)throw new ServiceError(409,'VERSION_CONFLICT','Cadastro alterado em outra edição.')
      for(const affected of this.db.prepare('SELECT DISTINCT atendimento_id FROM atendimento_references WHERE record_id=?').all(id))
        this.updateSearch(String(affected.atendimento_id))
      return {record:this.record(id),field,before,after:next}
    },participate)
  }

  /** An unattached contact may be assigned without changing its identity.
   * Existing owners or any channel/commercial history require a different flow. */
  attachUnownedContact(contactId:string,contactRevision:unknown,entityId:string,entityRevision:unknown,participate=false) {
    return transaction(this.db,()=>{
      assertRegistryActive(this.db,contactId);assertRegistryActive(this.db,entityId)
      const contact=this.readRecord(contactId),entity=this.readRecord(entityId)
      const conflict=()=>{throw new ServiceError(409,'AI_CADASTRO_PROTECTED','Contato ou Entidade exige revisão de titularidade e histórico.')}
      if(contact.kind!=='contact'||entity.kind!=='entity'||entity.channelProvisional===1||
        contact.canonicalContactId||contact.retiredContact||contact.ownershipEndedAt||
        contact.ownershipStartedAt||contact.transferChannelReview||contact.civilPhone||contact.entityId||
        contact.conversationId||contact.channelState!=='informed'||this.contactRequiresChannelVerification(contactId)||this.hasContactReferences(contactId))return conflict()
      if(contactRevision!==contact.revision||entityRevision!==entity.revision)
        throw new ServiceError(409,'VERSION_CONFLICT','Consulte a revisão atual do Contato e da Entidade.')
      for(const table of ['contact_conversations','contact_channel_checks','chat_confirmed_short_numbers']){
        if(this.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)&&
          this.db.prepare(`SELECT 1 FROM ${table} WHERE contact_id=? LIMIT 1`).get(contactId))return conflict()
      }
      const phone=this.cadastralPhone(contact.text)
      if(!phone||this.phoneMatches(phone).some(item=>item.id!==contactId)||this.hasUnindexedDialingContact(phone,contactId))return conflict()
      if(this.contacts(entityId).length>=50)throw new ServiceError(400,'CONTACT_LIMIT','Limite de 50 números por cadastro.')
      const linked=this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET ${contactOwnerColumn(this.db)}=?,revision=revision+1
        WHERE id=? AND revision=? AND ${contactOwnerColumn(this.db)} IS NULL`).run(entityId,contactId,contact.revision)
      const owner=this.db.prepare(`UPDATE ${this.entityWriteTable()} SET revision=revision+1 WHERE id=? AND revision=?`)
        .run(entityId,entity.revision)
      if(linked.changes!==1||owner.changes!==1)throw new ServiceError(409,'VERSION_CONFLICT','Cadastro alterado em outra edição.')
      return {contact:this.record(contactId),entity:this.record(entityId)}
    },participate)
  }

  save(raw:unknown,id?:string,participate=false) {
    const input=inputObject(raw,['kind','text','brand','model','plate','fabricationYear','modelYear','revision','nickname','entityId','contacts','retireContacts','registration','preferredContactId','preferredPhone','confirmedPhones'])
    const {contacts,retireContacts,registration,preferredContactId,preferredPhone,confirmedPhones:confirmation,...record}=input
    const confirmed=confirmedPhones(confirmation)
    const v51=hasPrincipalEntity(this.db)
    if(registration!==undefined&&(id?this.record(id).kind:record.kind)!=='entity')invalid()
    const enrollment=registration===undefined?undefined:validateEntityRegistration(this.db,registration)
    if(contacts!==undefined&&(!Array.isArray(contacts)||contacts.length>50||(id?this.record(id).kind:input.kind)!=='entity'))invalid()
    if(retireContacts!==undefined&&(!id||!Array.isArray(retireContacts)||retireContacts.length>50||this.record(id).kind!=='entity'))invalid()
    return transaction(this.db,()=>{
      if((id?this.record(id).kind:record.kind)==='contact'&&typeof record.text==='string'&&(!id||this.record(id).text!==record.text)){
        if(v51)checkNewPhone(record.text,confirmed,id?this.record(id).text:undefined)
        const phone=this.cadastralPhone(record.text)
        if(phone)this.assertNoUnindexedDialingContact(phone,id)
      }
      if(record.text===undefined&&(id?this.record(id).kind:record.kind)==='entity')record.text=id?this.record(id).text:''
      const saved=this.saveRecord(record,id,enrollment?.segment?canonicalSegment(this.db,enrollment.segment,listEntitySegments(this.db)):enrollment?.segment)
      if(enrollment)saveEntityRegistration(this.db,saved.id,enrollment)
      for(const entry of (retireContacts??[]) as unknown[]){
        const retired=inputObject(entry,['id','revision'])
        if(typeof retired.id!=='string')return invalid()
        this.retireContact(saved.id,retired.id,retired.revision)
      }
      if(contacts!==undefined) {
        const seen=new Set<string>()
        for(const rawContact of contacts as unknown[]) {
          const c=inputObject(rawContact,['id','text','revision','transferFrom']) as EntityContactInput
          if(c.id!==undefined&&(typeof c.id!=='string'||!/^[a-f0-9-]{36}$/.test(c.id)||seen.has(c.id)))invalid()
          if(c.id)seen.add(c.id)
          const old=c.id?this.record(c.id):null
          if(c.transferFrom!==undefined){
            if(!old||typeof c.transferFrom!=='string'||old.entityId!==c.transferFrom||
              old.entityId===saved.id||c.text!==old.text||!this.normalizeContactPhone(old.text))return invalid()
            const startsAt=this.retireContact(c.transferFrom,old.id,c.revision)
            this.requireNameOrContact(this.record(c.transferFrom))
            const transferred=this.saveRecord({kind:'contact',text:old.text,entityId:saved.id})
            this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET data=json_set(data,'$.transferChannelReview',1,'$.ownershipStartedAt',?) WHERE id=?`)
              .run(startsAt,transferred.id)
            this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET data=json_set(data,'$.transferredToContactId',?,
              '$.transferredToEntityId',?) WHERE id=?`).run(transferred.id,saved.id,old.id)
            this.db.prepare(`UPDATE ${this.entityWriteTable()} SET revision=revision+1 WHERE id=?`).run(c.transferFrom)
            continue
          }
          if(!old&&typeof c.text==='string'){
            const normalized=this.cadastralPhone(c.text)
            // A repeated number belonging to this entity is already saved.
            if(normalized&&this.phoneMatches(normalized).some(match=>match.entityId===saved.id))continue
            // A short observed PN is not a confirmed civil phone. Equivalent
            // presentation must not manufacture a second Contact for this owner.
            const raw=c.text.replace(/[\s().-]/g,'')
            const digits=/^\d{10,11}$/.test(raw)?'55'+raw:raw.replace(/^\+/,'')
            if(/^\d{12,13}$/.test(digits)&&this.contacts(saved.id).some(match=>{
              const pending=match.conversationId?pendingShortNumber(this.db,match.conversationId):null
              return pending&&String(pending.jid)===digits+'@s.whatsapp.net'
            }))continue
          }
          if(v51&&typeof c.text==='string'&&!c.transferFrom)checkNewPhone(c.text,confirmed,old?.text)
          if(old&&(old.kind!=='contact'||old.entityId&&old.entityId!==saved.id))throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','Este número pertence a outro cadastro. Revise a associação antes de continuar.')
          if(typeof c.text==='string'&&c.text!==old?.text){
            const phone=this.cadastralPhone(c.text)
            if(phone)this.assertNoUnindexedDialingContact(phone,c.id)
          }
          if(old&&old.id===c.id&&old.text!==c.text&&(old.conversationId||this.contactNeedsTransferReview(old.id)||this.hasContactReferences(old.id))){
            const phone=typeof c.text==='string'?this.cadastralPhone(c.text):null
            if(!phone)throw new ServiceError(400,'INVALID_CONTACT_PHONE','Informe um telefone completo com DDD ou código de país.')
            if(old.revision!==c.revision)throw new ServiceError(409,'VERSION_CONFLICT','Telefone alterado em outra edição.')
            if(phone===this.cadastralPhone(old.text))continue
            if(!this.storesKnownPhones()&&old.conversationId&&(!old.text||!!this.readRecord(old.id).civilPhone||pendingShortNumber(this.db,old.conversationId)||
              this.db.prepare('SELECT 1 FROM chat_confirmed_short_numbers WHERE contact_id=?').get(old.id))){
              this.regularizeObservedContact(old,phone,c.revision)
            }else{
              this.retireContact(saved.id,old.id,c.revision)
              const replacement=this.saveRecord({kind:'contact',text:phone,entityId:saved.id})
              this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET data=json_set(data,'$.replacedByContactId',?) WHERE id=?`)
                .run(replacement.id,old.id)
            }
            continue
          }
          this.saveRecord({kind:'contact',text:c.text,revision:c.revision,entityId:saved.id},c.id)
        }
        if(this.contacts(saved.id).length>50)throw new ServiceError(400,'CONTACT_LIMIT','Limite de 50 números por cadastro.')
      }
      if(saved.kind==='entity')this.requireNameOrContact(saved)
      if(preferredPhone!==undefined){
        if(typeof preferredPhone!=='string'||preferredContactId!==undefined||saved.kind!=='entity')return invalid()
        const phone=this.cadastralPhone(preferredPhone)
        const matches=this.contacts(saved.id).filter(c=>phone?this.cadastralPhone(c.text)===phone:c.text.trim()===preferredPhone.trim())
        if(matches.length!==1)throw new ServiceError(400,'INVALID_PRIMARY_CONTACT','Selecione um contato ativo da entidade.')
        preferContact(this.db,saved.id,matches[0]!.id)
      }else if(preferredContactId!==undefined)preferContact(this.db,saved.id,preferredContactId)
      return saved
    },participate)
  }

  // Check the final set inside the transaction, including removals and transfers.
  private requireNameOrContact(owner:CustomerRecord){
    if(!owner.text&&!this.contacts(owner.id).some(contact=>this.cadastralPhone(contact.text)))
      throw new ServiceError(422,'ENTITY_IDENTITY_REQUIRED','Informe um nome ou mantenha um telefone válido na entidade.')
  }

  contactNeedsTransferReview(id:string) {
    return this.db.prepare(`SELECT json_extract(data,'$.transferChannelReview') AS pending FROM ${contactCatalog(this.db)} WHERE id=?`).get(id)?.pending===1
  }

  // Port of #450 (1ff176f7): a recovered cadastral phone is not send authorization.
  contactRequiresChannelVerification(id:string) {
    return this.db.prepare(`SELECT json_extract(data,'$.channelVerificationRequired') AS required FROM ${contactCatalog(this.db)} WHERE id=?`).get(id)?.required===1
  }

  private retireContact(entityId:string,id:string,revision:unknown) {
    const contact=this.record(id)
    if(contact.id!==id||contact.kind!=='contact'||contact.entityId!==entityId)invalid()
    if(contact.revision!==revision)throw new ServiceError(409,'VERSION_CONFLICT','Telefone alterado em outra edição.')
    if(this.contactOwnershipEnded(id))throw new ServiceError(409,'CONTACT_ARCHIVED','O período deste titular já foi encerrado.')
    const ceiling=this.messageHistoryCeiling()
    const endsAt=new Date().toISOString()
    this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET data=json_set(data,'$.ownershipEndedAt',?,'$.ownershipHistoryCeiling',?),
      revision=revision+1 WHERE id=?`).run(endsAt,ceiling,id)
    this.freezeContactChannel(contact,!this.contactHasCivilRegularization(id))
    return endsAt
  }

  private messageHistoryCeiling() {
    return this.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='chat_messages'").get()
      ?Number(this.db.prepare('SELECT coalesce(max(sequence),0) AS n FROM chat_messages').get()?.n??0):0
  }

  private hasContactReferences(id:string) {
    return !!this.db.prepare("SELECT 1 FROM atendimento_references WHERE record_id=? AND kind='contact' LIMIT 1").get(id)
  }

  contactHasCivilRegularization(id:string) {
    return !!this.readRecord(id).civilPhone
  }

  contactOwnershipEnded(id:string) {
    return !!this.db.prepare(`SELECT json_extract(data,'$.ownershipEndedAt') AS ended FROM ${contactCatalog(this.db)} WHERE id=?`).get(id)?.ended
  }

  channelHasEndedOwnership(phone:string) {
    return !!this.db.prepare(`SELECT 1 FROM ${contactChannelCatalog(this.db)} WHERE kind='contact'
      AND json_extract(data,'$.ownershipEndedAt') IS NOT NULL
      AND (phone_normalized=? OR json_extract(data,'$.civilPhone')=?) LIMIT 1`).get(phone,phone)
  }

  private freezeContactChannel(contact:CustomerRecord,firstBoundary:boolean) {
    this.db.prepare('DELETE FROM contact_channel_checks WHERE contact_id=?').run(contact.id)
    if(!contact.conversationId)return
    const identities=new ConversationIdentities(this.db)
    const jid=identities.providerJid(contact.conversationId)
    const members=jid?identities.identityJids(jid):null
    if(firstBoundary)this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET data=json_insert(data,'$.commercialHistoryBoundary',json(?))
      WHERE id=?`).run(JSON.stringify(captureHistoryBoundary(this.db,members)),contact.id)
    const handles=members?this.db.prepare(`SELECT id FROM chat_provider_conversations
      WHERE instance='funix_comercial' AND remote_jid IN (${members.map(()=>'?').join(',')})`).all(...members):[]
    const ids=new Set([contact.conversationId,...handles.map(row=>String(row.id))])
    for(const id of ids){
      this.db.prepare('INSERT OR IGNORE INTO chat_local_context_holds VALUES(?,?)').run(id,'contact_ownership_ended')
      this.db.prepare('DELETE FROM v20_active_context WHERE conversation_id=?').run(id)
      this.db.prepare('UPDATE v20_conversations SET context_revision=context_revision+1 WHERE id=?').run(id)
    }
  }

  private regularizeObservedContact(contact:CustomerRecord,phone:string,revision:unknown) {
    if(contact.revision!==revision)throw new ServiceError(409,'VERSION_CONFLICT','Telefone alterado em outra edição.')
    if(this.contactOwnershipEnded(contact.id))throw new ServiceError(409,'CONTACT_ARCHIVED','O período deste titular já foi encerrado.')
    if(this.phoneMatches(phone).some(c=>c.id!==contact.id))
      throw new ServiceError(409,'CONTACT_PHONE_CONFLICT','Este telefone já pertence a outro Contato ativo.')
    this.assertNoUnindexedDialingContact(phone,contact.id)
    const firstBoundary=!this.contactHasCivilRegularization(contact.id)
    if(separatedContactPhones(this.db)){
      // Freeze the original technical identity exactly once; a later civil
      // correction changes only the cadastral key and confirmation metadata.
      this.db.prepare(`UPDATE contacts SET
        historical_phone_normalized=CASE WHEN json_extract(data,'$.civilRegularized')=1 THEN historical_phone_normalized ELSE phone_normalized END,
        phone_normalized=?,
        data=json_insert(json_set(json_remove(data,'$.text'),'$.civilRegularized',1,
          '$.historicalText',CASE WHEN json_extract(data,'$.civilRegularized')=1 THEN json_extract(data,'$.historicalText') ELSE coalesce(json_extract(data,'$.text'),phone_normalized,'') END,
          '$.civilPhoneConfirmedAt',?), '$.civilHistoryCeiling',?),revision=revision+1 WHERE id=?`)
        .run(phone,new Date().toISOString(),this.messageHistoryCeiling(),contact.id)
    }else this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET data=json_insert(json_set(data,'$.civilPhone',?,'$.civilPhoneConfirmedAt',?),
      '$.civilHistoryCeiling',?),revision=revision+1 WHERE id=?`)
      .run(phone,new Date().toISOString(),this.messageHistoryCeiling(),contact.id)
    this.freezeContactChannel(contact,firstBoundary)
    for(const row of this.db.prepare('SELECT DISTINCT atendimento_id FROM atendimento_references WHERE record_id=?').all(contact.id)){
      this.updateSearch(String(row.atendimento_id))
      this.db.prepare('UPDATE atendimentos SET revision=revision+1 WHERE id=?').run(row.atendimento_id!)
    }
  }

  private provisionalChannelOwner(name:string) {
    const owner=this.saveRecord({kind:'entity',text:name.trim()||'Sem nome'})
    this.db.prepare(`UPDATE ${this.entityWriteTable()} SET data=json_set(data,'$.channelProvisional',1) WHERE id=?`).run(owner.id)
    return this.record(owner.id)
  }

  channelOwnerIsProvisional(id:string) {
    return this.db.prepare(`SELECT json_extract(data,'$.channelProvisional') AS pending FROM ${this.entityWriteTable()} WHERE id=?`).get(id)?.pending===1
  }

  confirmChannelOwnerLabel(id:string) {
    this.db.prepare(`UPDATE ${this.entityWriteTable()} SET data=json_remove(data,'$.channelProvisional'),revision=revision+1
      WHERE id=? AND json_extract(data,'$.channelProvisional')=1`).run(id)
  }

  canReplaceProvisionalOwner(id:string) {
    return this.channelOwnerIsProvisional(id)&&!this.db.prepare('SELECT 1 FROM atendimento_references WHERE record_id=? LIMIT 1').get(id)
  }

  /** Caller holds the identity confirmation transaction and has checked aliases and ownership. */
  confirmChannelContact(person:CustomerRecord|null,name:string,existing:CustomerRecord|null,phone:string,conversationId:string|null,confirmation?:{conversationId:string;requestId:string;digest:string;atendimentoId:string|null}) {
    const entity=person??this.saveRecord({kind:'entity',text:name})
    assertRegistryActive(this.db,entity.id)
    if(existing)assertRegistryActive(this.db,existing.id)
    const previousOwnerId=existing?.entityId
    if(previousOwnerId&&previousOwnerId!==entity.id){
      if(!confirmation||!this.canReplaceProvisionalOwner(previousOwnerId))
        throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','Transferência de titularidade exige confirmação explícita.')
      const audit={entityId:entity.id,contactId:existing.id,atendimentoId:confirmation.atendimentoId,previousEntityId:previousOwnerId}
      this.db.prepare('INSERT INTO v20_association_receipts VALUES(?,?,?,?)')
        .run(confirmation.conversationId,confirmation.requestId,confirmation.digest,JSON.stringify(audit))
      const contact=withConfirmedOwnerChange(this.db,{contactId:existing.id,previousOwnerId,ownerId:entity.id},
        ()=>this.bindConfirmedPhone(existing,phone,entity.id,conversationId))
      return {person:entity,contact,receipted:true}
    }
    return {person:entity,contact:this.bindConfirmedPhone(existing,phone,entity.id,conversationId),receipted:false}
  }

  /** Register an authenticated channel with its own provisional owner and no invented phone.
   * Caller owns the transaction and checked uniqueness.
   */
  createUnnumberedChannelContact(name:string,conversationId:string,shortNumberReviewPending=false) {
    const entity=this.provisionalChannelOwner(name)
    const id=randomUUID()
    this.db.prepare(`INSERT INTO ${contactCatalog(this.db)}(id,kind,data,conversation_id,${contactOwnerColumn(this.db)}) VALUES(?,'contact',?,?,?)`)
      .run(id,JSON.stringify({...(this.storesKnownPhones()?{}:{text:''}),channelState:'response_received',...(shortNumberReviewPending?{shortNumberReviewPending:true}:{})}),conversationId,entity.id)
    return {person:entity,contact:this.record(id)}
  }

  /** Resolve the existing handle in the caller's transaction. A technical handle
   * alone supplies no civil identity. New owners created here are provisional.
   */
  resolveChannelContact(conversationId:string,preferredId?:string,name='') {
    const identities=new ConversationIdentities(this.db)
    const jid=identities.providerJid(conversationId)
    const members=jid?identities.identityJids(jid):null
    if(!members)throw new ServiceError(409,'CHAT_IDENTITY_CONFLICT','Identidade do canal precisa de revisão.')
    const candidate=members.find(member=>member.endsWith('@s.whatsapp.net'))?.split('@')[0]
    const phone=candidate?this.normalizeContactPhone('+'+candidate):null
    const registered=this.db.prepare(`SELECT c.id FROM ${contactCatalog(this.db)} c JOIN chat_provider_conversations p ON p.id=c.conversation_id
      WHERE c.kind='contact' AND p.instance='funix_comercial' AND p.remote_jid IN (${members.map(()=>'?').join(',')})`).all(...members)
    const ids=new Set([...registered.map(row=>String(row.id)),...(phone?this.phoneMatches(phone).map(match=>match.id):[]),...(preferredId?[preferredId]:[])])
    if(ids.size>1)throw new ServiceError(409,'CHAT_IDENTITY_CONFLICT','Identidade do Contato precisa de revisão.')
    const id=[...ids][0]
    const contact=id?this.record(id):null
    if(contact)assertRegistryActive(this.db,contact.id)
    if(contact&&this.contactOwnershipEnded(contact.id))
      throw new ServiceError(409,'CONTACT_ARCHIVED','O período deste titular já foi encerrado.')
    const originalJid=contact?.conversationId?identities.providerJid(contact.conversationId):null
    if(contact&&(contact.kind!=='contact'||contact.conversationId&&(!originalJid||!members.includes(originalJid))||
      contact.text&&this.normalizeContactPhone(contact.text)!==phone))
      throw new ServiceError(409,'CHAT_IDENTITY_CONFLICT','Contato incompatível com o canal.')
    if(phone){
      const owner=contact?.entityId?this.record(contact.entityId):this.provisionalChannelOwner(name)
      return this.confirmChannelContact(owner,name.trim()||phone,contact,phone,conversationId).contact
    }
    if(candidate){
      const pending=contact?.conversationId===conversationId&&contact.entityId&&this.db.prepare(`SELECT 1 FROM ${contactCatalog(this.db)}
        WHERE id=? AND json_extract(data,'$.shortNumberReviewPending')=1`).get(contact.id)
      if(pending&&contact)return contact
      throw new ServiceError(409,'CHAT_IDENTITY_CONFLICT','O número informado pelo canal precisa de revisão.')
    }
    if(!contact)return this.createUnnumberedChannelContact(name,conversationId).contact
    if(!contact.entityId||!contact.conversationId){
      const owner=contact.entityId?this.record(contact.entityId):this.provisionalChannelOwner(name)
      this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET ${contactOwnerColumn(this.db)}=?,conversation_id=COALESCE(conversation_id,?),revision=revision+1 WHERE id=?`)
        .run(owner.id,conversationId,contact.id)
      return this.record(contact.id)
    }
    return contact
  }

  /** An authenticated alias may consolidate two handles for the same known
   * owner. Keep the provisional UUID and history as evidence.
   */
  reconcileChannelAlias(provisional:CustomerRecord,canonical:CustomerRecord,phone:string,handles:string[]) {
    assertRegistryActive(this.db,provisional.id);assertRegistryActive(this.db,canonical.id)
    if(!provisional.conversationId||!handles.includes(provisional.conversationId)||provisional.text||
      !provisional.entityId||provisional.entityId!==canonical.entityId||
      canonical.conversationId&&!handles.includes(canonical.conversationId)||
      this.normalizeContactPhone(canonical.text)!==phone)return null
    const refs=this.db.prepare('SELECT atendimento_id,position,data FROM atendimento_references WHERE record_id=? AND kind=?')
      .all(provisional.id,'contact')
    if(refs.some(ref=>this.db.prepare("SELECT 1 FROM atendimento_references WHERE atendimento_id=? AND kind='contact' AND record_id=?")
      .get(ref.atendimento_id!,canonical.id)))return null
    this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET conversation_id=NULL,data=json_set(data,'$.canonicalContactId',?),revision=revision+1 WHERE id=?`)
      .run(canonical.id,provisional.id)
    const saved=this.bindConfirmedPhone(canonical,phone,canonical.entityId,provisional.conversationId)
    for(const ref of refs){
      this.writeReference(String(ref.atendimento_id),'contact',Number(ref.position),saved.id,
        JSON.stringify({...JSON.parse(String(ref.data)),id:saved.id,text:saved.text}))
      this.db.prepare('UPDATE atendimentos SET revision=revision+1 WHERE id=?').run(ref.atendimento_id!)
      this.updateSearch(String(ref.atendimento_id))
    }
    return saved
  }

  private bindConfirmedPhone(existing:CustomerRecord|null,phone:string,entityId:string,conversationId:string|null) {
    assertRegistryActive(this.db,entityId)
    if(existing)assertRegistryActive(this.db,existing.id)
    this.assertNoUnindexedDialingContact(phone,existing?.id)
    if(this.channelHasEndedOwnership(phone)||existing&&(this.contactNeedsTransferReview(existing.id)||this.contactOwnershipEnded(existing.id)||this.readRecord(existing.id).civilPhone))
      throw new ServiceError(409,'CONTACT_CHANNEL_CONFLICT','A transferência exige revisão do histórico antes de vincular o WhatsApp.')
    if(this.normalizeContactPhone(phone)!==phone||existing?.entityId&&existing.entityId!==entityId&&!this.canReplaceProvisionalOwner(existing.entityId)||
      existing?.text&&this.normalizeContactPhone(existing.text)!==phone||this.phoneMatches(phone).some(match=>match.id!==existing?.id))
      throw new ServiceError(409,'CONTACT_PHONE_CONFLICT','O número e a titularidade do Contato precisam de revisão.')

    if(!existing){
      const contact=this.saveRecord({kind:'contact',text:phone,entityId})
      this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET conversation_id=? WHERE id=?`).run(conversationId,contact.id)
      return this.record(contact.id)
    }
    const key=this.db.prepare(`SELECT phone_normalized FROM ${contactCatalog(this.db)} WHERE id=?`).get(existing.id)?.phone_normalized
    if(existing.entityId!==entityId||(!existing.conversationId&&conversationId)||!existing.text||key!==phone){
      const usesColumn=this.storesKnownPhones()
      this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET ${contactOwnerColumn(this.db)}=?,conversation_id=COALESCE(conversation_id,?),
        data=${usesColumn?"json_remove(data,'$.text')":"json_set(data,'$.text',?)"},phone_normalized=?,revision=revision+1 WHERE id=?`)
        .run(entityId,conversationId,...(usesColumn?[]:[this.readRecord(existing.id,true).text||phone]),phone,existing.id)
      // A verified number can complete an already referenced provisional Contact.
      // Refresh derived search values, without modifying frozen documents or ownership.
      if(!existing.text)for(const affected of this.db.prepare('SELECT DISTINCT atendimento_id FROM atendimento_references WHERE record_id=?').all(existing.id)){
        this.updateSearch(String(affected.atendimento_id))
        this.db.prepare('UPDATE atendimentos SET revision=revision+1 WHERE id=?').run(affected.atendimento_id!)
      }
    }
    return this.record(existing.id)
  }

  /** Associate only existing references with a verified common owner. Never
   * invent a participant from the position of a legacy phone. */
  groupCanonicalParticipant(at:string,contactId:string,enableForNew=false) {
    const contact=this.record(contactId)
    if(!contact.entityId)return false
    const rows=this.db.prepare("SELECT kind,position,record_id,data FROM atendimento_references WHERE atendimento_id=? AND kind IN ('person','contact')").all(at)
    const people=rows.filter(r=>r.kind==='person'&&r.record_id===contact.entityId)
    if(people.length!==1)return false
    const grouped=rows.some(r=>!!JSON.parse(String(r.data)).participantKey)
    if(!grouped&&!enableForNew)return false
    const person=people[0]!
    const pd=JSON.parse(String(person.data))
    const key=pd.participantKey??'entity:'+contact.entityId
    if(rows.some(r=>r.kind==='person'&&r.position!==person.position&&JSON.parse(String(r.data)).participantKey===key))return false
    let changed=false
    for(const row of rows){
      if(row!==person&&!(row.kind==='contact'&&row.record_id&&this.record(String(row.record_id)).entityId===contact.entityId))continue
      const data=JSON.parse(String(row.data))
      if(data.participantKey===key)continue
      this.writeReference(at,row.kind as 'person'|'contact',Number(row.position),row.record_id as string|null,JSON.stringify({...data,participantKey:key}))
      changed=true
    }
    return changed
  }

  reconcileParticipant(at:string,refs:CustomerReferences,person:CustomerRecord|null,contact:CustomerRecord,legacyIndex?:number,legacyContactIndex?:number) {
    let changed=false
    const write=(kind:'person'|'contact',index:number,record:CustomerRecord)=>{
      const previous=refs[kind][index]
      const ref={id:record.id,text:record.text,...(kind==='person'&&previous?.participantKey?{participantKey:previous.participantKey}:{})}
      this.writeReference(at,kind,index,ref.id,JSON.stringify(ref))
      refs[kind][index]=ref
      changed=true
    }
    const append=(kind:'person'|'contact',record:CustomerRecord,index?:number)=>{
      const rows=refs[kind]
      if(rows.some(ref=>ref.id===record.id))return
      if(!rows.length||rows.length===1&&!rows[0]!.id&&!rows[0]!.text)write(kind,0,record)
      else if(index!==undefined)write(kind,index,record)
      else {
        // Persist the implicit first legacy reference before appending a distinct participant.
        const stored=this.db.prepare('SELECT MAX(position) AS position FROM atendimento_references WHERE atendimento_id=? AND kind=?').get(at,kind)
        if(stored?.position==null){
          const first=rows[0]!
          this.writeReference(at,kind,0,first.id,JSON.stringify(first))
        }
        write(kind,Number(stored?.position??0)+1,record)
      }
    }
    if(person)append('person',person,legacyIndex)
    const phone=this.normalizeContactPhone(contact.text)
    const same=phone?refs.contact.findIndex(ref=>!ref.id&&this.normalizeContactPhone(ref.text)===phone):-1
    append('contact',contact,legacyContactIndex??(same<0?undefined:same))
    if(this.groupCanonicalParticipant(at,contact.id))changed=true
    if(changed)this.db.prepare('UPDATE atendimentos SET revision=revision+1 WHERE id=?').run(at)
    this.updateSearch(at)
  }

  private updateSearch(at:string) {
    const [record]=this.present([new AtendimentoRepository(this.db).get(at)])
    this.db.prepare('UPDATE atendimentos SET search_text=? WHERE id=?').run(searchText(record!,!this.storesKnownPhones()),at)
  }

  private entityWriteTable() {
    return customerCatalog(this.db)==='customer_catalog'?'entity_registry':'customer_records'
  }

  private saveRecord(raw:unknown,id?:string,segment?:string|null) {
    const source=inputObject(raw,['kind','text','brand','model','plate','fabricationYear','modelYear','revision','nickname','entityId'])
    if(id)assertRegistryActive(this.db,id)
    const old=id?this.readRecord(id,true):null,kind=old?.kind??source.kind
    if(old?.canonicalContactId||old?.retiredContact||old?.ownershipEndedAt)throw new ServiceError(409,'CONTACT_ARCHIVED','O Contato foi arquivado. Atualize o cadastro para editar o Contato canônico.')
    if(!['entity','contact','vehicle'].includes(String(kind)))invalid()
    const draft:Record<string,unknown>={id:null,text:source.text}
    if(kind==='vehicle'){
      for(const key of ['text','brand','model','plate','fabricationYear','modelYear'] as const)
        draft[key]=source[key]===undefined?old?.[key]:source[key]
      if(draft.text===undefined)draft.text=''
    }
    const ref=this.validateReference(draft,kind==='entity'?'person':kind as ReferenceKind)
    if(kind==='vehicle'){
      const plate=normalizedVehiclePlate(ref.plate??'')
      if(!validPlate(plate))throw new ServiceError(422,'INVALID_VEHICLE_PLATE','Informe uma placa válida para o cadastro central.')
      if(this.vehiclesByPlate(plate).some(match=>match.id!==id))
        throw new ServiceError(409,'VEHICLE_PLATE_CONFLICT','Essa placa já pertence a outro cadastro de veículo.')
      ref.plate=plate
    }else if(kind==='contact'&&!ref.text&&!old?.conversationId)invalid()
    if(source.nickname!==undefined&&(kind!=='contact'||typeof source.nickname!=='string'||source.nickname.length>250))invalid()
    const entityId=source.entityId===undefined?old?.entityId??null:source.entityId
    if(entityId!==null&&(kind!=='contact'||typeof entityId!=='string'||this.record(entityId).kind!=='entity'))invalid()
    if(typeof entityId==='string')assertRegistryActive(this.db,entityId)
    if(old?.entityId&&entityId!==old.entityId)throw new ServiceError(409,'CONTACT_OWNER_CONFLICT','Transferência de cadastro exige revisão explícita; o vínculo atual foi preservado.')
    if(kind==='contact'){
      // New Contacts share the same international representation as confirmed inbound phones.
      // Do not rewrite legacy or historical records implicitly during unrelated edits.
      if(!old)ref.text=this.cadastralPhone(ref.text)??ref.text
      else if(ref.text!==old.text){
        const phone=this.cadastralPhone(ref.text),previous=this.cadastralPhone(old.text)
        // A presentation-only edit must not look like a change of number or
        // erase technical history. Real new numbers use the canonical input.
        ref.text=phone&&phone===previous?old.text:phone??ref.text
      }
    }
    const phone=kind==='contact'?this.cadastralPhone(ref.text):null
    const storesOnlyColumn=kind==='contact'&&this.storesKnownPhones()
    if(storesOnlyColumn&&ref.text&&!phone)throw new ServiceError(400,'INVALID_CONTACT_PHONE','Informe um número com DDD ou código de país.')
    if(old?.transferChannelReview===1&&phone!==this.cadastralPhone(old.text))
      throw new ServiceError(409,'CONTACT_HISTORY_PROTECTED','Revise a transferência antes de substituir este telefone.')
    if(kind==='contact'&&phone&&(phone!==this.cadastralPhone(old?.text??'')||entityId!==old?.entityId)){
      if(this.phoneMatches(phone).some(r=>r.id!==id))throw new ServiceError(409,'CONTACT_PHONE_CONFLICT','Número já cadastrado. Selecione o Contato existente; duplicidades exigem revisão.')
    }
    if(old&&(old.conversationId||kind==='contact'&&this.hasContactReferences(old.id))&&old.text!==ref.text)throw new ServiceError(409,'CONTACT_HISTORY_PROTECTED','Contato com histórico: use outra referência para informar outro telefone.')
    if(old?.civilPhone){
      if(old.text!==ref.text||entityId!==old.entityId||source.nickname!==undefined)
        throw new ServiceError(409,'CONTACT_HISTORY_PROTECTED','Regularize o telefone pelo cadastro da Entidade.')
      if(source.revision!==old.revision)throw new ServiceError(409,'VERSION_CONFLICT','Cadastro alterado em outra edição.')
      return this.record(id!)
    }
    if(old?.conversationId&&old.text===ref.text&&entityId===old.entityId&&source.nickname===undefined){
      if(source.revision!==old.revision)throw new ServiceError(409,'VERSION_CONFLICT','Cadastro alterado em outra edição.')
      // Saving only the entity name must not rewrite the channel payload,
      // clear shortNumberReviewPending, or invalidate a protected history.
      return this.record(id!)
    }
    {
      const dataRef:Partial<CustomerReference>&{segment?:string}={...ref}
      if(kind==='entity'){
        const value=segment===undefined?old?.segment:segment
        if(value)dataRef.segment=value
      }
      if(storesOnlyColumn)delete dataRef.text
      const key=id??randomUUID(),data=JSON.stringify({...dataRef,...(old?.channelProvisional===1&&!(kind==='entity'&&ref.text!==old.text&&ref.text!=='Sem nome')?{channelProvisional:1}:{}),nickname:source.nickname??(old as CustomerRecord&{nickname?:string})?.nickname??'',channelState:old?.channelState??'informed',...(old?.transferChannelReview===1?{transferChannelReview:1}:{}),...(old?.ownershipStartedAt?{ownershipStartedAt:old.ownershipStartedAt}:{}),...(old&&kind==='contact'&&this.contactRequiresChannelVerification(old.id)?{channelVerificationRequired:1}:{}),...(old?.registryPredecessorContactId?{registryPredecessorContactId:old.registryPredecessorContactId}:{})})
      const separate=kind!=='contact'&&customerCatalog(this.db)==='customer_catalog'
      if(separate){
        const table=kind==='entity'?'entity_registry':'vehicles'
        if(old){
          if(source.revision!==old.revision)throw new ServiceError(409,'VERSION_CONFLICT','Cadastro alterado em outra edição.')
          const changed=this.db.prepare(`UPDATE ${table} SET data=?,revision=revision+1 WHERE id=? AND revision=?`)
            .run(data,key,old.revision)
          if(!changed.changes)invalid()
        }else this.db.prepare(`INSERT INTO ${table}(id,data) VALUES(?,?)`).run(key,data)
      }else if(old){if(source.revision!==old.revision)throw new ServiceError(409,'VERSION_CONFLICT','Cadastro alterado em outra edição.');const changed=this.db.prepare(`UPDATE ${contactCatalog(this.db)} SET data=?,${contactOwnerColumn(this.db)}=?,phone_normalized=?,revision=revision+1 WHERE id=? AND revision=?`).run(data,entityId as string|null,phone,key,old.revision);if(!changed.changes)invalid()}
      else this.db.prepare(`INSERT INTO ${contactCatalog(this.db)}(id,kind,data,${contactOwnerColumn(this.db)},phone_normalized) VALUES(?,?,?,?,?)`).run(key,String(kind),data,entityId as string|null,phone)
      for(const affected of this.db.prepare('SELECT DISTINCT atendimento_id FROM atendimento_references WHERE record_id=?').all(key))
        this.updateSearch(String(affected.atendimento_id))
      return this.record(key)
    }
  }
}
