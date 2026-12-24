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
