import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {readFileSync,existsSync} from 'node:fs'
import {test} from 'node:test'

// Experimental audit only. No contents or values are printed; the candidate
// locations are a review index, not proof of a SQL dependency or its absence.
test('V52 source inventory enumerates owner-column and catalog consumers in the complete checkout',()=>{
  const tracked=execFileSync('git',['ls-files','-z'],{encoding:'utf8',maxBuffer:20*1024*1024}).split('\0').filter(Boolean)
  const paths=tracked.filter(p=>/\.(?:ts|tsx|js|jsx|mjs|cjs|sql|py|sh|ps1|ya?ml|json|html|toml|ini|conf)$/i.test(p))
  assert.ok(paths.includes('server/customers.ts')&&paths.includes('server/customer-catalog.ts'))
  const candidates:Record<string,{legacy:number[];canonical:number[];catalog:number[]}>={}
  let scanned=0
  for(const path of paths){
    // A sparse or incomplete checkout must not be reported as complete.
    assert.ok(existsSync(path),'Missing tracked source: '+path)
    const rows=readFileSync(path,'utf8').split(/\r?\n/)
    const legacy:number[]=[],canonical:number[]=[],catalog:number[]=[]
    rows.forEach((line,i)=>{
      if(/\bentity_id\b/i.test(line))legacy.push(i+1)
      if(/\bowner_entity_id\b/i.test(line))canonical.push(i+1)
      if(/\b(?:customerCatalog|contactCatalog|contactChannelCatalog|contactOwnerColumn|customer_catalog|customer_channel_contacts|contact_channel_identity)\b/i.test(line))catalog.push(i+1)
    })
    scanned++
    if(legacy.length||canonical.length||catalog.length)candidates[path]={legacy,canonical,catalog}
  }
  assert.ok(candidates['server/customer-catalog.ts']?.canonical.length)
  assert.ok(candidates['server/customers.ts']?.catalog.length)
  console.log('V52_SOURCE_INVENTORY_SUMMARY '+JSON.stringify({tracked:tracked.length,scanned,candidateFiles:Object.keys(candidates).length}))
  for(const [path,locations] of Object.entries(candidates))console.log('V52_SOURCE_INVENTORY '+JSON.stringify({path,...locations}))
})
