export const registryReads = ['cadastro.buscar','cadastro.consultar'] as const
export const registryWrites = ['cadastro.salvar','cadastro.atendimento.completar'] as const

export const protectedCommercialReads: Record<string,string[]> = {
  'atendimento.buscar':['q'],
  'atendimento.consultar':['id'],
  'cadastro.buscar':['kind','q'],
  'cadastro.consultar':['id'],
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
