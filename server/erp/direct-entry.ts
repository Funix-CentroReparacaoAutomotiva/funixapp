import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {ProductionRepository} from '../production.ts'
import {ServiceError} from '../errors.ts'
import {inputObject,transaction} from '../scenarios.ts'
import {handleWorkshop} from './workshop.ts'

export function receiveDirect(db:DatabaseSync,at:string,body:unknown,actor:string,now:()=>number){
  const {requestId,operator,schedule}=inputObject(body,['requestId','operator','schedule'])
  if(typeof requestId!=='string'||!/^[a-z0-9-]{8,100}$/i.test(requestId)||!schedule||typeof schedule!=='object')
    throw new ServiceError(422,'INVALID_ENTRY','Confira os dados de entrada.')
  const hash=createHash('sha256').update(JSON.stringify([operator,schedule])).digest('hex')
  return transaction(db,()=>{
    const repo=new ProductionRepository(db,now)
    const prior=db.prepare('SELECT * FROM erp_entry_requests WHERE request_id=?').get(requestId)
    if(prior){
      if(prior.atendimento_id!==at||prior.request_hash!==hash)
        throw new ServiceError(409,'ENTRY_CONFLICT','Solicitação de entrada já utilizada.')
      return repo.get(at,true)
    }
    const current=repo.get(at,true)
    if(current.experience)throw new ServiceError(409,'ENTRY_CONFLICT','Experiência existente. Atualize o Atendimento para registrar a entrada.')
    const exp=repo.schedule(at,{...schedule,scheduledEntry:null,expectedExperienceRevision:null},true).experience!
    db.prepare('INSERT INTO erp_entry_requests VALUES(?,?,?,?)').run(requestId,at,hash,actor)
    if(db.prepare('SELECT 1 FROM erp_workshop_events WHERE id=?').get(requestId))
      throw new ServiceError(409,'ENTRY_CONFLICT','Identificador já utilizado.')
    handleWorkshop({db,now,method:'POST',path:'/movement',query:new URLSearchParams(),participate:true,actor,
      body:{experienceId:exp.id,requestId,operator,revision:Number(db.prepare('SELECT max(sequence) n FROM erp_workshop_events WHERE experience_id=?').get(exp.id)?.n??0),action:'entry'}})
    return repo.get(at,true)
  })
}
