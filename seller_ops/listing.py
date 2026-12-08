"""Dependency-free OpenAPI client and local state for lightweight listings.

Only customer supplied product JSON and images are accepted.  This module
never invents commercial data and never includes credentials in its results.
"""

import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import sqlite3
import time
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

BASE = "https://openapi-api.alibaba.com/rest"
AUTH = "https://openapi-auth.alibaba.com/oauth/authorize"
MAX_IMAGE = 5 * 1024 * 1024


class ListingError(Exception):
    def __init__(self, code, message, retryable=False, ambiguous=False):
        self.code, self.retryable, self.ambiguous = code, retryable, ambiguous
        super().__init__(message)


def sign(api_path, parameters, app_secret):
    """Return Alibaba's uppercase HMAC-SHA256 signature."""
    material = api_path + "".join(
        str(k) + str(parameters[k]) for k in sorted(parameters)
        if parameters[k] is not None and str(parameters[k]) != ""
    )
    return hmac.new(app_secret.encode(), material.encode(), hashlib.sha256).hexdigest().upper()


class HTTP:
    """Single replaceable HTTP boundary (tests patch ``request``)."""
    def request(self, method, url, body=None, headers=None, timeout=30):
        request = Request(url, data=body, headers=headers or {}, method=method)
        try:
            with urlopen(request, timeout=timeout) as response:
                return response.status, response.read()
        except TimeoutError as error:
            raise ListingError("ambiguous", "OpenAPI response unknown; verify with product get/list", True, True) from error


