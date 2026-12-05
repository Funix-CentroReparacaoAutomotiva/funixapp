"""Restricted diagnostic: extract only public certificates offline, then check CRLs.
No signing, issuance, OCSP, persistent secret storage, or fiscal network access.
"""
import base64, datetime as dt, ipaddress, json, os, re, resource, runpy, socket, subprocess, sys
from pathlib import Path
from urllib.parse import urlsplit
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID
BASE=Path(__file__).resolve().parent
P=runpy.run_path(str(BASE/'nfse-linux-offline-proof.py'))
require=P['require']
LIMIT=1024*1024
CRL_LIMIT=32*LIMIT

def extract(data,roots):
    require(set(data)=={'expectedCnpj','p12','password'} and P['valid_cnpj'](data['expectedCnpj']),'INPUT')
    key,cert,extra=P['load_p12'](base64.b64decode(data['p12'],validate=True),base64.b64decode(data['password'],validate=True),data['expectedCnpj'])
    P['verify_path'](cert,extra,roots)
    # No private key leaves this process.
    require(len(extra)<=12,'CHAIN_SIZE')
    return {'leaf':P['pem'](cert).decode(),'extra':[P['pem'](c).decode() for c in extra]}

def verify_crls(cert,extra,roots,crls):
    fds=[]
    def mem(data):
        fd=os.memfd_create('public-validation',os.MFD_CLOEXEC)
        fds.append(fd)
        with os.fdopen(os.dup(fd),'wb') as f:f.write(data)
        os.lseek(fd,0,os.SEEK_SET)
        return '/proc/self/fd/'+str(fd)
    try:
        args=['/usr/bin/openssl','verify','-no-CAfile','-no-CApath','-no-CAstore','-auth_level','2','-purpose','sslclient','-crl_check_all','-trusted',mem(b''.join(P['pem'](c) for c in roots)),'-CRLfile',mem(b''.join(c.public_bytes(serialization.Encoding.PEM) for c in crls))]
        if extra:args+=['-untrusted',mem(b''.join(P['pem'](c) for c in extra))]
        args.append(mem(P['pem'](cert)))
        q=subprocess.run(args,pass_fds=tuple(fds),capture_output=True,timeout=15)
        if q.returncode==0:return 'CRL_VERIFIED'
        # Only a verified OpenSSL certificate-revoked error is reported as revoked.
        if re.search(rb'error 23 at [0-9]+ depth lookup: certificate revoked',q.stderr):return 'CERT_REVOKED'
        return 'CRL_INCONCLUSIVE'
    finally:
        for fd in fds:os.close(fd)

def urls(cert):
    try: points=cert.extensions.get_extension_for_class(x509.CRLDistributionPoints).value
    except x509.ExtensionNotFound:return []
    return [n.value for p in points for n in (p.full_name or []) if isinstance(n,x509.UniformResourceIdentifier)]

def download(url):
    # Signed CRLs may be served over HTTP. Never follow redirects or reach private IPs.
    u=urlsplit(url)
    require(u.scheme in ('http','https') and u.hostname and not u.username and not u.password and not u.fragment and u.port in (None,80 if u.scheme=='http' else 443) and re.fullmatch(r'[A-Za-z0-9.-]+',u.hostname) and len(url)<=2048 and not any(ord(c)<33 for c in url),'CRL_URL')
    port=u.port or (443 if u.scheme=='https' else 80)
    ips=sorted({x[4][0] for x in socket.getaddrinfo(u.hostname,port,socket.AF_INET,socket.SOCK_STREAM)})
    require(ips and all(ipaddress.ip_address(i).is_global and not ipaddress.ip_address(i).is_multicast for i in ips),'CRL_PUBLIC_ADDRESS')
    r=subprocess.run(['/usr/bin/curl','-q','--silent','--show-error','--fail','--noproxy','*','--proto','=http,https','--connect-timeout','5','--max-time','12','--max-filesize',str(CRL_LIMIT),'--resolve',f'{u.hostname}:{port}:{ips[0]}','--',url],capture_output=True,timeout=15,env={'PATH':'/usr/bin:/bin','HOME':'/nonexistent'})
    require(r.returncode==0 and 0<len(r.stdout)<=CRL_LIMIT,'CRL_DOWNLOAD')
    try:return x509.load_der_x509_crl(r.stdout)
    except ValueError:return x509.load_pem_x509_crl(r.stdout)

