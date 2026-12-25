#!/usr/bin/env python3
"""Authenticated read-only HTML acceptance for Marine Aqua prompt settings."""
import http.cookiejar
from html.parser import HTMLParser
import os
import ssl
import urllib.parse
import urllib.request

from marineaqua_qa_dns import install_dns_fallback
install_dns_fallback(("admin.marine-aqua.vn",))
ORIGIN = "https://admin.marine-aqua.vn"
ADMIN = ORIGIN + "/wp-admin/admin.php?page=esc-ai-admin-models"
def approved(url):
    p = urllib.parse.urlsplit(url)
    return p.scheme == "https" and p.hostname == "admin.marine-aqua.vn" and p.port in (None,443) and not p.username and not p.password
class SameOriginRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        if not approved(newurl): raise RuntimeError("Rejected external authentication redirect")
        return super().redirect_request(request, fp, code, msg, headers, newurl)
cookies = http.cookiejar.CookieJar()
opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=ssl.create_default_context()),
    urllib.request.HTTPCookieProcessor(cookies), SameOriginRedirect)
def request(url, data=None):
    if not approved(url): raise RuntimeError("Rejected wrong target")
    req = urllib.request.Request(url,data=data,headers={"User-Agent":"Marine-Aqua-Admin-QA/1.0","Cache-Control":"no-cache"})
    with opener.open(req,timeout=25) as res:
        if not approved(res.url) or res.status != 200: raise RuntimeError("Unexpected response")
        return res.url,res.read(4000000).decode("utf-8",errors="replace")
class LoginForm(HTMLParser):
    def __init__(self):
        super().__init__(); self.inside=False; self.action=None; self.hidden={};self.challenge=False
    def handle_starttag(self,tag,attrs):
        d=dict(attrs)
        if tag=="form" and d.get("id")=="loginform":
            self.inside=True;self.action=d.get("action")
        if self.inside and tag=="input":
            ident=(d.get("id","")+" "+d.get("name","")).lower()
            if d.get("type")=="number" or any(x in ident for x in ("captcha","math","otp","totp","2fa")):
                self.challenge=True
            if d.get("type")=="hidden" and d.get("name") and d.get("value") is not None:
                self.hidden[d["name"]]=d["value"]
    def handle_endtag(self,tag):
        if tag=="form": self.inside=False

url,html=request(ORIGIN+"/wp-login.php")
parser=LoginForm();parser.feed(html)
if not parser.action or parser.challenge: raise RuntimeError("Login form unavailable or owner authentication challenge; no bypass")
action=urllib.parse.urljoin(url,parser.action)
if not approved(action) or urllib.parse.urlsplit(action).path!="/wp-login.php": raise RuntimeError("Unexpected login target")
payload=parser.hidden.copy()
payload.update({"log":os.environ["WP_ADMIN_USERNAME"],"pwd":os.environ["WP_ADMIN_PASSWORD"],
    "wp-submit":"Log In","redirect_to":ADMIN,"testcookie":"1"})
url,html=request(action,urllib.parse.urlencode(payload).encode("utf-8"))
if not urllib.parse.urlsplit(url).path.startswith("/wp-admin/") or not any(c.name.startswith("wordpress_logged_in_") for c in cookies):
    raise RuntimeError("WordPress authenticated redirect/cookie not verified")
print("PASS: authenticated same-origin WordPress admin session; no credentials or cookies logged")
class SettingsPage(HTMLParser):
    def __init__(self):
        super().__init__();self.fields={};self.labels={};self.active=None;self.label=None;self.select_count=0;self.text=[]
    def handle_starttag(self,tag,attrs):
        d=dict(attrs)
        if tag=="textarea" and d.get("id") in ("marine-prompt-planner","marine-prompt-synthesis"):
            i=d["id"];self.fields[i]={"attrs":d,"content":""};self.active=i
        if tag=="label" and d.get("for") in ("marine-prompt-planner","marine-prompt-synthesis"):
            self.label=d["for"];self.labels[self.label]=""
        if tag=="div" and "marine-llm-list" in (d.get("class") or "").split():self.select_count+=1
    def handle_endtag(self,tag):
        if tag=="textarea":self.active=None
        if tag=="label":self.label=None
    def handle_data(self,data):
        if self.active:self.fields[self.active]["content"]+=data
        if self.label:self.labels[self.label]+=data
        self.text.append(data)
def verify():
    url,html=request(ADMIN)
    p=urllib.parse.urlsplit(url)
    if p.path!="/wp-admin/admin.php" or urllib.parse.parse_qs(p.query).get("page")!=["esc-ai-admin-models"]:
        raise RuntimeError("wrong authenticated admin page")
    dom=SettingsPage();dom.feed(html)
    for i,name,label in (("marine-prompt-planner","planner","Tiếp nhận (Planner)"),("marine-prompt-synthesis","synthesis","Phản hồi")):
        field=dom.fields.get(i)
        if not field or field["attrs"].get("name")!=name or "readonly" in field["attrs"] or "disabled" in field["attrs"]:
            raise RuntimeError("Missing editable field: "+i)
        if dom.labels.get(i,"").strip()!=label: raise RuntimeError("Wrong label: "+i)
        if not field["content"].strip(): raise RuntimeError("Effective prompt is blank: "+i)
        print("PASS: "+label+" visibly populated, editable, "+str(len(field["content"]))+" chars")
    if "Xóa nội dung một ô rồi lưu để khôi phục prompt mặc định của riêng ô đó" not in "".join(dom.text):
        raise RuntimeError("Missing reset guidance")
    print("PASS: independent reset guidance visible")
    return tuple(dom.fields[i]["content"] for i in ("marine-prompt-planner","marine-prompt-synthesis"))
first=verify()
second=verify()
if first!=second:raise RuntimeError("Prompt values changed between read-only requests")
print("PASS: authenticated reload preserved both values; no CMS writes, no LLM calls")