class Listing:
    def __init__(self, company_directory, http=None):
        self.root = Path(company_directory) / "listing"
        self.http = http or HTTP()

    @property
    def secret_file(self): return self.root / ".credentials.json"
    @property
    def config_file(self): return self.root / "config.json"
    @property
    def db_file(self): return self.root / "listing.db"

    def _mkdir(self):
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        for name in ("inbox", "uploaded", "failed", "schema-cache"):
            (self.root / name).mkdir(exist_ok=True)

    def _read(self, path, default=None):
        try: return json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError: return {} if default is None else default

    def _write(self, path, value, secret=False):
        self._mkdir()
        temporary = path.with_name(path.name + ".tmp")
        temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        if secret: os.chmod(temporary, 0o600)
        temporary.replace(path)
        if secret: os.chmod(path, 0o600)

    @contextmanager
    def _db(self):
        self._mkdir()
        cx = sqlite3.connect(self.db_file)
        cx.row_factory = sqlite3.Row
        cx.executescript("""
        CREATE TABLE IF NOT EXISTS products(product_key TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'new',product_id TEXT,title TEXT,error TEXT,updated_at TEXT);
        CREATE TABLE IF NOT EXISTS images(product_key TEXT,position INTEGER,file_name TEXT,sha256 TEXT,photobank_url TEXT,PRIMARY KEY(product_key,position));
        CREATE TABLE IF NOT EXISTS uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,product_key TEXT,idempotency_key TEXT UNIQUE,status TEXT,product_id TEXT,created_at TEXT);
        CREATE TABLE IF NOT EXISTS api_calls(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT,status TEXT,duration_ms INTEGER,request_hash TEXT,called_at TEXT);
        """)
        try:
            with cx:
                yield cx
        finally:
            cx.close()

    def init(self, product_key=None):
        self._mkdir()
        with self._db(): pass
        example = {
            "category_id": "CUSTOMER_CATEGORY_ID", "language": "en",
            "title": "CUSTOMER_SUPPLIED_TITLE", "keywords": ["CUSTOMER_KEYWORD"],
            "attributes": {"FIELD_ID": "CUSTOMER_VALUE"},
            "price_tiers": [{"min_quantity": 1, "unit_price": "CUSTOMER_PRICE"}],
            "moq": 1, "unit": "piece", "skus": [],
            "description": "CUSTOMER_SUPPLIED_DESCRIPTION", "images": ["01.jpg"]
        }
        schema = {"required": ["category_id", "language", "title", "attributes", "price_tiers", "moq", "unit", "description", "images"], "note": "All values must be supplied by the customer or an upstream step; no price, MOQ, lead-time, or content is inferred."}
        self._write(self.root / "product.schema.json", schema)
        self._write(self.root / "product.example.json", example)
        if product_key:
            folder = self._product_folder(product_key, "inbox", create=True)
            (folder / "images").mkdir(exist_ok=True)
            if not (folder / "product.json").exists(): self._write(folder / "product.json", example)
        return {"directory": str(self.root), "database": str(self.db_file), "product_key": product_key}

    @staticmethod
    def _safe_key(key):
        if not isinstance(key, str) or not key or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for c in key):
            raise ListingError("invalid_product_key", "product_key must contain only letters, digits, _ or -")
        return key

    def _product_folder(self, key, area="inbox", create=False):
        key = self._safe_key(key); folder = self.root / area / key
        if create: folder.mkdir(parents=True, exist_ok=True)
        return folder

    def connect(self, app_key, app_secret, redirect_uri, code=None):
        if str(app_key).startswith("pending:") or str(app_secret).startswith("pending:"):
            raise ListingError("pending_credentials", "pending credentials are placeholders")
        if not app_key or not app_secret or not redirect_uri:
            raise ListingError("credentials_required", "app_key, app_secret and redirect_uri are required")
        old = self._read(self.secret_file)
        credential = {**old, "app_key": str(app_key), "app_secret": str(app_secret), "redirect_uri": str(redirect_uri)}
        state = secrets.token_urlsafe(24)
        credential["oauth_state"] = state
        self._write(self.secret_file, credential, secret=True)
        result = {"app_key_suffix": str(app_key)[-4:], "authorization_url": AUTH + "?" + urlencode({"response_type":"code", "client_id":app_key, "redirect_uri":redirect_uri, "state":state}), "connected": False}
        if code:
            token = self._token("/auth/token/create", {"code": code, "redirect_uri": redirect_uri}, credential)
            credential.update(self._normalize_token(token)); self._write(self.secret_file, credential, secret=True)
            result["connected"] = True
        return result

    def _normalize_token(self, value):
        access = value.get("access_token") or value.get("accessToken")
        refresh = value.get("refresh_token") or value.get("refreshToken")
        expires = int(value.get("expires_in") or value.get("expiresIn") or 0)
        if not access: raise ListingError("token_invalid", "token response did not include access_token")
        return {"access_token": access, "refresh_token": refresh, "expires_at": int(time.time()) + expires}

    def _token(self, path, form, credential):
        return self._call(path, form, credential, token_api=True)

    def _credentials(self, refresh=True):
        value = self._read(self.secret_file)
        if not value.get("app_key"): raise ListingError("not_connected", "run listing connect first")
        if refresh and value.get("refresh_token") and int(value.get("expires_at", 0)) <= int(time.time()) + 300:
            token = self._token("/auth/token/refresh", {"refresh_token": value["refresh_token"]}, value)
            value.update(self._normalize_token(token)); self._write(self.secret_file, value, secret=True)
        return value

    def _audit(self, path, status, started, request_hash):
        try:
            with self._db() as cx: cx.execute("INSERT INTO api_calls(path,status,duration_ms,request_hash,called_at) VALUES(?,?,?,?,?)", (path, str(status), int((time.monotonic()-started)*1000), request_hash, datetime.now(timezone.utc).isoformat()))
        except sqlite3.Error: pass

    def _call(self, path, form=None, credential=None, token_api=False, multipart=None):
        credential = credential or self._credentials()
        common = {"app_key": credential["app_key"], "timestamp": str(int(time.time()*1000)), "sign_method":"sha256", "simplify":"true"}
        if not token_api: common["access_token"] = credential.get("access_token", "")
        common["sign"] = sign(path, common, credential["app_secret"])
        safe_hash = hashlib.sha256(json.dumps(form or {}, sort_keys=True, default=str).encode()).hexdigest()
        headers = {}; body = None
        if multipart is not None:
            boundary = "----sellerops" + secrets.token_hex(12); chunks=[]
            for key, value, filename, content_type in multipart:
                chunks += [("--"+boundary+"\r\n").encode(), (f'Content-Disposition: form-data; name="{key}"' + (f'; filename="{filename}"' if filename else '') + "\r\n").encode(), (f"Content-Type: {content_type}\r\n\r\n").encode(), value if isinstance(value, bytes) else str(value).encode(), b"\r\n"]
            body=b"".join(chunks)+("--"+boundary+"--\r\n").encode(); headers["Content-Type"]="multipart/form-data; boundary="+boundary
        elif form:
            body=urlencode(form).encode(); headers["Content-Type"]="application/x-www-form-urlencoded"
        started=time.monotonic()
        try:
            status, raw = self.http.request("POST", BASE + path + "?" + urlencode(common), body, headers)
            self._audit(path, status, started, safe_hash)
            data=json.loads(raw.decode()) if isinstance(raw, bytes) else raw
            if status >= 400 or (isinstance(data, dict) and (data.get("error") or data.get("error_code"))):
                raise ListingError("api_error", "OpenAPI rejected the request")
            return data.get("result", data) if isinstance(data, dict) else data
        except ListingError:
            self._audit(path, "ambiguous", started, safe_hash); raise

    def status(self):
        try: credential=self._credentials()
        except ListingError:
            return {"app_present": self.secret_file.exists(), "token_valid": False, "expiring_soon": False, "seller_identified": False, "probe_ok": False}
        expires=int(credential.get("expires_at", 0)); probe=self._call("/icbu/product/photobank/group/list", {})
        seller = probe.get("seller_id") or probe.get("sellerId") if isinstance(probe, dict) else None
        return {"app_present": True, "token_valid": expires > int(time.time()), "expiring_soon": expires <= int(time.time())+600, "seller_identified": bool(seller), "seller_id": seller, "probe_ok": True}

    def shipping(self, shipping_template_id=None):
        templates=self._call("/alibaba/icbu/product/list/shipping/templates", {})
        if isinstance(templates, dict): templates=templates.get("templates") or templates.get("list") or []
        def has_ems(item): return "EMS" in json.dumps(item, ensure_ascii=False).upper()
        eligible=[x for x in templates if has_ems(x)]
        if not templates or not eligible: raise ListingError("shipping_not_ready", "셀러센터에서 물류 템플릿(EMS 포함)을 먼저 만드세요")
        chosen=next((x for x in eligible if str(x.get("id") or x.get("template_id")) == str(shipping_template_id)), eligible[0])
        identifier=chosen.get("id") or chosen.get("template_id") or chosen.get("shippingTemplateId")
        config=self._read(self.config_file); config["shipping_template_id"]=str(identifier); self._write(self.config_file, config)
        return {"shipping_template_id": str(identifier), "ems": True}

    def _load_product(self, key):
        path=self._product_folder(key)/"product.json"
        try: return json.loads(path.read_text(encoding="utf-8")), path.parent
        except FileNotFoundError: raise ListingError("product_not_found", "inbox product.json not found") from None

    def validate(self, key, schema_call=True):
        product, folder=self._load_product(key)
        required=("category_id","language","title","attributes","price_tiers","moq","unit","description","images")
        missing=[x for x in required if product.get(x) in (None,"",[],{})]
        if missing: raise ListingError("validation_failed", "missing required customer values: " + ", ".join(missing))
        if any(x.get("unit_price") in (None, "") or x.get("min_quantity") in (None, "") for x in product["price_tiers"]):
            raise ListingError("validation_failed", "price tiers require customer supplied price and quantity")
        cache=self.root/"schema-cache"/(str(product["category_id"])+"-"+str(product["language"])+".json")
        schema=self._call("/alibaba/icbu/product/schema/get", {"cat_id":product["category_id"], "language":product["language"]}) if schema_call else self._read(cache)
        if schema_call: self._write(cache, schema)
        schema_required=schema.get("required", []) if isinstance(schema, dict) else []
        absent=[str(x) for x in schema_required if str(x) not in product["attributes"]]
        if absent: raise ListingError("validation_failed", "missing schema attributes: " + ", ".join(absent))
        rows=[]
        for position, name in enumerate(product["images"]):
            image=(folder/"images"/name)
            if image.suffix.lower() not in (".jpg",".jpeg",".png") or not image.is_file() or image.stat().st_size > MAX_IMAGE:
                raise ListingError("invalid_image", f"{name}: image must be jpg/png and at most 5MB")
            rows.append({"position":position,"file_name":name,"sha256":hashlib.sha256(image.read_bytes()).hexdigest()})
        with self._db() as cx:
            cx.execute("INSERT OR REPLACE INTO products(product_key,status,title,updated_at) VALUES(?,?,?,?)", (key,"validated",product["title"],datetime.now(timezone.utc).isoformat()))
            cx.execute("DELETE FROM images WHERE product_key=?",(key,))
            cx.executemany("INSERT INTO images(product_key,position,file_name,sha256) VALUES(?,?,?,?)", [(key,x["position"],x["file_name"],x["sha256"]) for x in rows])
        return {"valid":True,"product_key":key,"images":rows,"schema_cache":str(cache)}

    def _xml(self, product, urls, template):
        root=ET.Element("itemSchema");
        for tag,value in (("categoryId",product["category_id"]),("language",product["language"]),("title",product["title"]),("description",product["description"]),("moq",product["moq"]),("unit",product["unit"])): ET.SubElement(root,tag).text=str(value)
        attrs=ET.SubElement(root,"attributes")
        for key,value in product["attributes"].items(): node=ET.SubElement(attrs,"attribute",{"fieldId":str(key)}); node.text=str(value)
        prices=ET.SubElement(root,"priceRanges")
        for tier in product["price_tiers"]: ET.SubElement(prices,"price",{"minQuantity":str(tier["min_quantity"]),"unitPrice":str(tier["unit_price"])})
        images=ET.SubElement(root,"images")
        for url in urls: ET.SubElement(images,"image").text=url
        ET.SubElement(root,"logisticSelection",{"shippingTemplateId":str(template)})
        return ET.tostring(root,encoding="unicode")

    def upload(self, key, confirm=False, draft=False):
        product, folder=self._load_product(key); validation=self.validate(key, schema_call=False)
        config=self._read(self.config_file); template=config.get("shipping_template_id")
        if not template: raise ListingError("shipping_not_ready", "셀러센터에서 물류 템플릿(EMS 포함)을 먼저 만드세요")
        preview_xml=self._xml(product,["photobank://"+x["sha256"] for x in validation["images"]],template)
        preview={"dry_run":True,"product_key":key,"xml":preview_xml,"images":validation["images"]}
        if not confirm: return preview
        if os.environ.get("ALIBABA_SELLER_ALLOW_PUBLISH") != "owner-approved": raise ListingError("publish_not_allowed", "ALIBABA_SELLER_ALLOW_PUBLISH=owner-approved is required")
        idem=hashlib.sha256((key+json.dumps(product,sort_keys=True,ensure_ascii=False)).encode()).hexdigest()
        with self._db() as cx:
            prior=cx.execute("SELECT status,product_id FROM uploads WHERE idempotency_key=?",(idem,)).fetchone()
            if prior:
                if prior["product_id"]: return {"product_key":key,"product_id":prior["product_id"],"duplicate":True,"status":prior["status"]}
                raise ListingError("ambiguous", "previous response unknown; verify with product get/list", True, True)
            cx.execute("INSERT INTO uploads(product_key,idempotency_key,status,created_at) VALUES(?,?,?,?)",(key,idem,"pending",datetime.now(timezone.utc).isoformat()))
        try:
            urls=[]
            for item in validation["images"]:
                raw=(folder/"images"/item["file_name"]).read_bytes(); result=self._call("/alibaba/icbu/photobank/upload", multipart=[("file_name",item["file_name"],None,"text/plain"),("image_bytes",raw,item["file_name"],mimetypes.guess_type(item["file_name"])[0] or "application/octet-stream"),("extra_context","{}",None,"application/json")])
                urls.append(result.get("url") or result.get("photobank_url"))
            xml=self._xml(product,urls,template); add_path="/icbu/product/schema/add/draft" if draft else "/icbu/product/schema/add"
            result=self._call(add_path,{"itemSchema":xml}); product_id=str(result.get("product_id") or result.get("productId"))
            check=self._call("/icbu/product/get",{"product_id":product_id})
            returned_title=check.get("title"); returned_images=check.get("images",[])
            if returned_title not in (None,product["title"]) or returned_images and len(returned_images)!=len(urls): raise ListingError("readback_mismatch","uploaded product readback mismatch")
            with self._db() as cx:
                cx.execute("UPDATE uploads SET status='uploaded',product_id=? WHERE idempotency_key=?",(product_id,idem)); cx.execute("UPDATE products SET status='uploaded',product_id=? WHERE product_key=?",(product_id,key))
            target=self.root/"uploaded"/key; folder.replace(target)
            return {"product_key":key,"product_id":product_id,"status":"uploaded","draft":bool(draft),"duplicate":False}
        except Exception as error:
            ambiguous=bool(getattr(error,"ambiguous",False))
            with self._db() as cx: cx.execute("UPDATE uploads SET status=? WHERE idempotency_key=?",("ambiguous" if ambiguous else "failed",idem))
            if not ambiguous and folder.exists():
                target=self.root/"failed"/key
                if target.exists(): import shutil; shutil.rmtree(target)
                folder.replace(target); (target/"error.txt").write_text(str(error),encoding="utf-8")
            raise

    def list(self):
        if not self.db_file.exists(): return {"items":[]}
        with self._db() as cx: return {"items":[dict(x) for x in cx.execute("SELECT * FROM products ORDER BY product_key")]}

    def get(self,key):
        if not self.db_file.exists(): raise ListingError("not_found","product not found")
        with self._db() as cx: row=cx.execute("SELECT * FROM products WHERE product_key=?",(key,)).fetchone()
        if not row: raise ListingError("not_found","product not found")
        return dict(row)
