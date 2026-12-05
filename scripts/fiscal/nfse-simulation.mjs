// Offline orchestration contract, strictly synthetic; no HTTP or real fiscal states.
import { simulationIdentity } from './nfse-reservation.mjs';
const pending = () => ({ kind:'reconciliation_required', simulated:true });
const completed = result => ({ kind:result.kind, simulated:true });
function inspect(ledger, requestId, gateway) {
  if (gateway?.mode !== 'simulation') throw new Error('SIMULATED_GATEWAY_REQUIRED');
  const row = ledger.get(requestId);
  const identity = simulationIdentity(row);
  return { row, identity, outcome:ledger.getSimulationOutcome(requestId) };
}
async function accept(ledger, requestId, operation) {
  try {
    const result = await operation();
    if (!result) return pending();
    return completed(ledger.recordSimulationOutcome(requestId,result));
  } catch {
    // Neither a transport failure nor a persistence failure permits a resend.
    return pending();
  }
}
export async function dispatchSimulation(ledger, requestId, gateway) {
  const {row, identity, outcome} = inspect(ledger,requestId,gateway);
  if (outcome) return completed(outcome);
  if (row.state !== 'reserved') return pending();
  try { ledger.claimDispatch(requestId); }
  catch (error) {
    if (error.message !== 'DISPATCH_NOT_AVAILABLE') throw error;
    return pending();
  }
  // Reservation is committed before the callback. Never call dispatch twice.
  return accept(ledger,requestId,()=>gateway.dispatch(identity,row.draft_xml));
}
export async function reconcileSimulation(ledger, requestId, gateway) {
  const {row, identity, outcome} = inspect(ledger,requestId,gateway);
  if (outcome) return completed(outcome);
  if (row.state !== 'reconciliation_required') throw new Error('DISPATCH_NOT_CLAIMED');
  return accept(ledger,requestId,()=>gateway.lookup(identity));
}
