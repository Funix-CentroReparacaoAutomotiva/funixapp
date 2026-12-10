export type PaintCandidate={brand:string;model:string;year:number;code:string;names:string[];finishes:string[];alerts:string[];status:string;sources:string[]}
export type PaintLookup={status:'unconfigured'|'vehicle-incomplete'|'ready';datasetVersion?:string;candidates:PaintCandidate[]}
export type PaintIdentification={code:string;name:string;finish:string;source:'manual'|'library';datasetVersion?:string;candidate?:PaintCandidate}
export type PaintEvent={id:number;experienceId:string;vehicleId:string;status:'identified'|'pending'|'not-applicable';identification:PaintIdentification|null;operator:string;happenedAt:string;afterInspection:boolean;notes:string}
export type VehiclePaint={vehicleId:string|null;vehicleRevision:number|null;current:PaintEvent|null;history:PaintEvent[];inspectionStatus:'not-started'|'in-progress'|'completed';editable:boolean}
