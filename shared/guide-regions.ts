// Map codes from map-navigation.json. These are inspection prompts, never repair prescriptions.
const door = ['plano','vinco','dobradiças']
const light = ['lente','carcaça','suportes']
const bumper = ['corpo','guias','fixações']
const fender = ['plano','arco','fixações']
export const guideRegions = new Map<string,string[]>([
  ['para_choque_dianteiro',bumper], ['para_choque_traseiro',bumper],
  ['farol__motorista',light], ['farol__passageiro',light],
  ['porta_dianteira__motorista',door], ['porta_dianteira__passageiro',door],
  ['porta_traseira__motorista',door], ['porta_traseira__passageiro',door],
  ['para_lama_dianteiro__motorista',fender], ['para_lama_dianteiro__passageiro',fender],
  ['capo',['plano','vinco','dobradiças']], ['teto_chapa',['plano','bordas','fixações']]
])
export type Effort = {serviceId:string; dimensionId:string; raw:number; limited:number; standard:number}
export type Sizing = {version:string; digest:string; results:Effort[]}

// Selection hints common to both sides of the vehicle. No service selection here.
function registerRegions(names:string, zones:string[], paired=false) {
  for(const name of names.split(' ')){
    for(const side of paired?['__motorista','__passageiro']:[''])guideRegions.set(name+side,zones)
  }
}
registerRegions('tampa_porta_malas',door)
registerRegions('lateral_traseira',['plano','arco','junções'],true)
registerRegions('farol_milha lanterna_re lanterna_traseira',light,true)
registerRegions('lanterna_central luz_placa',light)
registerRegions('retrovisor',['base','capa','espelho'],true)
registerRegions('macaneta_dianteira macaneta_traseira',['base','alavanca','fixações'],true)
registerRegions('grade_inferior grade_lateral moldura_farol_milha friso_porta_dianteira friso_porta_traseira moldura_porta_dianteira moldura_porta_traseira spoiler_lateral para_barro_dianteiro para_barro_traseiro',bumper,true)
registerRegions('grade_dianteira grade_inferior_central spoiler_dianteiro spoiler_traseiro defletor_inferior_dianteiro defletor_inferior_traseiro aerofolio moldura_porta_malas',bumper)
