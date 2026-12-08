# FUNIX — Issue 429 | Roteiro de aceite V48 em cópia autorizada

Estado: proposta de procedimento; execução e homologação não autorizadas por este documento.
Referência de desenvolvimento: PR #434, revisão e8e57cc5c0357ff67ab92494260657b3a3944352.
Aprovação necessária: CI completo da revisão candidata, indicação expressa da cópia autorizada e autorização de tratamento no ambiente isolado. Cilia excluída.

## 1. Escopo e pré-condições

- Usar checkout exato da candidata aprovada, Node/npm conforme package.json e diretório privado fora do Git. Não utilizar a aplicação anterior para abrir a candidata migrada.
- Origem: backup SQLite consistente, quiescente, independente e autorizado da linhagem V47. Não apontar para arquivo de banco instalado, volume de produção, HML ou Cilia; não copiar apenas o arquivo principal de banco ativo em modo WAL. A versão efetiva da base real é desconhecida neste documento. Se não for V47, interromper e planejar migração cumulativa própria, sem presumir equivalência.
- Executar em ambiente sem acesso a provedores externos, sem credenciais reais, sem envio WhatsApp, n8n, e-mail ou eventos ERP. Não iniciar a aplicação sobre a origem.
- Registrar responsável, origem autorizada (identificador interno, sem dados pessoais), horário, revisão completa, versões Node/SQLite e ambiente de execução. Confirmar espaço livre para origem preservada, cópias de trabalho e evidências.
- Somente contagens e resultados agregados podem sair do ambiente privado. Não anexar bancos, nomes, números, mensagens, identificadores de contatos ou relatórios privados ao Git/ChatGPT. Falha que contenha dados sensíveis exige revisão local antes de compartilhar.

## 2. Prévia e transformação

Comandos para execução local por operador autorizado, a partir da raiz do checkout. Substituir os caminhos por diretório privado aprovado; a origem já deve existir, o destino e os arquivos de evidência devem ser novos. Não executar este bloco sobre bancos de serviço.

```bash
set -eu
umask 077
# Definir previamente SRC (backup V47 autorizado) e WORK (diretório privado novo).
: "${SRC:?Informe a copia offline autorizada}"
: "${WORK:?Informe diretorio privado novo}"
test -f "$SRC"
mkdir -m 700 "$WORK"
DST="$WORK/candidata-v48.sqlite"
test ! -e "$DST"
git rev-parse HEAD > "$WORK/revisao.txt"
node --version > "$WORK/node.txt"
sha256sum "$SRC" > "$WORK/origem-antes.sha256"
node server/compact-phones-copy.ts --separate-history "$SRC" > "$WORK/previa.json"
# INTERROMPER aqui para revisar a prévia e confirmar autorização da transformação.
```

A prévia deve indicar mode=preview_only, targetVersion=48 e contagens coerentes. eligible + preserved = total. civilRegularizations e withoutCanonicalKey são contagens próprias, não parcelas disjuntas do total. A presença de contatos preservados não implica defeito: podem constituir evidência histórica, titularidade encerrada, ausência de chave ou casos que exigem revisão. Não corrigir registros automaticamente com base em contagens.

Após confirmar a etapa e manter as mesmas variáveis:

```bash
node server/compact-phones-copy.ts --separate-history "$SRC" "$DST" > "$WORK/transformacao.json"
node scripts/verify-v19-copy.ts "$SRC" "$DST" > "$WORK/preservacao.json"
sha256sum -c "$WORK/origem-antes.sha256" > "$WORK/origem-conferida.txt"
```

Exigir mode=copy_only, verified=true, version=48, compacted=eligible da prévia e regularized=civilRegularizations. A prova independente deve indicar beforeVersion=47, afterVersion=48, integrity=true, foreignKeys=true e as mesmas contagens de transformação. Qualquer divergência impede aceite. O comando de transformação já remove o destino que ele criou quando sua própria prova falha; se a prova adicional falhar, não utilizar o destino. Não apagar a origem.

