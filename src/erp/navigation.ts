export const modules = [
  { id: 'vendas', label: 'Vendas', icon: 'vendas', links: [
    ['/vendas/desempenho', 'Desempenho'], ['/vendas/funil', 'Funil'],
    ['/vendas/acompanhamento', 'Acompanhamento'], ['/vendas/validacao-cilia', 'Validação Cilia'], ['/conversas', 'Conversas'],
  ] },
  { id: 'oficina', label: 'Oficina', icon: 'oficina', links: [
    ['/oficina/patio', 'Pátio'], ['/oficina/planejamento', 'Planejamento'],
  ] },
  { id: 'estoque', label: 'Estoque', icon: 'estoque', links: [
    ['/estoque/insumos', 'Insumos'], ['/estoque/tintas', 'Tintas'], ['/estoque/movimentacoes', 'Movimentações'], ['/estoque/componentes', 'Componentes'],
  ] },
  { id: 'financeiro', label: 'Financeiro', icon: 'financeiro', links: [
    ['/financeiro/contas-a-receber', 'A receber'], ['/financeiro/contas-a-pagar', 'A pagar'], ['/financeiro/fluxo-de-caixa', 'Fluxo de caixa'],
  ] },
  { id: 'biblioteca', label: 'Biblioteca', icon: 'biblioteca', links: [['/biblioteca/historico', 'Histórico']] },
  { id: 'gestao', label: 'Gestão', icon: 'gestao', links: [
    ['/gestao/gestao-a-vista', 'Gestão à Vista'], ['/gestao/configuracoes', 'Configurações'], ['/gestao/sac', 'SAC'], ['/atualizacoes', 'Atualizações'],
  ] },
] as const

export type Workspace = typeof modules[number]
const extraPages = new Set(['/inicio', '/tarefas/painel', '/tarefas/catalogo'])
const legacyPages = new Map([
  ['/funil', '/vendas/funil'],
  ['/operacao', '/oficina/patio'],
  ['/financeiro', '/financeiro/contas-a-receber'],
  ['/configuracoes', '/gestao/configuracoes'],
])
export const selectedPage = (path: string) => legacyPages.get(path) ?? path

export const workshopExperienceId = (path: string) => /^\/oficina\/experiencias\/([a-zA-Z0-9-]{1,100})$/.exec(path)?.[1] ?? null
export const salesExperienceId = (path:string) => /^\/vendas\/experiencias\/([a-zA-Z0-9-]{1,100})$/.exec(path)?.[1] ?? null
export const salesExperiencePath = (id:string) => '/vendas/experiencias/'+encodeURIComponent(id)
export const workshopExperiencePath = (id: string) => '/oficina/experiencias/' + encodeURIComponent(id)

export function workspaceFor(path: string) {
  if (salesExperienceId(path)) return modules.find(module => module.id === 'vendas')
  if (workshopExperienceId(path)) return modules.find(module => module.id === 'oficina')
  return modules.find(module => module.links.some(([href]) => href === selectedPage(path)))
}

export function erpRoute(path: string) {
  const [, area, view = ''] = path.split('/')
  if (salesExperienceId(path)) return { area: 'vendas', view: 'experiencia' }
  if (workshopExperienceId(path)) return { area: 'oficina', view: 'experiencia' }
  if (extraPages.has(path) || (view && workspaceFor(path) && !legacyPages.has(path))) return { area, view }
  return null
}

const storageKey = 'funix-workspace-pages'
type WorkspaceMemory = { active?: Workspace['id']; pages?: Partial<Record<Workspace['id'], string>> }

function readMemory(): WorkspaceMemory {
  try {
    return JSON.parse(localStorage.getItem(storageKey) ?? 'null') ?? {}
  } catch { return {} }
}

export function rememberPage(path: string) {
  if (workshopExperienceId(path)||salesExperienceId(path)) return
  const module = workspaceFor(path)
  if (!module) return
  try {
    const memory = readMemory()
    localStorage.setItem(storageKey, JSON.stringify({
      active: module.id,
      pages: { ...memory.pages, [module.id]: selectedPage(path) },
    }))
  } catch { /* Storage can be disabled by the browser. */ }
}

export function preferredPage(module?: Workspace) {
  const memory = readMemory()
  const target = module ?? modules.find(item => item.id === memory.active) ?? modules[0]
  const saved = memory.pages?.[target.id]
  return target.links.find(([path]) => path === saved)?.[0] ?? target.links[0][0]
}
