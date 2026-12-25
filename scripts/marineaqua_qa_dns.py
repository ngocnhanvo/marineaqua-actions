"""Bounded DNS fallback for read-only Marine Aqua health checks."""
import ipaddress
import json
import socket
import subprocess
import urllib.parse

MARINE_HOSTS = frozenset(("admin.marine-aqua.vn", "marine-aqua.vn"))
def install_dns_fallback(hosts=MARINE_HOSTS):
    allowed=frozenset(hosts)
    if not allowed or not allowed<=MARINE_HOSTS:
        raise ValueError("Invalid QA origin")
    original=socket.getaddrinfo
    cache={}
    def resolve(host,port,*args,**kwargs):
        try:
            return original(host,port,*args,**kwargs)
        except socket.gaierror:
            if host not in allowed:raise
            if host not in cache:
                # Official public resolver endpoint; verify its HTTPS certificate.
                # Only its DNS answer is consumed. The actual connection still
                # uses the approved hostname for HTTPS SNI/certificate validation.
                url="https://dns.google/resolve?"+urllib.parse.urlencode({"name":host,"type":"A"})
                raw=subprocess.run(["curl","--fail","--silent","--show-error","--connect-timeout","5","--max-time","10",
                    "--resolve","dns.google:443:8.8.8.8",url],capture_output=True,check=True,timeout=12).stdout
                data=json.loads(raw)
                if data.get("Status")!=0:raise RuntimeError("Public DNS fallback did not resolve approved origin")
                ips=[]
                for record in data.get("Answer",[]):
                    if record.get("type")!=1:continue
                    addr=ipaddress.ip_address(record.get("data",""))
                    if addr.version==4 and addr.is_global:ips.append(str(addr))
                if not ips:raise RuntimeError("Public DNS fallback returned no public IPv4 address")
                cache[host]=ips
                print("QA_DNS_FALLBACK resolved approved origin via verified resolver",flush=True)
            results=[]
            for ip in cache[host]:
                results.extend(original(ip,port,*args,**kwargs))
            return results
    socket.getaddrinfo=resolve