## 3. Inventário cadastral

Executar a ferramenta existente em modo somente leitura em ambas as cópias, sem solicitar arquivo de relatório privado:

```bash
node server/inventory-customer-copy.ts "$SRC" > "$WORK/inventario-v47.json" || {
  rc=$?; test "$rc" -eq 2 || exit "$rc";
}
node server/inventory-customer-copy.ts "$DST" > "$WORK/inventario-v48.json" || {
  rc=$?; test "$rc" -eq 2 || exit "$rc";
}
```

Código 0: sem pendências identificadas pelo inventário. Código 2: requer análise de pendências; não equivale a sucesso de aceite. Outro código: interromper. Comparar duplicidades, chaves divergentes/ausentes, titularidade, contatos incompletos, conflitos de canal, revisões de números e referências. Não exigir zero para categorias históricas legítimas; exigir explicação e tratamento aprovado para cada categoria de conflito que possa afetar a identidade atual ou o envio. Não usar ferramentas de escrita legada sobre V48. Se houver necessidade de normalização residual, propor ensaio próprio sobre outra cópia V47, mantendo a fonte original; não misturar essa alteração à prova de preservação da V48.

## 4. Desempenho e uso funcional

Medir em ambiente isolado equivalente, com as mesmas duas cópias e a mesma revisão do código, sem chamadas externas e sem alteração dos dados.
- Registrar quantidade de contatos, tamanho lógico/arquivo, duração da transformação e verificação.
- Amostra determinística local de chaves cadastrais existentes, incluindo números regulares, regularizações históricas, buscas sem resultado e contatos legados. Não exportar chaves ou resultados individualizados.
- Exercitar CustomerRepository.phoneMatches, CustomerRepository.search e AtendimentoRepository.matchingIds em ambas as estruturas; comparar resultados por IDs localmente e divulgar apenas contagens de divergências. Casos intencionalmente excluídos devem ser classificados, não ocultados.
- Medir consultas exatas e fragmentos separadamente, aquecimento, pelo menos cinco rodadas alternadas, amostra e ordem idênticas. Registrar mediana e p95 por classe, plano de consulta e condições de cache. Não comparar apenas SQL simplificado com o aplicativo completo.
- Usar outra cópia de trabalho para testar abertura/reabertura e operações de escrita; preservar DST como evidência imutável. Conferir busca, cadastro, reutilização de contato, referências e visualização de histórico, envio exclusivamente sintético, ausência de autorização pelo número histórico e comportamento de duplicidades. Não disparar integração externa.
- Não existe limite quantitativo de regressão aprovado neste documento. Divergência funcional, perda de índice esperada ou regressão relevante exige investigação; direção aprova a tolerância de desempenho a partir de medidas verificáveis, antes de homologar.

## 5. Registro e decisão

| Evidência | Condição de aceite |
|---|---|
| CI da revisão exata | Backend, inicialização/containers e Chromium V48 aprovados |
| Origem | Cópia autorizada, versão confirmada, hash inalterado |
| Transformação e prova | V47→V48, contagens concordantes, integridade e relações preservadas |
| Inventários | Sem novas inconsistências; conflitos residuais classificados e tratados conforme autorização |
| Funcional | Sem divergências não explicadas nos contratos cadastrais e comerciais |
| Desempenho | Medições reais comparáveis e decisão explícita sobre eventuais regressões |
| Reversão | Backup original preservado; recuperação por restauração de backup compatível, nunca downgrade de V48 |
| Aprovação | Registro de decisão específico antes de HML, merge ou implantação |

Uma aprovação de desenvolvimento ou de cópia não é autorização de homologação nem de produção. Não há números medidos da base real neste documento. O roteiro não foi executado; depende de acesso autorizado, base compatível e revisão aprovada.
