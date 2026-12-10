import type {DatabaseSync} from 'node:sqlite'
import type {PaintEvent,PaintIdentification,VehiclePaint} from '../../shared/vehicle-paint.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {assertNoArchivedEntityReference,hasArchivedEntityReference} from '../registry-lifecycle.ts'
import {inputObject,transaction} from '../scenarios.ts'
import {workshopError} from './workshop-read.ts'
import {requirePhysicalEntry} from './technical-request.ts'
import {paintCandidatesForExperience} from './paint-library.ts'
import type {ErpRequest} from './contracts.ts'

export function ensureVehiclePaintSchema(db:DatabaseSync){
 db.exec(`
  CREATE TABLE IF NOT EXISTS erp_vehicle_paint_events (
   id INTEGER PRIMARY KEY AUTOINCREMENT,
   experience_id TEXT NOT NULL REFERENCES production_experiences(id) ON DELETE RESTRICT,
   vehicle_id TEXT NOT NULL REFERENCES customer_records(id) ON DELETE RESTRICT,
   status TEXT NOT NULL CHECK(status IN ('identified','pending','not-applicable')),
   identification_json TEXT CHECK(identification_json IS NULL OR json_valid(identification_json)),
   operator TEXT NOT NULL CHECK(length(trim(operator)) BETWEEN 1 AND 120),
   happened_at TEXT NOT NULL,
   after_inspection INTEGER NOT NULL CHECK(after_inspection IN (0,1)),
   notes TEXT NOT NULL CHECK(length(notes)<=3000),
   CHECK((status='identified')=(identification_json IS NOT NULL))
  );
  CREATE INDEX IF NOT EXISTS erp_vehicle_paint_vehicle ON erp_vehicle_paint_events(vehicle_id,id DESC);
  CREATE INDEX IF NOT EXISTS erp_vehicle_paint_experience ON erp_vehicle_paint_events(experience_id,id DESC);
  CREATE TRIGGER IF NOT EXISTS erp_vehicle_paint_update BEFORE UPDATE ON erp_vehicle_paint_events
   BEGIN SELECT RAISE(ABORT,'Vehicle paint events are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS erp_vehicle_paint_delete BEFORE DELETE ON erp_vehicle_paint_events
   BEGIN SELECT RAISE(ABORT,'Vehicle paint events are immutable'); END;
 `)
}
function event(row:Record<string,unknown>):PaintEvent{
 return {id:Number(row.id),experienceId:String(row.experience_id),vehicleId:String(row.vehicle_id),status:row.status as PaintEvent['status'],identification:row.identification_json===null?null:JSON.parse(String(row.identification_json)) as PaintIdentification,operator:String(row.operator),happenedAt:String(row.happened_at),afterInspection:row.after_inspection===1,notes:String(row.notes)}
}
function read(db:DatabaseSync,id:string,writing=false){
 const exp=db.prepare("SELECT atendimento_id,json_extract(vehicle_json,'$.id') vehicle_id FROM production_experiences WHERE id=?").get(id)
 if(!exp)throw workshopError('Experiência não encontrada.',404)
 const vehicle=typeof exp.vehicle_id==='string'?db.prepare('SELECT id,revision FROM vehicles WHERE id=?').get(exp.vehicle_id):undefined
 const at=String(exp.atendimento_id),vehicleId=vehicle?String(vehicle.id):null
 if(writing)assertNoArchivedEntityReference(db,at)
 const count=Number(db.prepare('SELECT count(*) n FROM erp_entry_inspection_events WHERE experience_id=?').get(id)!.n)
 const inspectionStatus=count===2?'completed':count===1?'in-progress':'not-started'
 const history=vehicleId?db.prepare('SELECT * FROM erp_vehicle_paint_events WHERE experience_id=? AND vehicle_id=? ORDER BY id DESC').all(id,vehicleId).map(event):[]
 const currentRow=vehicleId?db.prepare("SELECT * FROM erp_vehicle_paint_events WHERE vehicle_id=? AND status='identified' ORDER BY id DESC LIMIT 1").get(vehicleId):undefined
 const closed=db.prepare('SELECT commercial_closed_at FROM erp_workshop_events WHERE experience_id=? ORDER BY sequence DESC LIMIT 1').get(id)
 const linked=new AtendimentoRepository(db).get(at,true).references?.vehicle[0]?.id
 const result:VehiclePaint={vehicleId,vehicleRevision:vehicle?Number(vehicle.revision):null,current:currentRow?event(currentRow):null,history,inspectionStatus,editable:!!vehicleId&&linked===vehicleId&&count>0&&requirePhysicalEntry(db,at)&&!closed?.commercial_closed_at&&!hasArchivedEntityReference(db,at)}
 return result
}
const bounded=(x:unknown,max:number):x is string=>typeof x==='string'&&x.trim().length>0&&x.length<=max
export function handleVehiclePaint(request:ErpRequest):VehiclePaint{
 const {db,method,query,now}=request
 if(method==='GET'){
  const id=query.get('experienceId')
  if(!id)throw workshopError('Informe a experiência.')
  return transaction(db,()=>read(db,id),request.participate)
 }
 if(method!=='POST')throw workshopError('Método não permitido.',405)
 const data=inputObject(request.body,['experienceId','vehicleId','vehicleRevision','expectedCurrentId','expectedEventId','status','source','code','name','finish','operator','notes'])
 const {experienceId,vehicleId,vehicleRevision,expectedCurrentId,expectedEventId,status,source,code,name,finish,operator,notes}=data
 if(!bounded(experienceId,100)||!bounded(vehicleId,100)||!Number.isSafeInteger(vehicleRevision)||!['identified','pending','not-applicable'].includes(String(status))||!bounded(operator,120)||typeof notes!=='string'||notes.length>3000)throw workshopError('Informe veículo, situação, responsável e observações válidos.')
 return transaction(db,()=>{
  const current=read(db,experienceId,true)
  if(!current.editable)throw workshopError('Identificação exige veículo cadastrado, presente e vistoria iniciada.',409)
  if(current.vehicleId!==vehicleId||current.vehicleRevision!==vehicleRevision||(current.current?.id??null)!==expectedCurrentId||(current.history[0]?.id??null)!==expectedEventId)throw workshopError('O cadastro ou a identificação mudou. Atualize antes de salvar.',409)
  let identification:PaintIdentification|null=null
  if(status==='identified'){
   if(source==='previous'){
    if(!current.current?.identification)throw workshopError('Não há pintura anterior para confirmar.')
    identification=current.current.identification
   }else{
    if(!bounded(code,100)||!bounded(name,250)||!bounded(finish,100))throw workshopError('Informe código, nome e acabamento técnico.')
    if(source==='manual')identification={code:code.trim(),name:name.trim(),finish:finish.trim(),source:'manual'}
    else if(source==='library'){
     const lookup=paintCandidatesForExperience(db,experienceId)
     const candidate=lookup.candidates.find(c=>c.code===code&&c.names.includes(name)&&c.finishes.includes(finish))
     if(lookup.status!=='ready'||!candidate)throw workshopError('A opção não consta da biblioteca atual. Consulte novamente ou identifique manualmente.',409)
     identification={code,name,finish,source:'library',datasetVersion:lookup.datasetVersion,candidate}
    }else throw workshopError('Origem de identificação inválida.')
   }
  }else if(source!==undefined||code!==undefined||name!==undefined||finish!==undefined)throw workshopError('Uma situação sem identificação não deve conter dados de pintura.')
  db.prepare('INSERT INTO erp_vehicle_paint_events(experience_id,vehicle_id,status,identification_json,operator,happened_at,after_inspection,notes) VALUES(?,?,?,?,?,?,?,?)')
   .run(experienceId,vehicleId,String(status),identification?JSON.stringify(identification):null,operator.trim(),new Date(now()).toISOString(),Number(current.inspectionStatus==='completed'),notes.trim())
  return read(db,experienceId)
 },request.participate)
}
