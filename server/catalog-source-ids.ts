// Historical source identifiers retained for installed catalog rows.
export const DOCUMENT = '2zsjI-nqWr'
export const TABLES = {
 services:'grid-lhdFxol6x-', dimensions:'grid-7521QzZOVd', dimensionNames:'grid-QPCC_JhRKv',
 diagnoses:'grid-2ANpptuaKz', tables:'grid-dhmr5kCC1Y', rules:'grid-jbcn6tXMjk',
 colors:'grid-ksc0WkVv-w', risks:'grid-lvdM6zQqUO', capacity:'grid-g-gfi7A7oZ',
 relations:'grid-p-wZJbfjUD', stageDimensions:'grid-toMTm0uCpd', stages:'grid-T_l0vKA1mg',
 app:'grid-tAiT_ivHai', energy:'grid-M08uQO9NFg', diagnosisServices:'grid-bfhEBGqPTC',
} as const
export function sourceId(table:string,row:string){return `coda:${DOCUMENT}:${table}:${row}`}
