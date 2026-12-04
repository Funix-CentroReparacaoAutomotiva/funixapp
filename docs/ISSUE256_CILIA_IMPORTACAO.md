# Issue 256 — criação revisada de cenário Cilia (one-way)

Esta etapa acrescenta à prévia existente uma gravação explícita de uma composição revisada no Atendimento. Não emite orçamento, não aprova reparo, não envia informações ao Cilia e não altera os valores ou a composição de cenários anteriores.

## Habilitação e operação

- `FUNIX_CILIA_PREVIEW_ENABLED=true` mantém a prévia disponível.
- `FUNIX_CILIA_APPLY_ENABLED=true` habilita adicionalmente a criação revisada e o histórico de recibos. O padrão é desabilitado. A aplicação depende da prévia habilitada.
- No Atendimento → Orçamento → Cilia, carregar XML/PDF, revisar equivalências de peças e serviços, revisar componentes e simular a composição. Valores e tempos FUNIX são calculados pelo motor nativo, e valores monetários Cilia não se tornam preços automaticamente.
- Confirmar separadamente serviços externos que serão incluídos comercialmente. Pendências de operação, classificação ou componente só podem ficar de fora mediante justificativa individual; o cenário e o recibo registram o escopo parcial. Bloqueios de validação ou cálculo impedem a gravação.
- Confirmar a composição e criar o cenário. O cenário novo pode então ser aberto e revisado pelo fluxo nativo. A criação não é emissão.

## Contrato e integridade

A rota autenticada `POST /api/atendimentos/:id/importar-cilia/aplicar` recebe o documento original, a revisão vinculada à evidência e ao estado da precificação/catálogo, as exclusões e as confirmações explícitas. O servidor refaz a leitura, comparação e cálculo antes da criação. Recalcula o cenário salvo dentro da mesma transação; qualquer divergência provoca rollback integral.

A migração V38 adiciona recibos imutáveis de importação (hash da evidência, identidade XML quando disponível, hash da solicitação, referências das linhas/serviços/componentes, revisão, exclusões e total original). O recibo não guarda o anexo original. O histórico do Atendimento apresenta a existência do cenário e o total registrado no momento da importação; esse valor não muda com edições futuras.

A mesma evidência não pode ser importada novamente em outro Atendimento. Repetição exata de solicitação bem-sucedida retorna o recibo existente; outra revisão ou arquivo com identidade XML já registrada é bloqueado. Se o cenário for removido, o recibo permanece e não permite recriação silenciosa.

As peças de diagnóstico são compartilhadas nativamente pelo Atendimento; novas linhas mantêm participação habilitada somente no cenário novo. Participações e valores anteriores são preservados; as revisões de composição nativas refletem a alteração. A gravação utiliza o repositório de cenários e as validações do modelo nativo. Componentes de oficina exigem custo explicitamente revisado; componentes de terceiros permanecem rastreados sem cobrança indevida.

## Homologação

Usar banco sintético antes de habilitar a criação em ambiente de homologação. Os testes cobrem migração aditiva, isolamento de cenários, preservação de orçamento emitido, recibo durável, repetição e conflito, pré-condições desatualizadas, rollback em divergência, exclusões parciais e custo explicitamente informado para componente. A integração reversa (FUNIX → formato aceito pelo Cilia) permanece fora deste escopo.

## Homologação de volume e aliases v3

