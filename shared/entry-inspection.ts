export type EntryInspectionStatus='not-started'|'in-progress'|'completed'
export interface EntryInspectionEvent {
 revision:number
 action:'start'|'complete'
 operator:string
 happenedAt:string
 notes:string
 budgetDecisions:{budgetId:string;state:'authorized'|'executed'|'rejected'}[]
}
export interface EntryInspection {
 experienceId:string
 revision:number
 status:EntryInspectionStatus
 history:EntryInspectionEvent[]
 pendingBudgetCount:number
}
