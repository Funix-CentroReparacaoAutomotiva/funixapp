import { existsSync, readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { financialDefaults } from '../shared/financial-defaults.ts'
import { backupDatabase } from '../server/database.ts'
import { CURATION_STAMP, knownCurationStamp } from '../server/curation.ts'
import { clusterName, clusterById, sourceStageCluster } from '../server/stage-presentation.ts'
import { Q } from '../server/exact.ts'

const read = file => JSON.parse(readFileSync(new URL('../config/' + file, import.meta.url), 'utf8'))
const target = read('pricing-2027-candidate.json')
const reference = read('pricing-2027-reference.json')
const normal = name => name.normalize('NFD').replace(/[\u0300-\u036f()\s.-]/g, '').toLowerCase()
const requireThat = (condition, reason) => { if (!condition) throw Error(reason) }

// Match the technical and operational identities separately. Never infer by position or by price.
function checkMatrix(config, rows) {
  requireThat(rows.length === 69 && new Set(rows.map(r => r.serviceId)).size === 24 &&
    new Set(rows.map(r => r.dimensionId)).size === 69, 'Catálogo incompleto ou duplicado')
  requireThat(reference.blob === target.source.pricingBlob && reference.rows.length === 69, 'Matriz incompatível')
  for (const r of rows) {
    const expected = reference.rows.filter(x => r.serviceCode === x.serviceCode && r.dimensionCode === x.dimensionCode)
    requireThat(expected.length === 1 && r.priceR1 === expected[0].R1, 'Referência R1 divergente')
    const s = config.services.find(x => x.serviceId === r.serviceId)
    const d = s.dimensions.find(x => x.dimensionId === r.dimensionId)
    for (const risk of ['R0','R1','R2','R3']) {
      const factor = config.risks.find(x => x.name === risk).factor
      const price = Q.from(s.base).mul(Q.from(d.fd)).mul(Q.from(s.riskFactorEnabled ? factor : '1')).ceilUnit()
      requireThat(price.cmp(Q.from(String(expected[0][risk]))) === 0, 'Preço divergente ' + [r.serviceCode,r.dimensionCode,risk].join('/'))
    }
  }
}

function validStages(stages) {
  const text = (x,max=100) => typeof x === 'string' && x.trim() && x.length <= max
  const known = (obj,keys) => Object.keys(obj).every(k => keys.includes(k))
  return Array.isArray(stages) && stages.length > 0 && stages.every(t => {
    if (!t || !known(t,['id','name','dimension','baseEnergy','dimensionEnergy','presentation']) ||
        !text(t.id) || !text(t.name,250) || !text(t.dimension,250) ||
        typeof t.baseEnergy !== 'string' || typeof t.dimensionEnergy !== 'string') return false
    Q.from(t.baseEnergy)
    Q.from(t.dimensionEnergy)
    const p = t.presentation
    if (p === undefined) return true
    if (!p || !known(p,['stageId','stageDimensionId','clusterId','cluster','order'])) return false
    return [p.stageId,p.stageDimensionId,p.clusterId].every(x => x === null || text(x)) &&
      (p.order === null || (Number.isSafeInteger(p.order) && p.order >= 0)) &&
      (p.cluster === null || (clusterName(p.cluster) && (!p.clusterId || clusterById(p.clusterId) === p.cluster) &&
        (!sourceStageCluster(p.stageId) || sourceStageCluster(p.stageId) === p.cluster)))
  }) && new Set(stages.map(t => t.id)).size === stages.length
}

function plan(db, technical = []) {
  const current = db.prepare('SELECT revision,data FROM pricing_configuration WHERE id=1').get()
  const config = JSON.parse(current.data)
  const items = db.prepare("SELECT * FROM catalog_items WHERE kind IN ('servico','dimensao')").all()
  const issues = [], rows = [], additions = [], retire = []
  const flags = new Set()
  const stamp = config.commercialCuration
  if (stamp && !knownCurationStamp(stamp))
    issues.push('Curadoria comercial desconhecida')
  if (stamp) config.commercialCuration = CURATION_STAMP
  const pending = new Set(technical)
  for (const [key,field] of [['risk','risks'],['color','colors'],['sale','tables']]) {
    for (const [name,value] of Object.entries(target.factors[key])) {
      const matches = config[field].filter(o => o.name === name)
      if (matches.length !== 1) issues.push(field + ': ausente ou ambíguo ' + name)
      else matches[0].factor = String(value)
    }
  }
  config.defaults = {...financialDefaults(config),mrPercent:'30'}
  for (const r of target.rows) {
    const label = r.serviceCode + '/' + r.dimensionCode
    const service = items.find(x => x.kind === 'servico' && x.id === r.serviceId)
    const entries = config.services.filter(x => x.serviceId === r.serviceId)
    if (!service?.active || entries.length !== 1) {
      issues.push(label + ': serviço/configuração ausente, inativo ou duplicado')
      continue
    }
    const s = entries[0]
    if (s.colorFactorEnabled === null && r.priceR1) flags.add(r.serviceCode + ': FC pendente')
    s.base = r.base
    s.riskFactorEnabled = r.riskFactorEnabled
    if (r.serviceCode === 'descontaminacao') s.billable = true
    const dims = items.filter(x => x.kind === 'dimensao' && x.service_id === r.serviceId)
    const matches = dims.filter(x => normal(x.name) === normal(r.dimensionName))
    let item = r.dimensionId ? dims.find(x => x.id === r.dimensionId) : matches[0]
    if (matches.some(x => x.id !== item?.id) || (r.dimensionId && !item) || (item && !item.active)) {
      issues.push(label + ': dimensão histórica ausente, inativa ou ambígua')
      continue
    }
    if (!item) {
      item = {id:'funix:2027:' + r.serviceCode + ':' + r.dimensionCode,name:r.dimensionName,service_id:r.serviceId}
      additions.push(item)
    }
    const details = s.dimensions.filter(d => d.dimensionId === item.id)
    if (details.length > 1) {
      issues.push(label + ': configuração duplicada')
      continue
    }
    const d = details[0] ?? {dimensionId:item.id,stages:[]}
    if (!details.length) s.dimensions.push(d)
    d.fd = r.fd
    const supplied = technical.find(x => x.serviceId === r.serviceId && x.dimensionId === item.id)
    if (supplied) {
      pending.delete(supplied)
      if (!d.stages.length) d.stages = supplied.stages
      else if (JSON.stringify(d.stages) !== JSON.stringify(supplied.stages)) issues.push(label + ': divergência de etapas existentes')
    }
    if (!validStages(d.stages)) {
      issues.push(label + ': etapas ou energia pendentes para ' + item.id)
    }
    if (config.specialPrices.some(p => p.serviceId === r.serviceId && p.dimensionId === item.id)) {
      issues.push(label + ': preço especial exige conciliação')
    }
    rows.push({...r,dimensionId:item.id})
  }
  issues.push(...flags)
  if (pending.size) issues.push('Vínculos técnicos desconhecidos ou duplicados')
  for (const x of items.filter(x => x.active)) {
    if (target.retiredServices.includes(x.id) || target.retiredServices.includes(x.service_id) ||
        target.retiredDimensions.includes(x.id)) retire.push(x)
    else if (!rows.some(r => r.serviceId === x.id || r.dimensionId === x.id)) issues.push('Cadastro ativo não reconciliado: ' + x.id)
  }
  if (!issues.length) checkMatrix(config, rows)
  return {current,config,rows,issues,additions,retire}
}

function write(db, p) {
  const now = new Date().toISOString()
  const insert = db.prepare("INSERT INTO catalog_items(id,kind,name,status,source,service_id,created_at,updated_at) VALUES (?,'dimensao',?,'validado','operador',?,?,?)")
  const disable = db.prepare('UPDATE catalog_items SET active=0,revision=revision+1,updated_at=? WHERE id=?')
  const history = db.prepare('INSERT INTO catalog_history(item_id,revision,changed_at,data) VALUES(?,?,?,?)')
  for (const item of p.additions) insert.run(item.id,item.name,item.service_id,now,now)
  for (const item of p.retire) disable.run(now,item.id)
  for (const item of [...p.additions,...p.retire]) {
    const row = db.prepare('SELECT * FROM catalog_items WHERE id=?').get(item.id)
    history.run(item.id,row.revision,now,JSON.stringify(row))
  }
  const result = db.prepare('UPDATE pricing_configuration SET data=?,revision=revision+1,updated_at=? WHERE id=1 AND revision=?')
    .run(JSON.stringify(p.config),now,p.current.revision)
  requireThat(result.changes === 1, 'Conflito de revisão')
  const after = plan(db)
  requireThat(!after.issues.length && !after.retire.length && !after.additions.length &&
    JSON.stringify(after.config) === after.current.data, 'Validação após escrita falhou')
}

export async function reconcile(path, {backup,technical=[]} = {}) {
  requireThat(path && existsSync(path), 'Informe FUNIX_DATABASE_PATH existente de homologação.')
  const db = new DatabaseSync(path,{readOnly:!backup})
  try {
    db.exec(backup ? 'BEGIN IMMEDIATE' : 'BEGIN')
    const p = plan(db,technical)
    const changed = Boolean(p.retire.length || p.additions.length || p.current.data !== JSON.stringify(p.config))
    const applied = Boolean(backup && changed && !p.issues.length)
    if (applied) {
      // A second read connection copies the same committed state under our writer lock.
      const reader = new DatabaseSync(path,{readOnly:true})
      try { await backupDatabase(reader,backup) } finally { reader.close() }
      const copy = new DatabaseSync(backup,{readOnly:true})
      try {
        requireThat(copy.prepare('PRAGMA quick_check').get().quick_check === 'ok' &&
          copy.prepare('SELECT data FROM pricing_configuration WHERE id=1').get().data === p.current.data,
          'Backup não conferido')
      } finally { copy.close() }
      write(db,p)
    }
    db.exec('COMMIT')
    return {revision:p.current.revision + Number(applied),applied,changed,issues:p.issues,
      matched:p.rows.length-p.additions.length,additions:p.additions,retire:p.retire.map(x=>x.id),rows:p.rows}
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  } finally { db.close() }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const args = process.argv.slice(2)
  requireThat(!args.length || (args.length === 2 && args[0] === '--apply-hml' && args[1]),
    'Auditoria sem argumentos ou --apply-hml <novo-arquivo-de-backup>')
  const file = process.env.FUNIX_PRICING_STAGES
  const technical = file ? JSON.parse(readFileSync(file,'utf8')) : []
  const result = await reconcile(process.env.FUNIX_DATABASE_PATH,{backup:args[1],technical})
  console.log(JSON.stringify(result,null,2))
  if (result.issues.length) process.exitCode = 2
}
