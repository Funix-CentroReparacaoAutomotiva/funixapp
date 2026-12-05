import {describeAiOperation, pilotCapability} from './ai-contracts.ts'
import {protectedRoutineWrites} from './ai-delegation.ts'
import {protectedCommercialReads, registryReads} from '../shared/ai-commercial-contract.ts'

const protectedReply = (name:string,environment:'hml'|'production') =>
  registryReads.some(op=>op===name) || protectedRoutineWrites.includes(name) || environment==='production' &&
  (Object.hasOwn(protectedCommercialReads,name) || name.startsWith('conversas.'))

export function describeAiInventory(
  environment:'hml'|'production',
  directOperations:readonly string[],
  batchOperations:readonly string[],
  isWrite:(name:string)=>boolean,
  documents:unknown,
  delegated=false,
) {
  const direct=new Set(directOperations), batch=new Set(batchOperations)
  const capabilities=[...new Set([...direct,...batch])].map(name=>{
    const info=describeAiOperation(name,delegated)
    const args='arguments' in info?info.arguments:undefined
    const argumentsKnown=args!==undefined
    const mode=isWrite(name)||batch.has(name)?'write':'read'
    return {
      name,mode,...info,
      arguments:args??{},
      schemaStatus:pilotCapability(name)?'typed':argumentsKnown?'fields':'unavailable',
      access:{
        environment,direct:direct.has(name),batch:batch.has(name),
        delegated:delegated&&direct.has(name),
        batchRequiresConfirmation:batch.has(name),
        protectedResponse:protectedReply(name,environment),
      },
      requiresIdempotencyKey:mode==='write'&&direct.has(name),
    }
  })
  return {version:1,environment,delegated,capabilities,documents}
}
