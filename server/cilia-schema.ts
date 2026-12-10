import type {DatabaseSync} from 'node:sqlite'

// Additive Cilia storage. No domain imports and no implicit startup upgrade.
export function createCiliaDictionarySchema(db:DatabaseSync){
 db.exec(`CREATE TABLE cilia_dictionary_events (
   sequence INTEGER PRIMARY KEY AUTOINCREMENT,
   signature TEXT NOT NULL CHECK(length(signature)=64),
   format TEXT NOT NULL CHECK(format IN ('xml','pdf')),
   steering TEXT NOT NULL CHECK(steering IN ('left','right')),
   kind TEXT NOT NULL CHECK(kind IN ('T','RI','R','P')),
   piece_id TEXT NOT NULL, piece_revision INTEGER NOT NULL CHECK(piece_revision>0),
   service_id TEXT NOT NULL, service_revision INTEGER NOT NULL CHECK(service_revision>0),
   action TEXT NOT NULL CHECK(action IN ('remember','revoke')),
   recorded_at TEXT NOT NULL
 );
 CREATE INDEX cilia_dictionary_signature ON cilia_dictionary_events(signature,sequence DESC);
 CREATE TRIGGER cilia_dictionary_immutable_update BEFORE UPDATE ON cilia_dictionary_events BEGIN SELECT RAISE(ABORT,'Cilia dictionary events are immutable'); END;
 CREATE TRIGGER cilia_dictionary_immutable_delete BEFORE DELETE ON cilia_dictionary_events BEGIN SELECT RAISE(ABORT,'Cilia dictionary events are immutable'); END;`)
}
// Never creates or repairs schema on an HTTP request.
export function hasCiliaDictionarySchema(db:DatabaseSync):boolean{
 const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name IN ('cilia_dictionary_events','cilia_dictionary_signature','cilia_dictionary_immutable_update','cilia_dictionary_immutable_delete')").all()
 return [['table','cilia_dictionary_events'],['index','cilia_dictionary_signature'],['trigger','cilia_dictionary_immutable_update'],['trigger','cilia_dictionary_immutable_delete']].every(([type,name])=>objects.some(o=>o.type===type&&o.name===name))
}

export function createCiliaImportSchema(db:DatabaseSync){
 db.exec(`CREATE TABLE cilia_import_receipts (
 id TEXT PRIMARY KEY, atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE RESTRICT,
 scenario_id TEXT NOT NULL UNIQUE, scenario_name TEXT NOT NULL,
 format TEXT NOT NULL CHECK(format IN ('xml','pdf')), evidence_sha TEXT NOT NULL UNIQUE CHECK(length(evidence_sha)=64),
 identity_sha TEXT UNIQUE CHECK(identity_sha IS NULL OR length(identity_sha)=64), request_sha TEXT NOT NULL CHECK(length(request_sha)=64),
 scope TEXT NOT NULL CHECK(scope IN ('complete','reviewed-partial')), created_at TEXT NOT NULL,
 original_total TEXT NOT NULL, service_count INTEGER NOT NULL, component_count INTEGER NOT NULL, excluded_count INTEGER NOT NULL,
 audit_json TEXT NOT NULL CHECK(json_valid(audit_json))
 );
 CREATE INDEX cilia_import_attendance ON cilia_import_receipts(atendimento_id,created_at);
 CREATE TRIGGER cilia_import_immutable_update BEFORE UPDATE ON cilia_import_receipts BEGIN SELECT RAISE(ABORT,'Cilia import receipts are immutable'); END;
 CREATE TRIGGER cilia_import_immutable_delete BEFORE DELETE ON cilia_import_receipts BEGIN SELECT RAISE(ABORT,'Cilia import receipts are immutable'); END;`)
}
export function hasCiliaImportSchema(db:DatabaseSync):boolean{
 const objects=db.prepare("SELECT type,name FROM sqlite_schema WHERE name IN ('cilia_import_receipts','cilia_import_attendance','cilia_import_immutable_update','cilia_import_immutable_delete')").all()
 return [['table','cilia_import_receipts'],['index','cilia_import_attendance'],['trigger','cilia_import_immutable_update'],['trigger','cilia_import_immutable_delete']].every(([type,name])=>objects.some(o=>o.type===type&&o.name===name))
}


export function assertCiliaV53Lineage(db:DatabaseSync){
 if(!hasCiliaDictionarySchema(db)||!hasCiliaImportSchema(db))throw Error('V53: linhagem Cilia incompleta.')
 const columns=(table:string)=>db.prepare("SELECT name FROM pragma_table_info(?) ORDER BY cid").all(table).map(c=>c.name).join(',')
 if(columns('cilia_dictionary_events')!=='sequence,signature,format,steering,kind,piece_id,piece_revision,service_id,service_revision,action,recorded_at'||
    columns('cilia_import_receipts')!=='id,atendimento_id,scenario_id,scenario_name,format,evidence_sha,identity_sha,request_sha,scope,created_at,original_total,service_count,component_count,excluded_count,audit_json')
  throw Error('V53: colunas Cilia incompatíveis.')
 const foreign=db.prepare('PRAGMA foreign_key_list(cilia_import_receipts)').all()
 if(foreign.length!==1||foreign[0]?.table!=='atendimentos'||foreign[0]?.from!=='atendimento_id'||foreign[0]?.to!=='id'||foreign[0]?.on_delete!=='RESTRICT')throw Error('V53: referência de Atendimento incompatível.')
}
export function applyCiliaV53(db:DatabaseSync){
 if(!db.isTransaction||db.prepare('PRAGMA foreign_keys').get()?.foreign_keys!==1)throw Error('V53: exige transação e chaves estrangeiras ativas.')
 if(Number(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v)!==52)throw Error('V53: prepare primeiro a base V52.')
 if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name LIKE 'cilia_%' LIMIT 1").get())throw Error('V53: objetos Cilia preexistentes; reconcilie a origem antes de migrar.')
 createCiliaDictionarySchema(db);createCiliaImportSchema(db)
 assertCiliaV53Lineage(db)
 if(db.prepare('PRAGMA foreign_key_check').all().length||!db.prepare('PRAGMA integrity_check').all().every(r=>r.integrity_check==='ok'))throw Error('V53: falha de integridade.')
}
