import type {DatabaseSync} from 'node:sqlite'
import {AtendimentoRepository} from '../../atendimentos.ts'
import {commercialFixture} from './commercial.ts'
export const batchPainting='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-XDTMBmueos'
/** Synthetic test setup only: an explicitly configured native painting
 * service with the identity used by Cilia's candidate rules. */
export function ciliaBatchFixture(db:DatabaseSync){
 // V52 no longer accepts the old synthetic short telephone '123'.
 const attendance=new AtendimentoRepository(db).create({name:'QA Cilia sem telefone'},false,true)
 const f=commercialFixture(db,true,attendance.id)
 db.prepare("INSERT INTO catalog_items(id,kind,code,name,status,source,suggestion,side,service_id,active,revision,created_at,updated_at) SELECT ?,kind,code,?,status,source,suggestion,side,service_id,active,revision,created_at,updated_at FROM catalog_items WHERE id=?").run(batchPainting,'Pintura QA',f.service.id)
 const dimension=f.commercial.saveCatalog({kind:'dimensao',name:'Dimensão lote QA',serviceId:batchPainting,status:'validado'})
 const current=f.pricing.get(),config=structuredClone(current.config),template=config.services[0]!
 config.services.push({...template,serviceId:batchPainting,dimensions:[{...template.dimensions[0]!,dimensionId:dimension.id}]})
 f.pricing.save({revision:current.revision,config})
 const at=f.atendimentos.update(f.at.id,{revision:f.at.revision,plate:'ZZZ0Z00'})
 return {...f,at,batchService:batchPainting,batchDimension:dimension.id}
}
