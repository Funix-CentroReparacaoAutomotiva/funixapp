export const reasonGroups = [
  {name:'Fatores competitivos',kind:'loss',items:['Preço','Prazo de execução','Disponibilidade de agenda','Distância','Demora na resposta','Qualidade do atendimento','Confiança','Condições de pagamento']},
  {name:'Outros motivos comerciais',kind:'loss',items:['Optou pela seguradora','Vendeu o veículo','Desistiu do reparo','Adiou o reparo','Serviço não atendido','Sem resposta','Motivo não informado']},
  {name:'Não comercial',kind:'conversation',items:['Busca de emprego','Oferta de produtos','Oferta de serviços','Cobrança','Assunto administrativo','Contato pessoal']},
  {name:'Regularização cadastral',kind:'correction',items:['Duplicidade','Cadastro incompleto','Registro incorreto','Registro de teste']},
] as const

// One canonical line per cause. Free text cannot introduce another cause.
export function closureKind(reason:string) {
  const lines=reason.trim().split('\n')
  const other=lines.at(-1)?.startsWith('Outros: ')
  if(other&&!lines.pop()!.slice(8).trim())return null
  const kinds=new Set(lines.map(line=>reasonGroups.find(group=>group.items.some(item=>item===line))?.kind))
  if(kinds.size!==1||lines.length!==new Set(lines).size||
    (lines.includes('Motivo não informado')&&(lines.length>1||other)))return null
  return [...kinds][0]??null
}