def collect_chain_crls(data,roots):
    require(set(data)=={'leaf','extra'} and isinstance(data['extra'],list) and len(data['extra'])<=12,'PUBLIC_INPUT')
    cert=x509.load_pem_x509_certificate(data['leaf'].encode())
    extra=[x509.load_pem_x509_certificate(c.encode()) for c in data['extra']]
    P['verify_path'](cert,extra,roots)
    pins={P['fingerprint'](c) for c in roots}
    # Do not fetch URLs from unused or untrusted additional certificates.
    pool={P['fingerprint'](c):c for c in extra+roots}
    chain=[cert]
    while P['fingerprint'](chain[-1]) not in pins:
        require(len(chain)<12,'CHAIN_SIZE')
        candidates=[]
        for c in pool.values():
            if any(P['fingerprint'](c)==P['fingerprint'](v) for v in chain):continue
            try:chain[-1].verify_directly_issued_by(c);candidates.append(c)
            except Exception:continue
        require(len(candidates)==1,'CHAIN_AMBIGUOUS')
        chain.append(candidates[0])
    P['verify_path'](cert,chain[1:-1],[chain[-1]])
    addresses=list(dict.fromkeys(u for c in chain[:-1] for u in urls(c)))
    require(0<len(addresses)<=12,'CRL_DISTRIBUTION_POINTS')
    crls=[]
    for url in addresses:
        try:crls.append(download(url))
        except Exception:continue
    require(crls,'CRL_UNAVAILABLE')
    return cert,chain[1:-1],chain[-1],crls

def online(data,roots):
    # Preserve the original diagnostic's revoked/inconclusive distinction.
    cert,extra,root,crls=collect_chain_crls(data,roots)
    return verify_crls(cert,extra,[root],crls)

def self_test():
    now=dt.datetime.now(dt.timezone.utc)
    rk=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    lk=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    rn=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'Synthetic CA')])
    ln=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'Synthetic leaf')])
    def build(n,k):
        return x509.CertificateBuilder().subject_name(n).issuer_name(rn).public_key(k.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-dt.timedelta(days=3)).not_valid_after(now+dt.timedelta(days=3))
    root=build(rn,rk).add_extension(x509.BasicConstraints(ca=True,path_length=0),True).add_extension(x509.KeyUsage(False,False,False,False,False,True,True,False,False),True).sign(rk,hashes.SHA256())
    leaf=build(ln,lk).add_extension(x509.BasicConstraints(ca=False,path_length=None),True).sign(rk,hashes.SHA256())
    def crl(revoked=False,expired=False,wrong=False):
        c=x509.CertificateRevocationListBuilder().issuer_name(rn).last_update(now-dt.timedelta(days=2)).next_update(now+dt.timedelta(days=-1 if expired else 1))
        if revoked:c=c.add_revoked_certificate(x509.RevokedCertificateBuilder().serial_number(leaf.serial_number).revocation_date(now-dt.timedelta(days=1)).build())
        return c.sign(lk if wrong else rk,hashes.SHA256())
    require(verify_crls(leaf,[],[root],[crl()])=='CRL_VERIFIED','TEST_VALID')
    require(verify_crls(leaf,[],[root],[crl(revoked=True)])=='CERT_REVOKED','TEST_REVOKED')
    for c in (crl(expired=True),crl(wrong=True)):
        require(verify_crls(leaf,[],[root],[c])=='CRL_INCONCLUSIVE','TEST_REJECT')
    print('SYNTHETIC_CRL_OK; VALID=1; REVOKED=1; INVALID=2')

def main():
    require(os.getuid()!=0,'UNPRIVILEGED_REQUIRED')
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    require(len(sys.argv)==2,'USAGE')
    if sys.argv[1]=='--self-test':self_test();return
    roots=P['read_roots'](BASE/'roots')
    raw=sys.stdin.buffer.read(2*LIMIT+16384)
    require(len(raw)<2*LIMIT+16384,'INPUT_SIZE')
    data=json.loads(raw)
    if sys.argv[1]=='--extract-public':print(json.dumps(extract(data,roots)));return
    require(sys.argv[1]=='--check-public','USAGE')
    print(online(data,roots))
if __name__=='__main__':
    try:main()
    except Exception:
        print('CRL_INCONCLUSIVE')
        sys.exit(1)
