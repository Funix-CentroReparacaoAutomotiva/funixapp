import {reviewAiYardExit} from './ai-yard.ts'
import type {DatabaseSync} from 'node:sqlite'
import {normalizedPlate,AtendimentoRepository} from './atendimentos.ts'
import {listWorkshopVehicles} from './erp/workshop.ts'
import {BudgetRepository} from './budgets.ts'
import {CommercialRepository} from './commercial.ts'
import {ScenarioRepository} from './scenarios.ts'
import {ServiceError} from './errors.ts'
import {registryLifecyclePreview} from './registry-lifecycle.ts'
import {entryPurposeLabels,isEntryPurpose} from '../shared/entry-inspection.ts'
import {registryLifecycleBatchWrites} from '../shared/ai-commercial-contract.ts'

type ReviewAction={operation:string;arguments?:Record<string,unknown>;recordFrom?:Record<string,string>}
type Review={title:string;target:string;facts:string[];warning?:string;complete:boolean}
const text=(v:unknown)=>typeof v==='string'?v:''
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{}
const brl=(v:string|null|undefined)=>{
  if(v==null||! /^-?\d+(?:\.\d+)?$/.test(v))return 'pendente ou inválido'
  const negative=v.startsWith('-'),[whole='',fraction='']=v.replace(/^-/,'').split('.')
  return (negative?'-':'')+'R$ '+whole.replace(/\B(?=(\d{3})+(?!\d))/g,'.')+','+fraction.padEnd(2,'0')
}
const titles:Record<string,string>={
  'orcamento.emitir':'Emitir novo orçamento',
  'orcamento.registrar_consentimento':'Registrar aceite comercial',
  'os.autorizar_tecnicamente':'Autorizar tecnicamente a ordem de serviço',
  'experiencia.criar':'Criar experiência / agendamento',
  'experiencia.registrar_entrada':'Registrar entrada física',
  'experiencia.registrar_saida_patio':'Registrar saída do pátio',
  'experiencia.registrar_saida':'Registrar saída física',
  'financeiro.recebimento.registrar':'Registrar recebimento',
  'financeiro.recebimento.pendencia':'Registrar pendência de recebimento',
  'cenario.criar':'Criar cenário de orçamento',
  'cenario.editar':'Alterar cenário de orçamento',
  'servico.adicionar':'Adicionar serviço à composição',
  'servico.editar':'Editar serviço da composição',
  'tarefas.criar':'Criar tarefa interna',
  'tarefas.editar':'Editar tarefa interna',
}
export function businessReview(db:DatabaseSync,action:ReviewAction,now=Date.now()):Review{
  const args=action.arguments??{},fields=object(args.fields)
  const result:Review={title:titles[action.operation]??action.operation,target:'',facts:[],complete:false}
  if(!action.arguments)return result
  if(Object.keys(action.recordFrom??{}).length){
    result.warning='Depende do resultado de uma ação anterior. Os dados finais ainda não podem ser conferidos.'
  }
  const at=text(args.atendimentoId)
  try{
    if(action.operation==='cadastro.unificar'){
      result.warning='Operação retirada. Confira as dependências e trate cada vínculo pela rotina autorizada.'
      return result
    }
    if(registryLifecycleBatchWrites.some(op=>op===action.operation)){
      if(result.warning)return result
      const p=registryLifecyclePreview(db,{id:args.id,revision:args.revision,action:action.operation==='cadastro.desativar'?'deactivate':'reactivate'})
      result.target=p.record.name
      result.facts.push('Motivo: '+text(args.reason),'Estado atual: '+p.record.state,...p.blockers)
      result.complete=p.canApply&&p.digest===args.digest
      result.complete=result.complete&&text(args.reason).trim().length>=5&&text(args.reason).length<=240
      if(!result.complete)result.warning='Prévia desatualizada, motivo inválido ou dependências protegidas.'
      return result
    }
    if(at){
      const record=new AtendimentoRepository(db).get(at)
      result.target=[record.displayNumber,record.vehicle||[record.brand,record.model].filter(Boolean).join(' '),record.plate].filter(Boolean).join(' · ')
    }
    if(action.operation==='experiencia.criar'){
      result.facts.push(args.scheduledEntry===null?'Sem agendamento':'Entrada agendada: '+text(args.scheduledEntry),
        'Efeito: criar o compromisso operacional. A presença será confirmada em outra ação.')
    }
    if(action.operation==='experiencia.registrar_entrada'){
      result.facts.push('Placa: '+text(args.plate),
        args.presenceConfirmed===true?'Presença física informada pelo operador.':'Confirmação física pendente.',
        'Data original: '+(text(args.originalArrivalAt)||'desconhecida'))
    }
    if((action.operation==='experiencia.criar'||action.operation==='experiencia.registrar_entrada')&&isEntryPurpose(args.entryPurpose))
      result.facts.push('Finalidade da entrada: '+entryPurposeLabels[args.entryPurpose])
    if(action.operation==='experiencia.registrar_saida_patio'&&!result.warning){
      const vehicle=reviewAiYardExit(db,args,now)
      const record=new AtendimentoRepository(db).get(vehicle.atendimentoId,true)
      result.target=[record.displayNumber,vehicle.plate,record.vehicle].filter(Boolean).join(' · ')
      result.facts.push('Saída física confirmada','Data da saída: '+(text(args.departedOn)||'desconhecida'))
      if(text(args.reason))result.facts.push('Motivo: '+text(args.reason))
      if(text(args.note))result.facts.push('Observação: '+text(args.note))
      return {...result,complete:true}
    }
    if(action.operation==='experiencia.registrar_saida'&&!result.warning){
      const vehicle=listWorkshopVehicles(db,now).find(v=>v.experienceId===args.experienceId)
      if(!vehicle)return {...result,warning:'Experiência não encontrada. Confira a movimentação no ERP.'}
      const record=new AtendimentoRepository(db).get(vehicle.atendimentoId,true)
      result.target=[record.displayNumber,vehicle.plate,record.vehicle].filter(Boolean).join(' · ')
      result.facts.push('Evidência para conferência: '+text(args.departureEvidence),
        'Data original: '+(text(args.originalDepartureAt)||'desconhecida'),
        'Efeito: registrar a saída do pátio e preservar o fechamento comercial e financeiro.')
      const mode=args.departureMode??'executed'
      if(mode!=='executed'&&mode!=='without-work')return {...result,warning:'Tipo de saída inválido.'}
      result.facts.push(mode==='without-work'?'Devolução sem execução — sem OS ou conclusão fictícia.':'Saída física após conclusão. Registre a entrega e a retirada na Central FUNIX.')
      const eligible=mode==='without-work'?vehicle.returnWithoutWorkEligible:vehicle.phase==='finished'&&!vehicle.deliveryRequiresReview
      if(!vehicle.present||!eligible||vehicle.blocked||vehicle.requiresClassification||
         vehicle.revision!==args.revision||normalizedPlate(vehicle.plate)!==normalizedPlate(text(args.plate)))
        return {...result,warning:'Presença, identificação, conclusão técnica, impedimentos ou revisão exigem conferência.'}
      const original=args.originalDepartureAt
      const evidence=text(args.departureEvidence)
      if(evidence.trim().length<5||evidence.length>1000||
         (original!=null&&(typeof original!=='string'||!Number.isFinite(Date.parse(original))||
          new Date(original).toISOString()!==original||Date.parse(original)>now)))
        return {...result,warning:'Confira a evidência de saída e a data original, quando conhecida.'}
      return {...result,complete:true}
    }
    if(action.operation==='orcamento.emitir'&&at&&!result.warning){
      // When called during approval, reuse the outer transaction so the token
      // check and approval marker are atomic. The ordinary review opens its own.
      const preview=new BudgetRepository(db).preview(at,{scenarioId:args.scenarioId,negotiation:args.negotiation},db.isTransaction)
      const s=preview.snapshot,c=s.calculation
      if(preview.token!==args.previewToken||s.atendimento.revision!==args.expectedAtendimentoRevision||!preview.canEmit){
        result.warning='A prévia atual não corresponde à proposta ou contém pendências. Não considere o valor confirmado; solicite nova prévia.'
        return result
      }
      result.facts.push('Cenário: '+s.scenarioName,'Serviços antes da negociação: '+brl(c.originalServiceSubtotal),
        'Ajuste comercial: '+brl(c.adjustment),'Desconto: '+brl(c.discount),'Componentes: '+brl(c.componentSubtotal),
        'Total à vista: '+brl(c.total),'Resíduo: '+brl(c.residual),'Prazo: '+(s.executionDeadline?.effectiveDays??'pendente')+' dias úteis')
      if(s.executionDeadline?.warning)result.facts.push(s.executionDeadline.warning)
      if(s.conditions)result.facts.push('Condições: '+s.conditions)
      for(const p of Object.values(s.installments?.plans??{}))result.facts.push(p.count+'x de '+brl(p.unit)+' (total '+brl(p.total)+')')
      for(const l of c.lines.filter(l=>l.included))result.facts.push(l.pieceName+' — '+l.name+(l.dimension?' / '+l.dimension:'')+' × '+l.quantity+': '+brl(l.total))
      result.facts.push('Efeito: emitir documento novo, sem registrar aceite, gerar OS ou enviar ao cliente.')
      result.complete=true
      return result
    }
    if(action.operation==='cenario.criar'&&at){
      result.facts.push('Nome proposto: '+text(args.name))
      if(args.duplicateFrom){
        const scene=new ScenarioRepository(db).list(at).find(s=>s.id===args.duplicateFrom)
        if(scene)result.facts.push('Origem: '+scene.name+'; copiar inclusões de serviços e componentes.')
      }
      result.facts.push('Efeito: criar cenário em elaboração, sem alterar orçamento emitido.')
    }
    if(action.operation==='cenario.editar'&&at){
      const scene=new ScenarioRepository(db).list(at).find(s=>s.id===args.id)
      if(scene){
        result.facts.push('Cenário atual: '+scene.name)
        if(typeof fields.name==='string')result.facts.push('Nome: '+scene.name+' → '+fields.name)
        const commercial=new CommercialRepository(db),items=commercial.list(at,scene.id),catalog=commercial.catalogs().items
        const name=(id:string|null)=>catalog.find(c=>c.id===id)?.name??'Não identificado'
        for(const p of items){
          const f=object(fields.pieceFlags)[p.id]
          if(typeof f==='boolean')result.facts.push(name(p.pieceId)+': '+(scene.pieceFlags[p.id]?'incluída':'desativada')+' → '+(f?'incluída':'desativada'))
          for(const l of p.services){
            const enabled=object(fields.serviceFlags)[l.id]
            if(typeof enabled==='boolean')result.facts.push(name(p.pieceId)+' — '+name(l.serviceId)+' / '+name(l.dimensionId)+': '+(scene.serviceFlags[l.id]?'incluído':'desativado')+' → '+(enabled?'incluído':'desativado'))
          }
        }
      }
    }
    if(action.operation==='servico.adicionar'&&at){
      const commercial=new CommercialRepository(db),p=commercial.list(at,text(args.scenarioId)).find(p=>p.id===args.id)
      if(p)result.facts.push('Peça: '+commercial.item(p.pieceId).name)
      if(typeof fields.serviceId==='string')result.facts.push('Serviço: '+commercial.item(fields.serviceId).name)
      if(typeof fields.dimensionId==='string')result.facts.push('Dimensão: '+commercial.item(fields.dimensionId).name)
      if(typeof fields.quantity==='string')result.facts.push('Quantidade: '+fields.quantity)
      result.facts.push('Efeito: incluir linha de serviço em composição; não emitir orçamento.')
    }
    if(action.operation==='tarefas.criar'||action.operation==='tarefas.editar'){
      if(typeof args.linkAtendimentoId==='string')result.facts.push('Adicionar vínculo ao Atendimento '+new AtendimentoRepository(db).get(args.linkAtendimentoId).displayNumber)
      if(typeof fields.title==='string')result.facts.push('Título: '+fields.title)
      if(typeof fields.description==='string')result.facts.push('Descrição: '+fields.description)
      if(typeof fields.dueDate==='string')result.facts.push('Prazo: '+fields.dueDate)
    }
    if(typeof args.expectedTotal==='string')result.facts.push('Valor informado no plano: '+brl(args.expectedTotal))
    if(typeof args.amountCents==='number'&&Number.isSafeInteger(args.amountCents))result.facts.push('Valor informado no plano: '+brl(String(args.amountCents/100)))
    if(typeof args.evidence==='string')result.facts.push('Evidência informada: '+args.evidence)
    if(typeof args.approvalSource==='string')result.facts.push('Origem do aceite informada: '+args.approvalSource)
  }catch(error){
    if(!(error instanceof ServiceError))throw error
    result.warning='Não foi possível conferir os dados atuais desta ação. Consulte o ERP antes de decidir.'
  }
  // For unprojected fields and operations keep the full exact plan visible.
  if(!result.complete&&!result.warning)result.warning='Resumo parcial. Confira também os detalhes do plano; não é uma validação da execução.'
  return result
}
