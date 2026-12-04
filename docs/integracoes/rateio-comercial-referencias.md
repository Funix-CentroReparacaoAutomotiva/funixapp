# Rateio comercial por referências (#420)

Entrega inicial em desenvolvimento: contrato do motor de preço e snapshot, sem mudança de catálogo ou composição real.

A prévia/emissão aceita em negotiation, exclusivamente no modo adjust, o campo opcional referenceWeights: lista de {lineId, serviceId, dimensionId}. IDs são os do catálogo e das linhas faturáveis incluídas. Linhas não mapeadas conservam o preço-base como peso. O backend calcula os pesos com a mesma configuração comercial e as mesmas regras de preço normal/especial. Só a distribuição final muda. Mantém os diagnósticos, dimensões técnicas, etapas, energia, prazo, componentes, e preço original. A base de referência calculada é congelada em cada linha no snapshot. O agrupamento do PDF continua usando as etapas reais com o valor efetivo da linha; conferir as categorias antes de emitir. Para o total incluindo componentes usar valueIncludesComponents=true.

Nesta primeira versão, bloquear quantidades faturáveis diferentes de 1, referências inválidas ou sem preço positivo, e alvos de serviços fora da grade de R$ 0,05. Distribuição por maior resto determinística fecha exatamente o alvo. O modo é opt-in, não muda descontos nem o comportamento anterior de adjust. O motor aceita redução de uma linha individual como consequência da redistribuição explicitamente solicitada. Não há edição de PDF histórico.

Pendências antes da publicação: testes CI e HML, revisão de PDF/OS e catálogo integrado #418, compatibilidade do Operador IA efetivamente instalado, opção UI/persistência de rascunho conforme aceite #420. Nenhuma alteração produtiva ou emissão real autorizada por esta PR draft.
