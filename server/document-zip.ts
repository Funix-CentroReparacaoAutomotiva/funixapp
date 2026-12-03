import {crc32} from 'node:zlib'

export type ArchivedFile = {name:string; bytes:Buffer}

/** ZIP32 storage. The caller bounds the size and provides relative, unique names. */
export function documentZip(files: ArchivedFile[]) {
  const entries:Buffer[]=[]
  const directory:Buffer[]=[]
  let offset=0
  let directorySize=0
  for (const file of files) {
    const name=Buffer.from(file.name)
    const local=Buffer.alloc(30)
    const central=Buffer.alloc(46)
    const checksum=crc32(file.bytes)
    local.writeUInt32LE(0x04034b50,0)
    local.writeUInt16LE(20,4)
    local.writeUInt16LE(0x800,6)
    local.writeUInt16LE(0x21,12) // ZIP minimum date. Actual document dates are in the manifest.
    local.writeUInt32LE(checksum,14)
    local.writeUInt32LE(file.bytes.length,18)
    local.writeUInt32LE(file.bytes.length,22)
    local.writeUInt16LE(name.length,26)
    central.writeUInt32LE(0x02014b50,0)
    central.writeUInt16LE(20,4)
    local.copy(central,6,4,28)
    central.writeUInt32LE(offset,42)
    entries.push(local,name,file.bytes)
    directory.push(central,name)
    offset+=local.length+name.length+file.bytes.length
    directorySize+=central.length+name.length
  }
  const end=Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50,0)
  end.writeUInt16LE(files.length,8)
  end.writeUInt16LE(files.length,10)
  end.writeUInt32LE(directorySize,12)
  end.writeUInt32LE(offset,16)
  return Buffer.concat([...entries,...directory,end])
}