- Na versão de criação V38 (`8632bed`), 14/14 workflows GitHub concluíram com sucesso. Ensaio privado posterior: 37 documentos distintos (36 PDFs e 1 XML), 663 itens, 836 operações. A seleção programática de candidatos, dimensão e quantidade unitária fictícias foi **exclusivamente um teste de software**, sem revisão operacional ou precificação real. Nenhum documento, identificação ou valor de cliente no Git.
- Primeira bateria: 460 operações candidatas e 33 cenários parciais criados; repetição exata não duplicou, cálculo anterior e emissão preservados. Quatro documentos não produziram composição no ensaio. Nenhuma falha de transação.
- Aliases v3: 44 títulos genéricos exatos adicionados, total de 140; mantêm revisão de lado, material, agrupamento e variantes. Não inventa peças ausentes nem amplia pela remoção de qualificadores. Segunda bateria: 558/836 operações com candidatos de peça/serviço/dimensão do catálogo de referência (66,7%), 35 cenários parciais criados sem falha, 2 documentos sem composição (peça especial fora do catálogo e PDF sem tabela de itens reconhecida). Nenhum cenário integralmente aprovado; 278 operações ainda não cobertas por ambos os candidatos e os custos de componentes não foram inventados. Integridade SQLite OK, nenhuma FK inválida, nenhum orçamento emitido. Os números são cobertura de sugestões e teste transacional, não taxa de acerto técnico ou conciliação financeira.
- QA de navegador dedicado (`tests/browser/cilia_apply.py` e `cilia-browser.yml`): 1440/390/320, XML completo e PDF parcial, confirmação/revisão de exclusões, seleção do cenário, histórico e preservação da composição original; a suíte anterior verifica também prévia/dicionário com a flag de escrita OFF. A execução local foi limitada pela ausência do binário Chromium. A CI específica desta revisão precisa concluir antes de homologar a UI.
- Próximo passo operacional: curadoria das lacunas com catálogo e parâmetros efetivamente instalados, e homologação humana de dois ou três documentos reais antes de decidir liberação. Produção intacta, flags OFF, PR draft; sem envio para Cilia.

## Resumo financeiro dos PDFs — perfil observado

- A prévia autenticada extrai o resumo de três colunas da mesma leitura Poppler (sem OCR, sem chamadas externas). O campo separado `pdfFinancial` informa estado `summary-verified`, `review` ou `unavailable`, página do cabeçalho, campos monetários e pendências. O perfil exige cabeçalho e encerramento únicos, aceita uma continuação de rodapé apenas nas duas primeiras linhas não vazias da página imediatamente seguinte, e rejeita valores duplicados, sobrepostos, malformados ou ausentes exigidos.
- Mão de obra líquida, peças líquidas de oficina e de terceiros, brutos, descontos, adições explicitamente discriminadas, total geral e líquido geral são evidências distintas. Participação, DNC e dedução de peças de terceiros não são intercambiáveis. Valor ausente ou hífen fica nulo; não é zero. Bruto ausente não permite conferir o desconto correspondente contra o bruto.
- Aritmética exata em centavos inteiros: conferência de peças líquidas repetidas, brutos menos descontos quando divulgados, somatório dos campos explicitamente incluídos, total repetido e líquido após a dedução identificada. Nenhuma tolerância de arredondamento oculta divergência de centavo.
- **Resumo conciliado não significa origem integral conciliada.** O contrato de `financialIntegrity` e `reportedTotals` prévio permanece inalterado para PDF; valores por operação, rates e identidade continuam desconhecidos. No editor, o resumo conciliado é referência do documento inteiro, não comparação de escopo. O servidor exige XML para produzir diferenças monetárias e hipótese de desconto/otimização. Não se alteram o motor, migrações, recibos, flags, composição ou regras de aplicação.
- Releitura privada dos **36 PDFs binários** com o catálogo HML anteriormente obtido: 30 resumos conciliados (83,3%), 6 em revisão (5 sobreposições/valores ambíguos, 1 totais não informados). 31 mãos de obra e 30 totais gerais identificados, 36 valores de peças da oficina, 31 líquidos gerais, 631 itens/787 operações, todos os valores de operações ainda desconhecidos. Extração reproduziu o texto-layout privado em 36/36 para o resultado financeiro. Nenhum documento ou valor real no repositório; execução em memória, sem escrever em HML ou produção.
- Testes sintéticos verificam centavos divergentes, fornecimento de terceiros, participação inclusive líquida negativa, DNC, hífens, campos ambíguos e limites, PDF binário e isolamento da simulação/otimização. O QA Chromium dedicado agora inclui a seção financeira e a referência de escopo no fluxo de PDF parcial em 1440/390/320. O binário Chromium local está incompleto; executar CI remota.
- Próximo: revisão em lote com confirmação explícita, diminuição das pendências de equivalência, validação comercial humana e investigação de dados que permitam conciliar operação a operação sem inferir valores. Sem merge, deploy, alteração produtiva ou exportação bidirecional nesta entrega.
