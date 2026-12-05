"""Interactive local administrator wrapper for the fixed offline Linux proof.
The A1 remains encrypted in root-only tmpfs. Password and P12 reach only
the dedicated offline child via stdin; never log input, XML or private material.
"""
import base64
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import stat
import subprocess
import sys
import warnings

STAGING = Path('/run/funix-fiscal-hml')
CODE = Path('/opt/funix-fiscal-offline')
SIGNER = CODE / 'nfse-linux-revocation.py'
LIMIT = 1024 * 1024

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def directory(p, mode=None):
    s = p.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == 0 and not (s.st_mode & 0o022), 'UNSAFE_DIRECTORY')
    if mode is not None:
        require(stat.S_IMODE(s.st_mode) == mode, 'UNSAFE_DIRECTORY')

def read_p12():
    fd = os.open(STAGING/'certificado.p12', os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s = os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid == 0 and s.st_nlink == 1 and stat.S_IMODE(s.st_mode)==0o600 and 0<s.st_size<=LIMIT,'P12_MODE')
        with os.fdopen(os.dup(fd),'rb') as f:
            blob=f.read(LIMIT+1)
        require(len(blob)==s.st_size,'P12_SIZE')
        return blob
    finally:
        os.close(fd)

def main():
    require(os.geteuid()==0 and sys.stdin.isatty() and sys.stderr.isatty(),'TERMINAL_SSH_REQUIRED')
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    os.umask(0o077)
    for p in (Path('/'),Path('/run'),Path('/opt'),CODE,CODE/'vendor',CODE/'xsd',CODE/'roots'):
        directory(p)
    directory(STAGING,0o700)
    require(subprocess.check_output(['/usr/bin/findmnt','-n','-o','FSTYPE','-T',str(STAGING)],text=True).strip()=='tmpfs','NOT_TMPFS')
    require(len(Path('/proc/swaps').read_text().splitlines())==1,'SWAP_ACTIVE')
    require(SIGNER.is_file() and not SIGNER.is_symlink() and SIGNER.stat().st_uid==0 and not SIGNER.stat().st_mode&0o022,'CODE_MODE')
    import pwd
    u=pwd.getpwnam('funix-fiscal-hml')
    require(u.pw_uid==994 and u.pw_gid==984 and u.pw_shell=='/usr/sbin/nologin','ACCOUNT_CHANGED')
    cnpj=input('CNPJ da FUNIX (somente numeros): ').strip()
    require(re.fullmatch(r'[0-9]{14}',cnpj),'CNPJ_FORMAT')
    print('Verificacao de revogacao: extrai somente certificados publicos em processo sem rede e consulta as listas da autoridade certificadora. Nao assina nem emite nota.')
    require(input('Para autorizar este ensaio com o A1, digite VERIFICAR CERTIFICADO: ')=='VERIFICAR CERTIFICADO','CANCELADO')
    with warnings.catch_warnings():
        warnings.simplefilter('error',getpass.GetPassWarning)
        password=getpass.getpass('Senha do certificado A1 (nao aparece na tela): ')
    require(password and '\0' not in password and len(password.encode())<=4096,'PASSWORD_FORMAT')
    blob=read_p12()
    # Paths and interpreter flags only. Password and encrypted P12 are piped to stdin.
    data=json.dumps({'expectedCnpj':cnpj,'p12':base64.b64encode(blob).decode('ascii'),'password':base64.b64encode(password.encode()).decode('ascii')}).encode()
    del blob,password,cnpj
    boot="import sys,runpy;sys.path.insert(0,'/opt/funix-fiscal-offline/vendor');sys.argv=['/opt/funix-fiscal-offline/nfse-linux-revocation.py','--extract-public'];runpy.run_path(sys.argv[0],run_name='__main__')"
    args=['/usr/bin/unshare','--net','--fork','--kill-child','/usr/bin/setpriv','--reuid=994','--regid=984','--clear-groups','--no-new-privs','/usr/bin/python3','-I','-B','-c',boot]
    try:
        result=subprocess.run(args,input=data,cwd=CODE,env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent','LANG':'C.UTF-8'},stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=35)
    finally:
        del data
    try:
        out=json.loads(result.stdout)
        require(result.returncode==0 and set(out)=={'leaf','extra'} and isinstance(out['leaf'],str) and isinstance(out['extra'],list) and all(isinstance(v,str) for v in out['extra']),'PUBLIC_EXTRACTION_FAILED')
        require(all(v.startswith('-----BEGIN CERTIFICATE-----') and 'PRIVATE KEY' not in v for v in [out['leaf']]+out['extra']),'PUBLIC_EXTRACTION_FAILED')
    except Exception:
        raise ValueError('PUBLIC_EXTRACTION_FAILED') from None
    # Second process sees public certificates only; no P12 or password is passed.
    online=boot.replace('--extract-public','--check-public')
    args=['/usr/bin/setpriv','--reuid=994','--regid=984','--clear-groups','--no-new-privs','/usr/bin/python3','-I','-B','-c',online]
    checked=subprocess.run(args,input=json.dumps(out).encode(),cwd=CODE,env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent','LANG':'C.UTF-8'},stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=180)
    value=checked.stdout.strip()
    if checked.returncode==0 and value==b'CRL_VERIFIED':
        print('RESULTADO: REVOGACAO_OK; LCR_CADEIA=OK; EMISSAO=NAO')
        return 0
    if checked.returncode==0 and value==b'CERT_REVOKED':
        print('RESULTADO: CERTIFICADO_REVOGADO; EMISSAO=NAO')
        return 1
    print('RESULTADO: REVOGACAO_INCONCLUSIVA; EMISSAO=NAO')
    return 1

if __name__=='__main__':
    try:
        sys.exit(main())
    except (Exception,KeyboardInterrupt) as exc:
        safe={'TERMINAL_SSH_REQUIRED','UNSAFE_DIRECTORY','NOT_TMPFS','SWAP_ACTIVE','P12_MODE','P12_SIZE','CODE_MODE','ACCOUNT_CHANGED','CNPJ_FORMAT','CANCELADO','PASSWORD_FORMAT','PUBLIC_EXTRACTION_FAILED'}
        reason=str(exc) if isinstance(exc,ValueError) and str(exc) in safe else 'EXECUCAO_INTERROMPIDA'
        print('RESULTADO: REVOGACAO_INCONCLUSIVA; MOTIVO='+reason+'; EMISSAO=NAO')
        sys.exit(1)
