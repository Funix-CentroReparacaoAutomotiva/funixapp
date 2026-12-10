# Cilia — reintegração do dicionário (etapa de desenvolvimento)

Base da PR #460: ERP V52, sem reaproveitar migrações V37/V38 antigas. O dicionário recuperado registra somente assinaturas de equivalências peça/serviço, revisões de catálogo e eventos imutáveis de confirmação/revogação. Não registra PDF, texto bruto, placa, identidade do documento, preço, dimensão ou quantidade. Confirmação não equivale a autorização para emissão.

## Limites deste incremento

O DDL é executado exclusivamente em fixtures descartáveis; não está registrado em migrations.ts, não é chamado pelo startup, não há rota de gravação e não foi ativado na HML. A Central permanece em simulação sem dicionário persistente. O teste abre V52, prepara o schema isolado, verifica invariantes, reabre o arquivo, verifica equivalência, conflito de revisão, revogação, integridade e chaves estrangeiras.

## Próximo incremento

Após revisão da main e coordenação com #458, reservar migração posterior à última versão registrada (V53 apenas se ainda livre), preparar cópia explícita preservando V52, guardar recibo e linhagem verificáveis e testar startup compatível sem avanço automático de banco. Não renumerar V37–V52. Não copiar dados antigos de HML sem inventário e autorização.

Na Central: selecionar contexto de direção quando necessário, exibir sugestões reaproveitadas, permitir confirmação explícita do DE/PARA individual e invalidar revisão quando catálogo/dicionário mudar. A memorização de dimensão será uma entrega separada: não reutilizar preço ou tempo como equivalência técnica confirmada. Qualquer criação de cenário deve usar os contratos de Atendimento e guardas da base vigente, com replay idempotente e sem emitir documento automaticamente.
