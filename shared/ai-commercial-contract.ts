export const registryReads = ['cadastro.buscar','cadastro.consultar','cadastro.duplicidades.buscar','cadastro.ciclo.previa','cadastro.unificacao.previa','cadastro.historico'] as const
export const registryWrites = ['cadastro.salvar','cadastro.editar','cadastro.contato.vincular','cadastro.atendimento.completar'] as const

// New lifecycle mutations require a separate HML-only gate and human batch approval.
export const registryLifecycleBatchWrites=['cadastro.desativar','cadastro.reativar','cadastro.unificar'] as const

// Explicit production gates; new operations remain denied by default and are batch-only.
export const productionCommercialBatchWrites = ['peca.substituir','cenario.criar','cenario.editar','cenario.consolidar_orcamentos','componente.editar','recomendacoes.aplicar'] as const
export const productionReceiptBatchWrites = ['financeiro.recebimento.registrar','financeiro.recebimento.pendencia'] as const
export const productionReceiptProtectedReads = ['titulo.consultar','financeiro.experiencia.consultar','financeiro.titulos.listar'] as const

export const protectedCommercialReads: Record<string,string[]> = {
  'atendimento.buscar':['q'],
  'atendimento.consultar':['id'],
  'cadastro.buscar':['kind','q'],
  'cadastro.consultar':['id'],
  'cadastro.duplicidades.buscar':['id','offset','limit'],
  'cadastro.ciclo.previa':['id','revision','action'],
  'cadastro.historico':['id','offset','limit'],
  'cadastro.unificacao.previa':['canonicalId','canonicalRevision','duplicateId','duplicateRevision'],
  'catalogo.consultar':['kind','q','offset','limit'],
  'composicao.consultar':['atendimentoId','scenarioId'],
  'orcamento.listar':['atendimentoId'],
  'orcamento.consultar':['atendimentoId','id'],
  'orcamento.previa':['atendimentoId','scenarioId','negotiation'],
  'recomendacoes.consultar':['diagnosisId','intensity'],
  'experiencia.consultar':['atendimentoId'],
  'titulo.consultar':['id'],
  'financeiro.experiencia.consultar':['atendimentoId'],
  'financeiro.titulos.listar':['kind','status','experienceId','q','offset'],
}

export const commercialBatchArguments: Record<string,string[]> = {
  'cadastro.salvar':['id','kind','revision','fields'],
  'cadastro.editar':['id','revision','fields','reason'],
  'cadastro.desativar':['id','revision','digest','reason'],
  'cadastro.reativar':['id','revision','digest','reason'],
  'cadastro.unificar':['canonicalId','canonicalRevision','duplicateId','duplicateRevision','digest','reason','identityEvidence'],
  'cadastro.contato.vincular':['contactId','contactRevision','entityId','entityRevision','reason'],
  'cadastro.atendimento.completar':['id','revision','references'],
  'financeiro.recebimento.registrar':['titleId','expectedBalanceCents','amountCents','date','paymentMethod','installments','account','evidence','receivedConfirmed'],
  'financeiro.recebimento.pendencia':['atendimentoId','amountCents','missing','evidence'],
  'peca.substituir':['id','revision','atendimentoId','pieceId','compositionRevision','scenarios'],
  'cenario.criar':['atendimentoId','compositionRevision','name','duplicateFrom','sourceRevision'],
  'cenario.editar':['atendimentoId','id','revision','fields'],
  'cenario.consolidar_orcamentos':['atendimentoId','compositionRevision','name','budgetIds'],
  'componente.editar':['atendimentoId','id','revision','scenarioId','scenarioRevision','fields'],
  'recomendacoes.aplicar':['atendimentoId','id','revision','scenarioId','scenarioRevision','ruleIds'],
}
