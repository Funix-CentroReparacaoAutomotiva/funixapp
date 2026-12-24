import type {DeliveryPlan, WorkshopPhase} from './erp.ts'

export type DeadlineTone = 'on' | 'risk' | 'overdue' | 'unknown'
export type BoardPhase = {id:WorkshopPhase; label:string; tone:string}
export type BoardDay = {day:string; closed:boolean}
export type BoardActivity = {phase:WorkshopPhase; observed:boolean}
export type BoardCell = {day:string; activities:BoardActivity[]}
export type BoardVehicle = {
  id:string; model:string; plate:string; due:string|null; deadline:DeadlineTone;
  paused:boolean; released:boolean; departed:boolean; cells:BoardCell[];
}
export type VisualBoard = {today:string; generatedAt:string; days:BoardDay[]; phases:BoardPhase[]; vehicles:BoardVehicle[]}

export const addBoardDay = (day:string,n:number) => new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10)
export const boardWeekday = (day:string) => new Date(day+'T00:00:00Z').getUTCDay()
export const boardWindow = (today:string,holidays:ReadonlySet<string>):BoardDay[] =>
  Array.from({length:7},(_,i)=>addBoardDay(today,i-1)).map(day=>({day,closed:[0,6].includes(boardWeekday(day))||holidays.has(day)}))

export function boardDeadline(input:{today:string;due:string|null;departedDay:string|null;released:boolean;paused:boolean;plan:DeliveryPlan}):DeadlineTone {
  const {today,due,departedDay,released,paused,plan}=input
  if(!due)return 'unknown'
  if(departedDay)return departedDay>due?'overdue':'on'
  if(today>due)return 'overdue'
  if(paused||plan.reason==='interval')return 'risk'
  if(released)return 'on'
  if(plan.reason||!plan.phases.length)return 'unknown'
  // This is absence of known deviation, not a validated capacity forecast.
  return plan.phases.some(stage=>stage.due>due)?'risk':'on'
}

// The board groups deadlines by day, including manual deadlines with local time.
// Repeated deadlines share the day; no invented hourly starts or completions.
export function boardPlannedCells(plan:DeliveryPlan|null,days:BoardDay[]):BoardCell[] {
  const cells=days.map(({day})=>({day,activities:[] as BoardActivity[]}))
  if(!plan||plan.reason)return cells
  if(plan.manual){
    for(const stage of plan.phases)cells.find(cell=>cell.day===stage.due)?.activities.push({phase:stage.phase,observed:false})
    return cells
  }
  if(!plan.start)return cells
  let previous:string|null=null
  for(const stage of plan.phases){
    if(['scheduled','finished','departed'].includes(stage.phase))continue
    const start=previous===stage.due?stage.due:previous?addBoardDay(previous,1):plan.start
    for(let i=0;i<days.length;i++){
      const {day,closed}=days[i]!
      if(!closed&&day>=start&&day<=stage.due)cells[i]!.activities.push({phase:stage.phase,observed:false})
    }
    previous=stage.due
  }
  return cells
}
export function observeBoardPhase(cells:BoardCell[],day:string,phase:WorkshopPhase){
  if(phase==='finished'||phase==='scheduled')return
  const cell=cells.find(item=>item.day===day)
  if(!cell)return
  const activity=cell.activities.find(item=>item.phase===phase)
  if(activity)activity.observed=true
  else cell.activities.unshift({phase,observed:true})
}
