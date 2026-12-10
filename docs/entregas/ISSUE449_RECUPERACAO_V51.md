# Issue #449 — Recuperação de telefones V51/V52

Base V51 4f1608993bf471e6844f71ddeb2298dfe38087da. Base da primeira entrega de desenvolvimento (#450).

A V49 produtiva exigiu evidência cadastral adicional; o recuperador histórico consulta colunas removidas. O novo planejador aceita explicitamente V51 e V52, sem migração; V52 valida a linhagem física e usa exclusivamente owner_entity_id, identifica PN/LID, titular, inbound, conflitos, histórico de titularidade e vínculos. Nunca cria pessoa, contato, Atendimento, alias ou associação.

## Ensaio privado

Confirme a revisão instalada e o schema por acesso de leitura autorizado. Use uma cópia consistente e recente do schema instalado (V51 ou V52), protegida e isolada de integrações. V37, V48 e HML podem fornecer evidências históricas. Preserve a origem e mantenha plano, aprovação e cópias fora do Git.

```sh
node server/rehearse-v51-contact-phones.ts origem.sqlite --plan plano-privado.json
node server/rehearse-v51-contact-phones.ts origem.sqlite nova-copia.sqlite aprovacao-privada.json
```

O digest inclui o schema real. Aprovações V51 e V52 não são intercambiáveis. O plano privado contém telefones e IDs de candidatos: nunca enviar a logs, GitHub ou chat. O arquivo de aprovação contém `{"digest":"<sha256 do plano>","contactIds":[],"atendimentoIds":[]}`. Preencha apenas IDs revisados das categorias aplicáveis. Cruze os recibos, a titularidade e a lista dos 27 casos adiados antes de aprovar Contatos. O ensaio cria um destino novo, revalida o digest e os casos aprovados dentro de uma única transação e informa os totais antes e depois. Regere a prévia após o ensaio. Reenviar uma aprovação antiga falha sem escrever alterações. Uma aprovação nova com listas vazias aplica zero alterações.

- **Contato sem telefone.** `candidate` e `send_review` exigem o PN exato, vínculo tipado e evidência local validada. O marcador `channelVerificationRequired` exige verificação atual do canal antes do envio, inclusive no caminho legado. Holds e vínculos revogados ficam em revisão.
- **Projeção principal.** `restore_principal_entity` e `restore_contact_order` exigem entidade e contato determináveis pelas referências existentes. As escolhas explícitas e a ordem já existente têm precedência.
- **Revisão.** Entidades sem contato ativo, lacunas tipadas, conflitos, casos de titularidade, canal ou evidência insuficiente ficam pendentes. Compare os IDs e períodos nas fontes históricas autorizadas. Havendo prova inequívoca, prepare a correção pelos serviços de domínio com aprovação própria. Nome, fragmento de número ou conversa isolada não comprovam titularidade.

## Corte após autorização específica

1. Ensaie a restauração do backup e valide amostras, FKs, integridade, escolhas, histórico, bloqueio de envio e hashes de documentos congelados.
2. Em janela de manutenção, suspenda escritores e ingestão, obtenha um backup consistente e gere nova prévia da revisão e do schema instalados. Diferença no plano exige nova aprovação. Execute o mesmo ensaio para um arquivo candidato no mesmo volume.
3. Valide o candidato e, após autorização de corte, faça a troca com o serviço parado. Preserve o banco anterior integralmente. Valide leitura de cadastro, projeções e documentos antes de liberar escritores. Se falhar nessa janela, restaure o arquivo anterior com o serviço parado. Após reabrir escritas, reconcilie entradas novas antes de qualquer retorno a uma cópia anterior.
4. Se a origem for V51, qualquer evolução para V52 tem aprovação própria. Se já for V52, não rebaixar nem restaurar V51; ensaiar diretamente na cópia V52.
