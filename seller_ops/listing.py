"""Small, local-first Alibaba listing publisher.

Commercial facts come from the seller workbook and images directory. Keyword
data may arrange those facts into titles, but never invents commercial facts.
"""

import csv
import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import sqlite3
import re
import stat
import tempfile
import unicodedata
import time
import zipfile
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode
from urllib.error import URLError
from urllib.request import Request, urlopen
from xml.etree import ElementTree as ET

BASE = "https://openapi-api.alibaba.com/rest"
AUTH = "https://openapi-auth.alibaba.com/oauth/authorize"
MAX_IMAGE = 5 * 1024 * 1024
MAX_WORKBOOK = 20 * 1024 * 1024
MAX_ZIP_ENTRIES = 200
MAX_ZIP_EXPANDED = 50 * 1024 * 1024
WORKBOOK_VERSION = "2"
WORKBOOK_REQUIRED_HEADERS = {
    "Products": {"product_code", "product_name_ko", "language", "price", "currency", "moq", "inventory", "category_id"},
    "Logistics": {"product_code", "weight_kg"},
    "Images": {"product_code", "image_url_or_path"},
    "_meta": {"schema_version"},
}
IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png"}
BLOCKED = (" oem ", " odm ", " private label ", " white label ", " custom logo ",
           " custom brand ", " custom label ", " custom packaging ", " adult ")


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
        except (TimeoutError, URLError, ConnectionError, OSError) as error:
            raise ListingError("timeout_unverified", "OpenAPI response unknown; verify with product get/list", True, True) from error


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
        if self.root.is_symlink(): raise ListingError("unsafe_storage", "listing directory must not be a symbolic link")
        os.chmod(self.root, 0o700)
        for name in ("inbox", "uploaded", "failed", "schema-cache"):
            path=self.root/name; path.mkdir(mode=0o700,exist_ok=True)
            if path.is_symlink(): raise ListingError("unsafe_storage", "listing state directory must not be a symbolic link")
            os.chmod(path,0o700)

    def _read(self, path, default=None):
        try: return json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError: return {} if default is None else default

    @staticmethod
    def _sync_directory(path):
        """Persist a rename where directory file descriptors are supported."""
        if os.name == "nt":
            return
        directory=os.open(path,os.O_RDONLY|getattr(os,"O_DIRECTORY",0))
        try: os.fsync(directory)
        finally: os.close(directory)

    @staticmethod
    def _secure_dir_fd_available():
        return os.name != "nt" and os.open in os.supports_dir_fd

    def _write(self, path, value, secret=False):
        self._mkdir()
        descriptor, name=tempfile.mkstemp(prefix="."+path.name+".",dir=path.parent)
        temporary=Path(name)
        try:
            with os.fdopen(descriptor,"w",encoding="utf-8") as stream:
                json.dump(value,stream,ensure_ascii=False,indent=2); stream.flush(); os.fsync(stream.fileno())
            os.chmod(temporary,0o600); os.replace(temporary,path); os.chmod(path,0o600)
            self._sync_directory(path.parent)
        finally:
            if temporary.exists(): temporary.unlink()

    @contextmanager
    def _db(self):
        self._mkdir()
        cx = sqlite3.connect(self.db_file)
        os.chmod(self.db_file,0o600)
        cx.row_factory = sqlite3.Row
        cx.executescript("""
        CREATE TABLE IF NOT EXISTS products(product_key TEXT PRIMARY KEY,status TEXT NOT NULL DEFAULT 'new',product_id TEXT,title TEXT,error TEXT,updated_at TEXT);
        CREATE TABLE IF NOT EXISTS images(product_key TEXT,position INTEGER,file_name TEXT,sha256 TEXT,photobank_url TEXT,PRIMARY KEY(product_key,position));
        CREATE TABLE IF NOT EXISTS uploads(id INTEGER PRIMARY KEY AUTOINCREMENT,product_key TEXT,idempotency_key TEXT UNIQUE,operation TEXT NOT NULL DEFAULT 'legacy',status TEXT,product_id TEXT,created_at TEXT);
        CREATE TABLE IF NOT EXISTS api_calls(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT,status TEXT,duration_ms INTEGER,request_hash TEXT,called_at TEXT);
        CREATE TABLE IF NOT EXISTS keywords(id INTEGER PRIMARY KEY,keyword TEXT NOT NULL,keyword_norm TEXT NOT NULL,topic TEXT NOT NULL,source TEXT NOT NULL,source_date TEXT NOT NULL,source_file TEXT,search_index REAL,search_index_change_pct REAL,click_rate_pct REAL,click_rate_change_pct REAL,seller_scale_index REAL,seller_scale_change_pct REAL,trend_score REAL,synthetic INTEGER NOT NULL DEFAULT 0,collected_at TEXT,organic_score REAL,UNIQUE(topic,keyword_norm,source_date));
        CREATE TABLE IF NOT EXISTS listing_products(product_key TEXT PRIMARY KEY,data_json TEXT NOT NULL,ready INTEGER NOT NULL DEFAULT 0,readiness_json TEXT NOT NULL,locked INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS combos(id INTEGER PRIMARY KEY AUTOINCREMENT,product_key TEXT NOT NULL,front_keyword TEXT NOT NULL,back_keyword TEXT NOT NULL,title TEXT NOT NULL,keywords_field TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'draft',reservation_token TEXT,title_key TEXT,compact_title TEXT,alibaba_product_id TEXT,error TEXT,reserved_at TEXT,created_at TEXT NOT NULL,UNIQUE(product_key,front_keyword),UNIQUE(product_key,title));
        CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY AUTOINCREMENT,run_id TEXT,product_key TEXT,combo_id INTEGER,step TEXT,ok INTEGER,infra INTEGER,reason TEXT,alibaba_product_id TEXT,detail TEXT,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS image_cache(md5 TEXT PRIMARY KEY,photobank_url TEXT NOT NULL,file_id TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS product_reservations(product_key TEXT PRIMARY KEY,combo_id INTEGER UNIQUE NOT NULL,token TEXT UNIQUE NOT NULL,reserved_at TEXT NOT NULL,quota_day TEXT);
        CREATE TABLE IF NOT EXISTS daily_quotas(day TEXT PRIMARY KEY,reserved INTEGER NOT NULL DEFAULT 0,succeeded INTEGER NOT NULL DEFAULT 0);
        """)
        columns={x[1] for x in cx.execute("PRAGMA table_info(combos)")}
        if "provenance_json" not in columns: cx.execute("ALTER TABLE combos ADD COLUMN provenance_json TEXT")
        reservation_columns={x[1] for x in cx.execute("PRAGMA table_info(product_reservations)")}
        if "quota_day" not in reservation_columns: cx.execute("ALTER TABLE product_reservations ADD COLUMN quota_day TEXT")
        upload_columns={x[1] for x in cx.execute("PRAGMA table_info(uploads)")}
        if "operation" not in upload_columns:
            # Rows created before this migration cannot safely be attributed to
            # draft or live publishing, so they deliberately match neither.
            cx.execute("ALTER TABLE uploads ADD COLUMN operation TEXT NOT NULL DEFAULT 'legacy'")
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
        workbook = self.root / "products.xlsx"
        if not workbook.exists(): self._write_workbook(workbook)
        if product_key:
            folder = self._product_folder(product_key, "inbox", create=True)
            (folder / "images").mkdir(exist_ok=True)
            if not (folder / "product.json").exists(): self._write(folder / "product.json", example)
        return {"directory": str(self.root), "database": str(self.db_file), "workbook": str(workbook), "product_key": product_key}

    @staticmethod
    def _write_workbook(path):
        """Write a tiny standards-compliant xlsx template without a hard dependency."""
        sheets = {
            "Products": ["product_code*", "product_name_ko*", "product_name_en", "language*", "brand", "category_id*", "category_hint", "price*", "currency*", "moq*", "unit", "inventory*", "price_tiers", "attributes", "seed_keywords", "description_html", "notes"],
            "Logistics": ["product_code*", "weight_kg*", "package_w_cm", "package_l_cm", "package_h_cm", "weight_basis"],
            "Images": ["product_code*", "image_url_or_path*", "role_hint", "sequence"],
            "SKUs": ["product_code", "variant_name", "option", "sku_price", "sku_inventory", "sku_image_url"],
            "_meta": ["schema_version*", "generated_at"],
        }
        sheets["_meta_values"] = []
        def esc(value):
            return str(value).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        content_types = ['<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>']
        with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("_rels/.rels", '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>')
            names = list(sheets)[:5]
            workbook = ['<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>']
            rels = ['<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">']
            for index, name in enumerate(names, 1):
                workbook.append(f'<sheet name="{name}" sheetId="{index}" r:id="rId{index}"/>')
                rels.append(f'<Relationship Id="rId{index}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{index}.xml"/>')
                rows = [sheets[name]]
                if name == "_meta": rows.append([WORKBOOK_VERSION, datetime.now(timezone.utc).isoformat()])
                xml = ['<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>']
                for rn, row in enumerate(rows, 1):
                    xml.append(f'<row r="{rn}">')
                    for cn, value in enumerate(row, 1):
                        col=""; n=cn
                        while n: n, rem=divmod(n-1,26); col=chr(65+rem)+col
                        xml.append(f'<c r="{col}{rn}" t="inlineStr"><is><t>{esc(value)}</t></is></c>')
                    xml.append('</row>')
                xml.append('</sheetData></worksheet>'); archive.writestr(f"xl/worksheets/sheet{index}.xml", "".join(xml))
                content_types.append(f'<Override PartName="/xl/worksheets/sheet{index}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>')
            workbook.append('</sheets></workbook>'); rels.append('</Relationships>'); content_types.append('</Types>')
            archive.writestr("xl/workbook.xml", "".join(workbook)); archive.writestr("xl/_rels/workbook.xml.rels", "".join(rels)); archive.writestr("[Content_Types].xml", "".join(content_types))
        os.chmod(path,0o600)

    @staticmethod
    def _xlsx_rows(path):
        """Read values from simple xlsx files; shared strings and inline strings are supported."""
        ns = {"m":"http://schemas.openxmlformats.org/spreadsheetml/2006/main", "r":"http://schemas.openxmlformats.org/officeDocument/2006/relationships", "p":"http://schemas.openxmlformats.org/package/2006/relationships"}
        with zipfile.ZipFile(path) as z:
            infos=z.infolist()
            if len(infos)>MAX_ZIP_ENTRIES or sum(x.file_size for x in infos)>MAX_ZIP_EXPANDED or any(x.compress_size and x.file_size/x.compress_size>100 for x in infos):
                raise ListingError("workbook_too_large", "workbook archive exceeds safety limits")
            shared=[]
            if "xl/sharedStrings.xml" in z.namelist():
                root=ET.fromstring(z.read("xl/sharedStrings.xml")); shared=["".join(x.text or "" for x in si.findall(".//m:t",ns)) for si in root.findall("m:si",ns)]
            wb=ET.fromstring(z.read("xl/workbook.xml")); relroot=ET.fromstring(z.read("xl/_rels/workbook.xml.rels")); rels={x.attrib["Id"]:x.attrib["Target"] for x in relroot}
            result={}
            for sheet in wb.findall(".//m:sheet",ns):
                target=rels[sheet.attrib["{%s}id"%ns["r"]]]
                # A leading slash is an OPC archive-root target.  Only relative
                # relationship targets are resolved beside xl/workbook.xml.
                target=target.lstrip("/") if target.startswith("/") else ("xl/"+target if not target.startswith("xl/") else target)
                root=ET.fromstring(z.read(target)); rows=[]
                for row in root.findall(".//m:row",ns):
                    values=[]
                    for cell in row.findall("m:c",ns):
                        ref=cell.attrib.get("r","A1"); col=0
                        for ch in re.match(r"[A-Z]+",ref).group(): col=col*26+ord(ch)-64
                        while len(values)<col: values.append("")
                        if cell.attrib.get("t")=="inlineStr": value="".join(x.text or "" for x in cell.findall(".//m:t",ns))
                        else:
                            node=cell.find("m:v",ns); value=node.text if node is not None else ""
                            if cell.attrib.get("t")=="s" and value: value=shared[int(value)]
                        values[col-1]=value
                    rows.append(values)
                result[sheet.attrib["name"]]=rows
            return result

    @staticmethod
    def _safe_key(key):
        if not isinstance(key, str) or not key or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-" for c in key):
            raise ListingError("invalid_product_key", "product_key must contain only letters, digits, _ or -")
        return key

    def _product_folder(self, key, area="inbox", create=False):
        key = self._safe_key(key); folder = self.root / area / key
        if create: folder.mkdir(parents=True, exist_ok=True)
        listing_root = self.root.resolve()
        area_root = (self.root / area).resolve()
        resolved = folder.resolve()
        if not area_root.is_relative_to(listing_root) or (self.root/area).is_symlink() or not resolved.is_relative_to(area_root) or (folder.exists() and folder.is_symlink()):
            raise ListingError("invalid_product_key", "product folder must remain below the company directory")
        return folder

    def _input_file(self, value):
        """Accept imports only from explicit tenant-owned input roots."""
        try: path=Path(value).resolve(strict=True)
        except (OSError,RuntimeError): raise ListingError("invalid_path","input must be an existing permitted file") from None
        company=self.root.parent.resolve(strict=True)
        roots=[]
        for candidate in (company/"imports",self.root/"inbox",self.root):
            try: resolved=candidate.resolve(strict=True)
            except (OSError,RuntimeError): continue
            if candidate.is_symlink() or not resolved.is_relative_to(company): continue
            roots.append(resolved)
        if not path.is_file() or path.is_symlink() or not any(path.is_relative_to(root) for root in roots):
            raise ListingError("invalid_path","input file is outside the permitted company directory")
        return path

    def connect(self, app_key, app_secret, redirect_uri, code=None, state=None):
        if str(app_key).startswith("pending:") or str(app_secret).startswith("pending:"):
            raise ListingError("pending_credentials", "pending credentials are placeholders")
        if not app_key or not app_secret or not redirect_uri:
            raise ListingError("credentials_required", "app_key, app_secret and redirect_uri are required")
        old = self._read(self.secret_file)
        credential = {**old, "app_key": str(app_key), "app_secret": str(app_secret), "redirect_uri": str(redirect_uri)}
        if code:
            expected = credential.get("oauth_state")
            expires = int(credential.get("oauth_state_expires_at") or 0)
            if not state or not expected or expires < int(time.time()) or not secrets.compare_digest(str(state), str(expected)):
                raise ListingError("oauth_state_invalid", "OAuth state is missing, expired, already used, or does not match")
            # Consume before the network call: a failed exchange must not make a
            # CSRF nonce reusable.
            credential.pop("oauth_state", None)
            credential.pop("oauth_state_expires_at", None)
            self._write(self.secret_file, credential, secret=True)
            token = self._token("/auth/token/create", {"code": code, "redirect_uri": redirect_uri}, credential)
            credential.update(self._normalize_token(token)); self._write(self.secret_file, credential, secret=True)
            return {"app_key_suffix": str(app_key)[-4:], "connected": True}
        oauth_state = secrets.token_urlsafe(24)
        credential["oauth_state"] = oauth_state
        credential["oauth_state_expires_at"] = int(time.time()) + 600
        self._write(self.secret_file, credential, secret=True)
        return {"app_key_suffix": str(app_key)[-4:], "authorization_url": AUTH + "?" + urlencode({"response_type":"code", "client_id":app_key, "redirect_uri":redirect_uri, "state":oauth_state}), "state":oauth_state, "connected": False}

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
        signed = {**common, **(form or {})}
        if multipart is not None:
            signed.update({key: value for key, value, filename, _ in multipart if key != "image_bytes" and not filename})
            common.update({key: value for key, value, filename, _ in multipart if key != "image_bytes" and not filename})
        common["sign"] = sign(path, signed, credential["app_secret"])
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
            status, raw = self.http.request("POST", BASE + path + "?" + urlencode(common), body, headers, timeout=90)
            self._audit(path, status, started, safe_hash)
            try:
                data=json.loads(raw.decode()) if isinstance(raw, bytes) else raw
            except (UnicodeError, json.JSONDecodeError, TypeError) as error:
                raise ListingError("timeout_unverified", "OpenAPI response was incomplete or malformed", True, True) from error
            if status >= 400 or (isinstance(data, dict) and (data.get("error") or data.get("error_code"))):
                raise ListingError("api_error", "OpenAPI rejected the request")
            return data.get("result", data) if isinstance(data, dict) else data
        except ListingError as error:
            self._audit(path, "ambiguous" if error.ambiguous else "failed", started, safe_hash); raise
        except Exception as error:
            # Once the transport boundary is entered, absence of a complete,
            # parseable response can never prove that a write did not happen.
            wrapped=ListingError("timeout_unverified", "OpenAPI response unknown; verify before retry", True, True)
            self._audit(path, "ambiguous", started, safe_hash)
            raise wrapped from error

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
        def has_ems(item):
            values=[]
            for key in ("carrier", "carrier_code", "carrierCode", "service", "service_code", "serviceCode", "carriers", "services"):
                value=item.get(key) if isinstance(item,dict) else None
                values.extend(value if isinstance(value,list) else [value])
            return any(str(value).upper()=="EMS" or (isinstance(value,dict) and str(value.get("code") or value.get("name")).upper()=="EMS") for value in values if value is not None)
        eligible=[x for x in templates if has_ems(x)]
        if not templates or not eligible: raise ListingError("shipping_not_ready", "셀러센터에서 물류 템플릿(EMS 포함)을 먼저 만드세요")
        if shipping_template_id is not None:
            matches=[x for x in eligible if str(x.get("id") or x.get("template_id") or x.get("shippingTemplateId")) == str(shipping_template_id)]
            if len(matches)!=1: raise ListingError("shipping_template_not_found", "requested EMS shipping template was not found uniquely")
            chosen=matches[0]
        else: chosen=eligible[0]
        identifier=chosen.get("id") or chosen.get("template_id") or chosen.get("shippingTemplateId")
        config=self._read(self.config_file); config["shipping_template_id"]=str(identifier); self._write(self.config_file, config)
        return {"shipping_template_id": str(identifier), "ems": True}

    def _verify_shipping_template(self, identifier):
        """Re-read remote templates at the live boundary; cached choice is not authority."""
        templates=self._call("/alibaba/icbu/product/list/shipping/templates", {})
        if isinstance(templates,dict): templates=templates.get("templates") or templates.get("list") or []
        def has_ems(item):
            values=[]
            for key in ("carrier","carrier_code","carrierCode","service","service_code","serviceCode","carriers","services"):
                value=item.get(key) if isinstance(item,dict) else None
                values.extend(value if isinstance(value,list) else [value])
            return any(str(value).upper()=="EMS" or (isinstance(value,dict) and str(value.get("code") or value.get("name")).upper()=="EMS") for value in values if value is not None)
        matches=[item for item in templates if str(item.get("id") or item.get("template_id") or item.get("shippingTemplateId"))==str(identifier) and has_ems(item)]
        if len(matches)!=1: raise ListingError("shipping_template_not_found","configured EMS shipping template was not found uniquely")
        return str(identifier)

    def _load_product(self, key):
        path=self._product_folder(key)/"product.json"
        try: return json.loads(path.read_text(encoding="utf-8")), path.parent
        except FileNotFoundError: raise ListingError("product_not_found", "inbox product.json not found") from None

    def validate(self, key, schema_call=True, persist=True):
        product, folder=self._load_product(key)
        required=("category_id","language","title","attributes","price_tiers","moq","unit","description","images")
        missing=[x for x in required if product.get(x) in (None,"",[],{})]
        if missing: raise ListingError("validation_failed", "missing required customer values: " + ", ".join(missing))
        # Alibaba accepts at most six schema images.  Reject before any upload
        # rather than silently publishing a different set than the user gave us.
        if len(product["images"])>6: raise ListingError("validation_failed", "at most 6 images are allowed")
        if any(x.get("unit_price") in (None, "") or x.get("min_quantity") in (None, "") for x in product["price_tiers"]):
            raise ListingError("validation_failed", "price tiers require customer supplied price and quantity")
        category=str(product["category_id"]); language=str(product["language"])
        if not re.fullmatch(r"[A-Za-z0-9_-]+",category) or not re.fullmatch(r"[A-Za-z0-9_-]+",language):
            raise ListingError("validation_failed", "category_id and language contain unsafe characters")
        cache_dir=self.root/"schema-cache"; cache_root=cache_dir.resolve()
        if cache_dir.is_symlink() or not cache_root.is_relative_to(self.root.resolve()):
            raise ListingError("validation_failed", "schema cache directory escaped the company directory")
        cache_key=hashlib.sha256((category+"\0"+language).encode()).hexdigest()
        cache=cache_root/(cache_key+".json")
        if not cache.resolve().is_relative_to(cache_root): raise ListingError("validation_failed", "schema cache path escaped its root")
        schema=self._call("/alibaba/icbu/product/schema/get", {"cat_id":product["category_id"], "language":product["language"]}) if schema_call else self._read(cache)
        if schema_call and (not isinstance(schema,dict) or not schema):
            raise ListingError("schema_not_verified", "a successful online schema/get is required")
        if schema_call: self._write(cache, schema)
        schema_required=schema.get("required", []) if isinstance(schema, dict) else []
        absent=[str(x) for x in schema_required if str(x) not in product["attributes"]]
        if absent: raise ListingError("validation_failed", "missing schema attributes: " + ", ".join(absent))
        rows=[]
        for position, name in enumerate(product["images"]):
            if not isinstance(name,str) or name in (".","..") or Path(name).name!=name or "/" in name or "\\" in name or Path(name).is_absolute():
                raise ListingError("invalid_image", "image name must be one safe basename")
            images_root=(folder/"images").resolve(strict=True); image=folder/"images"/name
            if image.is_symlink(): raise ListingError("invalid_image", f"{name}: symbolic links are not allowed")
            try: resolved=image.resolve(strict=True)
            except (OSError,RuntimeError): raise ListingError("invalid_image", f"{name}: image does not exist") from None
            if not resolved.is_relative_to(images_root): raise ListingError("invalid_image", f"{name}: image escaped its directory")
            image=resolved
            if image.suffix.lower() not in (".jpg",".jpeg",".png") or not image.is_file() or image.stat().st_size > MAX_IMAGE:
                raise ListingError("invalid_image", f"{name}: image must be jpg/png and at most 5MB")
            rows.append({"position":position,"file_name":name,"sha256":hashlib.sha256(image.read_bytes()).hexdigest()})
        if persist:
            with self._db() as cx:
                # Revalidation on retry must preserve a previously accepted remote ID.
                cx.execute("""INSERT INTO products(product_key,status,title,updated_at) VALUES(?,?,?,?)
                              ON CONFLICT(product_key) DO UPDATE SET
                                  status=excluded.status, title=excluded.title,
                                  updated_at=excluded.updated_at, error=NULL
                              WHERE products.product_id IS NULL""",
                           (key,"validated",product["title"],datetime.now(timezone.utc).isoformat()))
                cx.execute("DELETE FROM images WHERE product_key=?",(key,))
                cx.executemany("INSERT INTO images(product_key,position,file_name,sha256) VALUES(?,?,?,?)", [(key,x["position"],x["file_name"],x["sha256"]) for x in rows])
        return {"valid":True,"product_key":key,"images":rows,"schema_cache":str(cache)}

    def _xml(self, product, urls, template):
        root=ET.Element("itemSchema")
        def field(parent,identifier,kind,value=None,name=None,attributes=None):
            node=ET.SubElement(parent,"field",{"id":str(identifier),"type":kind,**({"name":name} if name else {})}); val=None
            if value is not None: val=ET.SubElement(node,"value",attributes or {}); val.text=str(value)
            return node
        field(root,"productDescType","singleCheck","2"); field(root,"catId","input",product["category_id"]); field(root,"productTitle","input",product["title"])
        keywords=field(root,"productKeywords","complex"); kv=ET.SubElement(keywords,"complex-value"); field(kv,"productKeywords_0","input"," ".join(product.get("keywords") or []))
        attrs=field(root,"icbuCatProp","complex"); av=ET.SubElement(attrs,"complex-value")
        for index,(key,value) in enumerate(product["attributes"].items(),1): field(av,key,"input",value)
        images=field(root,"scImages","complex"); iv=ET.SubElement(images,"complex-value")
        for index,item in enumerate(urls[:6]):
            url=item.get("url") if isinstance(item,dict) else item; file_id=item.get("file_id",hashlib.md5(str(url).encode()).hexdigest()) if isinstance(item,dict) else hashlib.md5(str(url).encode()).hexdigest()
            field(iv,f"scImages_{index}","input",url,attributes={"fileId":str(file_id)})
        prices=field(root,"ladderPrice","complex"); pv=ET.SubElement(prices,"complex-value")
        for index,tier in enumerate(product["price_tiers"][:4]):
            row=field(pv,f"ladderPrice_{index}","complex"); cv=ET.SubElement(row,"complex-value"); field(cv,"quantity","input",tier["min_quantity"]); field(cv,"price","input",tier["unit_price"])
        field(root,"marketMinOrderQuantity","input",product["moq"]); field(root,"logisticSelection","singleCheck",template)
        field(root,"superText","input",product["description"],"Regular Editor")
        return ET.tostring(root,encoding="unicode")

    def upload(self, key, confirm=False, draft=False):
        if confirm and os.environ.get("ALIBABA_SELLER_ALLOW_PUBLISH") != "owner-approved":
            raise ListingError("publish_not_allowed", "ALIBABA_SELLER_ALLOW_PUBLISH=owner-approved is required")
        product, folder=self._load_product(key)
        validation=self.validate(key, schema_call=bool(confirm), persist=bool(confirm))
        config=self._read(self.config_file); template=config.get("shipping_template_id")
        if not template: raise ListingError("shipping_not_ready", "셀러센터에서 물류 템플릿(EMS 포함)을 먼저 만드세요")
        preview_xml=self._xml(product,["photobank://"+x["sha256"] for x in validation["images"]],template)
        preview={"dry_run":True,"product_key":key,"xml":preview_xml,"images":validation["images"]}
        if not confirm: return preview
        template=self._verify_shipping_template(template)
        operation="draft" if draft else "publish"
        add_path="/icbu/product/schema/add/draft" if draft else "/icbu/product/schema/add"
        idem=hashlib.sha256(json.dumps({"product_key":key,"product":product,"operation":operation,"path":add_path},sort_keys=True,ensure_ascii=False,separators=(",",":")).encode()).hexdigest()
        with self._db() as cx:
            prior=cx.execute("SELECT status,product_id FROM uploads WHERE idempotency_key=?",(idem,)).fetchone()
            if prior:
                if prior["product_id"]: return {"product_key":key,"product_id":prior["product_id"],"duplicate":True,"status":prior["status"]}
                raise ListingError("ambiguous", "previous response unknown; verify with product get/list", True, True)
            cx.execute("INSERT INTO uploads(product_key,idempotency_key,operation,status,created_at) VALUES(?,?,?,?,?)",(key,idem,operation,"pending",datetime.now(timezone.utc).isoformat()))
        try:
            urls=[]
            for item in validation["images"]:
                raw=self._read_approved_image(folder/"images",item["file_name"],item["sha256"])
                md5=hashlib.md5(raw).hexdigest()
                with self._db() as cx: cached=cx.execute("SELECT photobank_url,file_id FROM image_cache WHERE md5=?",(md5,)).fetchone()
                if cached: urls.append({"url":cached[0],"file_id":cached[1]}); continue
                result=self._call("/alibaba/icbu/photobank/upload", multipart=[("file_name",item["file_name"],None,"text/plain"),("image_bytes",raw,item["file_name"],mimetypes.guess_type(item["file_name"])[0] or "application/octet-stream"),("extra_context","{}",None,"application/json")])
                result=result.get("response_object") or result.get("data") or result; url=result.get("photobank_url") or result.get("photobankUrl") or result.get("url"); file_id=result.get("file_id") or result.get("fileId")
                if not url or not file_id: raise ListingError("timeout_unverified","photobank write response omitted URL or file id",True,True)
                with self._db() as cx: cx.execute("INSERT OR REPLACE INTO image_cache(md5,photobank_url,file_id) VALUES(?,?,?)",(md5,url,str(file_id)))
                urls.append({"url":url,"file_id":str(file_id)})
            xml=self._xml(product,urls,template)
            request=json.dumps({"cat_id":str(product["category_id"]),"xml":xml,"language":product.get("language","en_US")},separators=(",",":"))
            param="param_product_top_publish_request" if draft else "publish_request"
            result=self._call(add_path,{param:request})
            data=result.get("data") if isinstance(result,dict) else None
            raw_id=(data.get("product_id") or data.get("productId")) if isinstance(data,dict) else data
            raw_id=raw_id or (result.get("product_id") or result.get("productId") if isinstance(result,dict) else None)
            product_id=str(raw_id or "")
            if not re.fullmatch(r"[A-Za-z0-9_-]+",product_id) or str(result.get("success",True)).lower()!="true": raise ListingError("timeout_unverified","schema/add result did not conclusively identify the remote product",True,True)
            with self._db() as cx:
                cx.execute("UPDATE uploads SET status='published_unverified',product_id=? WHERE idempotency_key=?",(product_id,idem))
                # Replace the previous title only when the new remote ID is known.
                cx.execute("""UPDATE products SET status='published_unverified', product_id=?,
                              title=?, updated_at=?, error=NULL WHERE product_key=?""",
                           (product_id, product["title"], datetime.now(timezone.utc).isoformat(), key))
            try:
                check=self._normalize_product_get(self._call("/icbu/product/get",{"product_id":product_id}))
            except Exception as error:
                raise ListingError("timeout_unverified", "remote product identity was stored but readback was not verified", True, True) from error
            if not self._readback_matches(check,product["title"],product["category_id"],urls):
                raise ListingError("readback_mismatch","uploaded product readback did not confirm title, category, and every image identity",True,True)
            with self._db() as cx:
                cx.execute("UPDATE uploads SET status='uploaded',product_id=? WHERE idempotency_key=?",(product_id,idem))
                cx.execute("UPDATE products SET status='uploaded' WHERE product_key=? AND product_id=?",
                           (key, product_id))
            target=self.root/"uploaded"/key
            try: folder.replace(target)
            except OSError:
                return {"product_key":key,"product_id":product_id,"status":"uploaded","local_state":"move_pending","draft":bool(draft),"duplicate":False}
            return {"product_key":key,"product_id":product_id,"status":"uploaded","draft":bool(draft),"duplicate":False}
        except Exception as error:
            ambiguous=bool(getattr(error,"ambiguous",False))
            with self._db() as cx:
                current=cx.execute("SELECT product_id FROM uploads WHERE idempotency_key=?",(idem,)).fetchone()
                status="published_unverified" if current and current[0] else "ambiguous" if ambiguous else "failed"
                cx.execute("UPDATE uploads SET status=? WHERE idempotency_key=?",(status,idem))
            if not ambiguous and folder.exists():
                target=self.root/"failed"/key
                if target.exists(): import shutil; shutil.rmtree(target)
                folder.replace(target)
                if isinstance(error, ListingError):
                    code=error.code
                    message=" ".join(str(error).split())[:500]
                else:
                    code="internal_error"
                    message="upload failed before a remote result was accepted"
                self._safe_export(target/"error.txt", f"{code}: {message}\n")
            raise

    @staticmethod
    def _norm(value):
        value=unicodedata.normalize("NFKD", str(value).lower()).encode("ascii","ignore").decode()
        return " ".join(re.sub(r"[^a-z0-9]+", " ", value.replace('"', "").replace("'", "")).split())

    @staticmethod
    def _number(value, percent=False):
        if value is None or str(value).strip().lower() in ("", "-", "nan"): return None
        try: return float(str(value).replace("%", "").replace(",", "").strip())
        except ValueError: return None

    @classmethod
    def _blocked(cls, keyword):
        padded=" "+cls._norm(keyword)+" "
        return any(term in padded for term in BLOCKED)

    def keywords_import(self, file, source_date=None, allow_sourcing_claims=False):
        path=self._input_file(file); suffix=path.suffix.lower(); imported_at=datetime.now(timezone.utc).isoformat(); today=imported_at[:10]; rows=[]
        if suffix==".json":
            doc=json.loads(path.read_text(encoding="utf-8")); raw=doc.get("rows") if isinstance(doc,dict) else None
            if not isinstance(raw,list): raise ListingError("invalid_keyword_json", "JSON requires rows array")
            for index,row in enumerate(raw,1):
                meta=row.get("metadata") or {}
                if not row.get("keyword") or not meta.get("collected_at") or not isinstance(meta.get("synthetic"),bool):
                    raise ListingError("invalid_keyword_row", f"row {index}: keyword, metadata.collected_at and boolean metadata.synthetic are required")
                item=dict(row); item["topic"]=item.get("topic") or meta.get("seed") or doc.get("topic")
                item["source"]=item.get("source") or doc.get("source") or meta.get("seed")
                item["source_date"]=item.get("source_date") or doc.get("source_date") or source_date or today
                item["source_file"]=item.get("source_file") or doc.get("source_file") or path.name
                if not item["topic"] or not item["source"]: raise ListingError("invalid_keyword_row", f"row {index}: topic and source are required")
                item.update({"synthetic":meta["synthetic"],"collected_at":meta["collected_at"]}); rows.append(item)
        elif suffix==".csv":
            with path.open(encoding="utf-8-sig",newline="") as stream:
                data=list(csv.reader(stream))
            header=next((i for i,row in enumerate(data[:20]) if any("keyword" in str(x).lower() or "关键词" in str(x) for x in row)),None)
            if header is None: raise ListingError("header_not_found", "keyword header was not found in first 20 rows")
            for raw in data[header+1:]:
                if raw and str(raw[0]).strip(): rows.append(self._positional_keyword(raw,path,source_date or today,imported_at))
        elif suffix==".xls":
            try: import xlrd
            except ImportError: raise ListingError("xls_reader_missing", "Install the lightweight 'xlrd' package or convert .xls to CSV") from None
            book=xlrd.open_workbook(str(path)); data=[book.sheet_by_index(0).row_values(i) for i in range(book.sheet_by_index(0).nrows)]
            header=next((i for i,row in enumerate(data[:20]) if any("keyword" in str(x).lower() or "关键词" in str(x) for x in row)),None)
            if header is None: raise ListingError("header_not_found", "keyword header was not found in first 20 rows")
            rows=[self._positional_keyword(x,path,source_date or today,imported_at) for x in data[header+1:] if x and str(x[0]).strip()]
        else: raise ListingError("unsupported_keyword_file", "keyword file must be .xls, .csv or .json")
        accepted=[]; blocked=0
        for row in rows:
            if self._blocked(row["keyword"]) and not allow_sourcing_claims: blocked+=1; continue
            row["keyword_norm"]=self._norm(row["keyword"]); accepted.append(row)
        # JSON duplicates retain highest SI, then latest collection time.
        unique={}
        for row in accepted:
            key=(row["topic"],row["keyword_norm"],row["source_date"]); old=unique.get(key)
            if old is None or ((self._number(row.get("search_index")) or -1),row.get("collected_at") or "") > ((self._number(old.get("search_index")) or -1),old.get("collected_at") or ""): unique[key]=row
        with self._db() as cx:
            for row in unique.values():
                values=[row.get(x) for x in ("keyword","keyword_norm","topic","source","source_date","source_file")]
                metrics=[self._number(row.get(x)) for x in ("search_index","search_index_change_pct","click_rate_pct","click_rate_change_pct","seller_scale_index","seller_scale_change_pct","trend_score")]
                cx.execute("""INSERT INTO keywords(keyword,keyword_norm,topic,source,source_date,source_file,search_index,search_index_change_pct,click_rate_pct,click_rate_change_pct,seller_scale_index,seller_scale_change_pct,trend_score,synthetic,collected_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(topic,keyword_norm,source_date) DO UPDATE SET keyword=excluded.keyword,source=excluded.source,source_file=excluded.source_file,search_index=excluded.search_index,search_index_change_pct=excluded.search_index_change_pct,click_rate_pct=excluded.click_rate_pct,click_rate_change_pct=excluded.click_rate_change_pct,seller_scale_index=excluded.seller_scale_index,seller_scale_change_pct=excluded.seller_scale_change_pct,trend_score=excluded.trend_score,synthetic=excluded.synthetic,collected_at=excluded.collected_at""",values+metrics+[int(bool(row.get("synthetic"))),row.get("collected_at")])
            maximum=cx.execute("SELECT max(search_index) FROM keywords").fetchone()[0] or 0
            for item in cx.execute("SELECT id,search_index,click_rate_pct,seller_scale_index,search_index_change_pct FROM keywords").fetchall():
                si=item[1] or 0; scale=item[3]
                volume=(__import__("math").log1p(si)/__import__("math").log1p(maximum)) if maximum>0 else 0
                blue=1-min(1,(scale or 0)/50) if scale and scale>0 else 1
                competition=blue if not scale or scale<=0 else (.95-.03*(scale-2) if scale<=8 else .77-.01875*(scale-8) if scale<=24 else max(.2,.47-.0075*(scale-24)))
                score=.5*competition+.3*min(1,(item[2] or 0)/20)+.2*volume
                cx.execute("UPDATE keywords SET organic_score=? WHERE id=?",(score,item[0]))
        return {"imported":len(unique),"blocked":blocked,"file":path.name}

    def _positional_keyword(self,row,path,source_date,collected_at):
        match=re.search(r"(\d{4}-\d{2}-\d{2})-([^/]+?)\.(?:xls|csv)$",path.name,re.I)
        # Positional exports have no collection-time column.  Record the actual
        # import instant rather than inventing a historical measurement time.
        return {"keyword":str(row[0]).strip(),"topic":match.group(2) if match else path.stem,"source":"hot_keyword","source_date":match.group(1) if match else source_date,"source_file":path.name,"collected_at":collected_at,**{name:(row[i] if len(row)>i else None) for i,name in enumerate(("keyword","search_index","search_index_change_pct","click_rate_pct","click_rate_change_pct","seller_scale_index","seller_scale_change_pct")) if i}}

    def keywords_list(self, limit=100, topic=None):
        with self._db() as cx:
            sql="SELECT * FROM keywords"; args=[]
            if topic: sql+=" WHERE topic=?"; args.append(topic)
            sql+=" ORDER BY source_date DESC,search_index DESC LIMIT ?"; args.append(min(int(limit),1000))
            return {"items":[dict(x) for x in cx.execute(sql,args)]}

    _ALIASES={"상품코드":"product_code","상품명":"product_name_ko","영문상품명":"product_name_en","알리바바카테고리id":"category_id","가격":"price","통화":"currency","최소주문수량":"moq","재고":"inventory","무게kg":"weight_kg","이미지":"image_url_or_path"}
    @classmethod
    def _header(cls,value):
        raw=re.sub(r"[\s_*]+","",str(value)).lower()
        return cls._ALIASES.get(raw, str(value).strip().rstrip("*").lower())

    def import_workbook(self, file, confirm=False):
        path=self._input_file(file)
        if path.stat().st_size>MAX_WORKBOOK: raise ListingError("workbook_too_large","workbook exceeds safety limit")
        try: sheets=self._xlsx_rows(path)
        except (zipfile.BadZipFile,KeyError,ET.ParseError) as error: raise ListingError("invalid_workbook", "file is not a valid xlsx workbook") from error
        required=WORKBOOK_REQUIRED_HEADERS
        mapped={}
        for name,needed in required.items():
            if name not in sheets or not sheets[name]: raise ListingError("missing_sheet", f"required sheet missing: {name}")
            headers=[self._header(x) for x in sheets[name][0]]
            if not needed.issubset(headers): raise ListingError("missing_header", f"{name}: missing {', '.join(sorted(needed-set(headers)))}")
            mapped[name]=[dict(zip(headers,row+[""]*(len(headers)-len(row)))) for row in sheets[name][1:] if any(str(x).strip() for x in row)]
        if not mapped["_meta"] or str(mapped["_meta"][0].get("schema_version"))!=WORKBOOK_VERSION:
            raise ListingError("workbook_upgrade_required", "workbook schema_version 2 is required; run listing init in a new directory to regenerate the template")
        logistics={str(x["product_code"]):x for x in mapped["Logistics"]}; images={}; skus={}
        for x in mapped["Images"]: images.setdefault(str(x["product_code"]),[]).append(x)
        if sheets.get("SKUs"):
            headers=[self._header(x) for x in sheets["SKUs"][0]]
            for row in sheets["SKUs"][1:]:
                item=dict(zip(headers,row+[""]*(len(headers)-len(row)))); skus.setdefault(str(item.get("product_code")),[]).append(item)
        results=[]; seen=set(); config=self._read(self.config_file)
        for index,row in enumerate(mapped["Products"],2):
            code=str(row.get("product_code","")).strip(); reasons=[]
            if not code: reasons.append("product-code-required")
            try: self._safe_key(code)
            except ListingError: reasons.append("invalid-product-code")
            if code in seen: reasons.append("duplicate-product-code")
            seen.add(code); log=logistics.get(code,{})
            try:
                price=float(row.get("price")); moq=int(float(row.get("moq"))); inventory=int(float(row.get("inventory"))); weight=float(log.get("weight_kg"))
                if price<=0: reasons.append("price-not-positive")
                if moq<=0: reasons.append("moq-not-positive")
                if inventory<0: reasons.append("inventory-negative")
                if weight<=0: reasons.append("weight-not-positive")
            except (TypeError,ValueError): reasons.append("invalid-number"); price=moq=inventory=weight=None
            tiers=[]
            if row.get("price_tiers"):
                try:
                    parsed=json.loads(str(row["price_tiers"])); tiers=parsed.get("tiers",parsed) if isinstance(parsed,dict) else parsed
                    quantities=[int(x["quantity"]) for x in tiers]
                    if not tiers or quantities!=sorted(set(quantities)) or any(float(x["price"])<=0 for x in tiers): raise ValueError
                    if not row.get("moq"): moq=min(quantities)
                    if moq!=min(quantities): reasons.append("moq-tier-mismatch")
                except (ValueError,TypeError,KeyError,json.JSONDecodeError): reasons.append("invalid-price-tiers")
            elif price is not None and moq is not None: tiers=[{"quantity":moq,"price":price}]
            try: attrs=json.loads(str(row.get("attributes") or "{}"))
            except json.JSONDecodeError: attrs={}; reasons.append("invalid-attributes-json")
            def image_sequence(item):
                try:
                    return int(float(item.get("sequence") or 0))
                except (TypeError, ValueError, OverflowError):
                    if "invalid-image-sequence" not in reasons:
                        reasons.append("invalid-image-sequence")
                    return 0
            image_rows=sorted(images.get(code,[]),key=image_sequence)
            if len(image_rows)>6: reasons.append("too-many-images")
            image_names=[]; image_hashes={}
            for item in image_rows:
                name=str(item.get("image_url_or_path","")).strip(); images_root=path.parent/"images"; image=images_root/name
                safe_name=bool(name and Path(name).name==name and "/" not in name and "\\" not in name and not Path(name).is_absolute() and name not in (".",".."))
                if not safe_name: reasons.append("image-path-unsafe")
                elif Path(name).suffix.lower() not in IMAGE_EXTENSIONS: reasons.append("image-extension")
                elif image.is_symlink(): reasons.append("image-symlink")
                elif not image.is_file(): reasons.append("image-not-found")
                elif not image.resolve().is_relative_to(images_root.resolve()): reasons.append("image-path-unsafe")
                elif image.stat().st_size>MAX_IMAGE: reasons.append("image-too-large")
                else: image_hashes[name]=hashlib.sha256(image.read_bytes()).hexdigest()
                image_names.append(name)
            language=str(row.get("language") or "").strip()
            if not language: reasons.append("language-required")
            elif not re.fullmatch(r"[A-Za-z0-9_-]+",language): reasons.append("language-invalid")
            readiness={"category":bool(row.get("category_id")),"language":bool(language),"attributes":isinstance(attrs,dict) and bool(attrs),"title_material":len(str(row.get("product_name_en") or ""))>=3,"price":bool(tiers),"images":len(image_names)>=6,"detail":bool(row.get("description_html") or image_names),"logistics":bool(weight and config.get("shipping_template_id")),"inventory":inventory is not None and inventory>=0}
            product={"code":code,"name":row.get("product_name_ko"),"name_en":row.get("product_name_en"),"language":language,"brand":row.get("brand"),"category_id":str(row.get("category_id") or ""),"price_tiers":tiers,"moq":moq,"currency":row.get("currency"),"inventory":inventory,"weight_kg":weight,"weight_source":log.get("weight_basis"),"attributes":attrs,"seed_keywords":[x.strip() for x in re.split(r"[,，]",str(row.get("seed_keywords") or "")) if x.strip()],"description_html":row.get("description_html"),"images":image_names,"image_hashes":image_hashes,"image_root":str(path.parent/"images"),"skus":skus.get(code,[])}
            if reasons: outcome="failed"
            elif not all(readiness.values()): outcome="skipped"; reasons=["not-ready:"+",".join(k for k,v in readiness.items() if not v)]
            else: outcome="updated"
            if confirm and outcome in ("updated","skipped"):
                with self._db() as cx:
                    encoded=json.dumps(product,ensure_ascii=False)
                    previous=cx.execute("SELECT data_json FROM listing_products WHERE product_key=?",(code,)).fetchone()
                    cx.execute("INSERT INTO listing_products(product_key,data_json,ready,readiness_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(product_key) DO UPDATE SET data_json=excluded.data_json,ready=excluded.ready,readiness_json=excluded.readiness_json,updated_at=excluded.updated_at",(code,encoded,int(all(readiness.values())),json.dumps(readiness),datetime.now(timezone.utc).isoformat()))
                    # Draft/pending approval applies to one exact customer source.
                    # A changed workbook must be planned and approved again.
                    if previous and previous[0] != encoded:
                        cx.execute("DELETE FROM combos WHERE product_key=? AND status IN ('draft','pending')",(code,))
            results.append({"row":index,"product_key":code,"outcome":outcome,"codes":reasons,"readiness":readiness})
        return {"dry_run":not confirm,"updated":sum(x["outcome"]=="updated" for x in results),"skipped":sum(x["outcome"]=="skipped" for x in results),"failed":sum(x["outcome"]=="failed" for x in results),"rows":results}

    @staticmethod
    def _jaccard(a,b):
        aa=set(Listing._norm(a).split()); bb=set(Listing._norm(b).split())
        return len(aa&bb)/len(aa|bb) if aa|bb else 1

    @staticmethod
    def _title_key(value):
        loose=" ".join(re.sub(r"[^a-z0-9]+"," ",value.lower()).split())
        return loose,loose.replace(" ","")

    def plan(self, per_product=3, output=None):
        made=[]
        with self._db() as cx:
            pool=[dict(x) for x in cx.execute("SELECT * FROM keywords WHERE search_index>=4 AND seller_scale_index IS NOT NULL AND synthetic=0 AND collected_at IS NOT NULL ORDER BY search_index DESC")]
            for record in cx.execute("SELECT * FROM listing_products WHERE ready=1 AND locked=0 ORDER BY product_key").fetchall():
                product=json.loads(record["data_json"])
                approved=[("product_name_en",product.get("name_en") or "")]+[("seed_keywords",x) for x in product.get("seed_keywords",[])]
                approved_norm={self._norm(value):(field,value) for field,value in approved if self._norm(value)}
                # Measurements rank seller-approved phrases; they never donate text.
                candidates=[x for x in pool if x["keyword_norm"] in approved_norm]
                fronts=[x for x in candidates if str(x["keyword"]).isascii() and len(x["keyword"])<=60 and not self._blocked(x["keyword"])]
                backs=candidates[:100]
                for front in fronts:
                    if len([x for x in made if x["product_key"]==product["code"]])>=int(per_product): break
                    back=next((x for x in backs if x["keyword_norm"]!=front["keyword_norm"] and front["keyword_norm"] not in x["keyword_norm"] and x["keyword_norm"] not in front["keyword_norm"] and self._jaccard(front["keyword"],x["keyword"])<.5),None)
                    if not back: continue
                    middle=str(product.get("name_en") or "").strip(); title=" ".join((front["keyword"],middle,back["keyword"]))
                    while len(title.encode())>128 and len(middle.split())>=3: middle=" ".join(middle.split()[:-1]); title=" ".join((front["keyword"],middle,back["keyword"]))
                    words=title.lower().split(); bigrams=list(zip(words,words[1:]))
                    if not title.isascii() or len(title.encode())>128 or len(bigrams)!=len(set(bigrams)): continue
                    extras=[]
                    for item in sorted(candidates,key=lambda x:len(x["keyword"])):
                        phrase=re.sub(r"[^A-Za-z0-9 ]+"," ",item["keyword"]); phrase=" ".join(phrase.split())
                        if not phrase or phrase.lower() in {front["keyword"].lower(),back["keyword"].lower()} or len(phrase)>60 or phrase.lower() in [x.lower() for x in extras]: continue
                        if len(", ".join(extras+[phrase]))>384: continue
                        extras.append(phrase)
                    if not extras: continue
                    loose,compact=self._title_key(title); now=datetime.now(timezone.utc).isoformat()
                    provenance=[]
                    for part in (front["keyword"],middle,back["keyword"]):
                        source=approved_norm.get(self._norm(part))
                        if source is None and part==middle: source=("product_name_en",product.get("name_en") or "")
                        if source is None: raise ListingError("unapproved_title_text","every title phrase requires customer provenance")
                        provenance.append({"text":part,"source_field":source[0],"source_value":source[1]})
                    try:
                        cursor=cx.execute("INSERT INTO combos(product_key,front_keyword,back_keyword,title,keywords_field,status,title_key,compact_title,created_at,provenance_json) VALUES(?,?,?,?,?,'draft',?,?,?,?)",(product["code"],front["keyword"],back["keyword"],title,", ".join(extras),loose,compact,now,json.dumps(provenance)))
                    except sqlite3.IntegrityError: continue
                    made.append({"id":cursor.lastrowid,"product_key":product["code"],"front_keyword":front["keyword"],"back_keyword":back["keyword"],"title":title,"productKeywords":", ".join(extras),"status":"draft"})
        output=Path(output) if output else self.root/"listing-plan.json"
        self._safe_export(output, json.dumps(made,ensure_ascii=False,indent=2))
        csv_path=output.with_suffix(".csv")
        import io
        stream=io.StringIO(newline=""); writer=csv.DictWriter(stream,fieldnames=("id","product_key","front_keyword","back_keyword","title","productKeywords","status")); writer.writeheader(); writer.writerows(made)
        self._safe_export(csv_path,stream.getvalue())
        return {"created":len(made),"items":made,"json":str(output),"csv":str(csv_path)}

    def _safe_export(self, path, content):
        """Atomically write an owner-only plan file below the listing directory."""
        self._mkdir(); path=Path(path); parent=path.parent
        try: root=self.root.resolve(strict=True); resolved_parent=parent.resolve(strict=True)
        except (OSError,RuntimeError): raise ListingError("invalid_path","output parent must be an existing listing directory") from None
        ancestor=parent
        parent_link=False
        while ancestor != self.root and ancestor != ancestor.parent:
            parent_link=parent_link or ancestor.is_symlink(); ancestor=ancestor.parent
        if parent_link or parent.is_symlink() or not resolved_parent.is_relative_to(root) or (path.exists() and path.is_symlink()):
            raise ListingError("invalid_path","output must remain below the listing directory and may not be a symbolic link")
        descriptor,name=tempfile.mkstemp(prefix="."+path.name+".",dir=resolved_parent); temporary=Path(name)
        try:
            with os.fdopen(descriptor,"w",encoding="utf-8",newline="") as stream: stream.write(content); stream.flush(); os.fsync(stream.fileno())
            os.chmod(temporary,0o600); os.replace(temporary,path); os.chmod(path,0o600)
        finally:
            if temporary.exists(): temporary.unlink()

    @staticmethod
    def _read_approved_image(root, name, expected):
        """Read an approved image through a secure platform-specific path."""
        if Path(name).name != name or name in (".", ".."):
            raise ListingError("invalid_image", "image name is unsafe")
        root=Path(root)
        secure_dir_fd=Listing._secure_dir_fd_available()
        root_fd=None
        descriptor=None
        try:
            if secure_dir_fd:
                root_fd=os.open(root,os.O_RDONLY|getattr(os,"O_DIRECTORY",0)|getattr(os,"O_NOFOLLOW",0))
                descriptor=os.open(name,os.O_RDONLY|getattr(os,"O_NOFOLLOW",0),dir_fd=root_fd)
            else:
                child=root/name
                if root.is_symlink() or child.is_symlink():
                    raise ListingError("invalid_image", "image changed or became a symbolic link")
                resolved_root=root.resolve(strict=True)
                resolved_child=child.resolve(strict=True)
                if not resolved_child.is_relative_to(resolved_root) or resolved_child.parent != resolved_root:
                    raise ListingError("invalid_image", "image escaped the approved directory")
                reparse=0x400  # Windows FILE_ATTRIBUTE_REPARSE_POINT
                before_child=os.lstat(child)
                cursor=child
                while True:
                    before=os.lstat(cursor)
                    if getattr(before,"st_file_attributes",0) & reparse:
                        raise ListingError("invalid_image", "image path contains a reparse point")
                    if cursor == root: break
                    cursor=cursor.parent
                descriptor=os.open(resolved_child,os.O_RDONLY)
                opened=os.fstat(descriptor)
                if (before_child.st_dev,before_child.st_ino)!=(opened.st_dev,opened.st_ino) or getattr(opened,"st_file_attributes",0) & reparse:
                    raise ListingError("invalid_image", "image identity changed while it was opened")
            with os.fdopen(descriptor,"rb") as stream:
                descriptor=None  # fdopen owns and closes the descriptor.
                raw=stream.read(MAX_IMAGE+1)
        except ListingError:
            raise
        except OSError as error:
            raise ListingError("invalid_image", "image changed or became a symbolic link") from error
        finally:
            if descriptor is not None: os.close(descriptor)
            if root_fd is not None: os.close(root_fd)
        if not expected or len(raw)>MAX_IMAGE or hashlib.sha256(raw).hexdigest()!=expected:
            raise ListingError("invalid_image", "image changed after workbook approval")
        return raw

    def approve(self, combo, confirm=False):
        if not confirm: raise ListingError("confirm_true_required","confirm:true is required")
        with self._db() as cx:
            row=cx.execute("SELECT provenance_json FROM combos WHERE id=? AND status='draft'",(int(combo),)).fetchone()
            try: provenance=json.loads(row[0]) if row and row[0] else []
            except json.JSONDecodeError: provenance=[]
            if not provenance or any(not x.get("source_field") or not x.get("source_value") for x in provenance):
                raise ListingError("unapproved_title_text","title provenance is incomplete")
            changed=cx.execute("UPDATE combos SET status='pending',error=NULL WHERE id=? AND status='draft'",(int(combo),)).rowcount
            if not changed: raise ListingError("not_draft","combo is missing or is not draft")
        return {"combo":int(combo),"status":"pending"}

    def claim(self, combo, quota_limit=None, day=None, product_cap=None):
        token=secrets.token_urlsafe(24); now=datetime.now(timezone.utc).isoformat()
        with self._db() as cx:
            cx.execute("BEGIN IMMEDIATE")
            row=cx.execute("SELECT product_key,front_keyword,title_key,compact_title FROM combos WHERE id=? AND status='pending' AND alibaba_product_id IS NULL",(int(combo),)).fetchone()
            if not row: return None
            duplicate=cx.execute("SELECT 1 FROM combos WHERE id<>? AND ((status IN ('publishing','timeout_unverified') AND product_key=?) OR (status IN ('publishing','published','timeout_unverified') AND (front_keyword=? OR title_key=? OR compact_title=?)))",(int(combo),row[0],row[1],row[2],row[3])).fetchone()
            if duplicate: return None
            if product_cap is not None:
                live=cx.execute("SELECT count(*) FROM combos WHERE product_key=? AND status IN ('published','publishing','timeout_unverified')",(row[0],)).fetchone()[0]
                if live>=int(product_cap): return None
            quota_day=None
            if quota_limit is not None:
                quota_day=day or datetime.now(timezone.utc).date().isoformat()
                cx.execute("INSERT OR IGNORE INTO daily_quotas(day) VALUES(?)",(quota_day,))
                quota=cx.execute("SELECT reserved,succeeded FROM daily_quotas WHERE day=?",(quota_day,)).fetchone()
                if quota[0]+quota[1]>=int(quota_limit): return None
                cx.execute("UPDATE daily_quotas SET reserved=reserved+1 WHERE day=?",(quota_day,))
            changed=cx.execute("UPDATE combos SET status='publishing',reservation_token=?,reserved_at=? WHERE id=? AND status='pending' AND alibaba_product_id IS NULL",(token,now,int(combo))).rowcount
            if changed: cx.execute("INSERT INTO product_reservations(product_key,combo_id,token,reserved_at,quota_day) VALUES(?,?,?,?,?)",(row[0],int(combo),token,now,quota_day))
        return token if changed else None

    @staticmethod
    def _settle_quota(cx, combo, succeeded=False, token=None):
        """Settle the exact quota row claimed; legacy NULL reservations own no row."""
        reservation=cx.execute("SELECT quota_day FROM product_reservations WHERE combo_id=?"+(" AND token=?" if token is not None else ""),(int(combo),token) if token is not None else (int(combo),)).fetchone()
        if reservation and reservation[0] is not None:
            if succeeded:
                cx.execute("UPDATE daily_quotas SET reserved=max(0,reserved-1),succeeded=succeeded+1 WHERE day=?",(reservation[0],))
            else:
                cx.execute("UPDATE daily_quotas SET reserved=max(0,reserved-1) WHERE day=?",(reservation[0],))

    def reconcile(self, combo, confirm=False, now=None):
        with self._db() as cx: row=cx.execute("SELECT * FROM combos WHERE id=?",(int(combo),)).fetchone()
        if not row or row["status"] not in ("publishing","timeout_unverified"): raise ListingError("not_reconcilable","combo is not unverified")
        age=((now or datetime.now(timezone.utc))-datetime.fromisoformat(row["reserved_at"])).total_seconds() if row["reserved_at"] else 0
        if age<3600: raise ListingError("reconcile_too_early","wait at least 60 minutes")
        product=self._call("/icbu/product/list",{"subject":row["title"],"created_after":row["reserved_at"],"page_size":"100"})
        candidates=product.get("items") if isinstance(product,dict) else None
        complete=bool(isinstance(product,dict) and product.get("complete") is True and isinstance(candidates,list))
        if not complete: return {"combo":int(combo),"decision":"ambiguous","applied":False,"dry_run":not confirm}
        with self._db() as cx: source=cx.execute("SELECT data_json FROM listing_products WHERE product_key=?",(row["product_key"],)).fetchone()
        expected=json.loads(source[0]) if source else {}
        exact=[x for x in candidates if " ".join(str(x.get("subject","")).lower().split())==" ".join(row["title"].lower().split()) and str(x.get("category_id"))==str(expected.get("category_id")) and x.get("seller_verified") is True]
        # A product identity saved after schema/add belongs to this reconciliation
        # attempt, so it must remain eligible.  Identities belonging to any other
        # combo still cannot be adopted.
        with self._db() as cx:
            linked={str(x[0]) for x in cx.execute("SELECT alibaba_product_id FROM combos WHERE id<>? AND alibaba_product_id IS NOT NULL",(int(combo),))}
        available=[x for x in exact if str(x.get("id")) not in linked]
        stored_id=str(row["alibaba_product_id"]) if row["alibaba_product_id"] is not None else None
        stored_match=next((x for x in available if str(x.get("id"))==stored_id),None) if stored_id else None
        if stored_match is not None:
            adopted=stored_match
            decision="adopt"
        elif stored_id:
            adopted=None
            decision="release" if not candidates else "ambiguous"
        else:
            adopted=available[0] if len(available)==1 and len(exact)==1 else None
            decision="adopt" if adopted is not None else "release" if not candidates else "ambiguous"
        if confirm and decision!="ambiguous":
            with self._db() as cx:
                if decision=="adopt": cx.execute("UPDATE combos SET status='published',alibaba_product_id=? WHERE id=? AND status IN ('publishing','timeout_unverified')",(str(adopted["id"]),int(combo)))
                else: cx.execute("UPDATE combos SET status='pending',reservation_token=NULL,alibaba_product_id=NULL WHERE id=? AND status IN ('publishing','timeout_unverified')",(int(combo),))
                self._settle_quota(cx,int(combo),succeeded=decision=="adopt")
                cx.execute("DELETE FROM product_reservations WHERE combo_id=?",(int(combo),))
        return {"combo":int(combo),"decision":decision,"applied":bool(confirm and decision!="ambiguous"),"dry_run":not confirm}

    def run(self, confirm=False, workers=3, posts_per_day=20, product_cap=3, call_interval=1.5, publisher=None):
        """Build a fair queue and optionally execute it with per-product serialization."""
        from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
        with self._db() as cx:
            rows=[dict(x) for x in cx.execute("""SELECT c.*,p.ready,(SELECT count(*) FROM combos z WHERE z.product_key=c.product_key AND z.status IN ('published','publishing','timeout_unverified')) live_count FROM combos c JOIN listing_products p ON p.product_key=c.product_key WHERE c.status='pending' AND p.ready=1 ORDER BY live_count,c.product_key,c.id""")]
            today=datetime.now(timezone.utc).date().isoformat(); posted=cx.execute("SELECT count(*) FROM attempts WHERE ok=1 AND step='live' AND substr(created_at,1,10)=?",(today,)).fetchone()[0]
        grouped={}
        for row in rows:
            remaining=max(0,int(product_cap)-row["live_count"])
            if remaining: grouped.setdefault(row["product_key"],[]).append(row)
        for key in grouped: grouped[key]=grouped[key][:max(0,int(product_cap)-grouped[key][0]["live_count"])]
        queue=[]
        while grouped:
            for key in list(grouped):
                queue.append(grouped[key].pop(0))
                if not grouped[key]: del grouped[key]
        queue=queue[:max(0,int(posts_per_day)-posted)]
        if not confirm: return {"dry_run":True,"network_calls":0,"workers":max(1,min(int(workers),3)),"queue_size":len(queue),"queue":[x["id"] for x in queue]}
        if os.environ.get("ALIBABA_SELLER_ALLOW_PUBLISH")!="owner-approved": raise ListingError("publish_not_allowed","ALIBABA_SELLER_ALLOW_PUBLISH=owner-approved is required")
        publisher=publisher or self._publish_combo; run_id=secrets.token_hex(8); results=[]; inflight={}; active=set(); stopped=None; infra_streak=0
        def work(row):
            token=self.claim(row["id"],posts_per_day,product_cap=product_cap)
            if not token: return {"row":row,"token":None,"ok":False,"infra":False,"reason":"claim-refused"}
            try:
                value=publisher(row,token) or {}; return {"row":row,"token":token,"ok":bool(value.get("ok")),"infra":bool(value.get("infra")),"reason":value.get("reason"),"product_id":value.get("product_id"),"detail":value.get("detail")}
            except ListingError as error: return {"row":row,"token":token,"ok":False,"infra":bool(error.ambiguous),"reason":error.code}
            except Exception as error: return {"row":row,"token":token,"ok":False,"infra":False,"reason":type(error).__name__}
        pending=list(queue)
        with ThreadPoolExecutor(max_workers=max(1,min(int(workers),3))) as pool:
            while pending or inflight:
                if not stopped:
                    for row in list(pending):
                        if len(inflight)>=max(1,min(int(workers),3)): break
                        if row["product_key"] in active: continue
                        pending.remove(row); active.add(row["product_key"]); future=pool.submit(work,row); inflight[future]=row
                if stopped and not inflight: break
                if not inflight: break
                done,_=wait(inflight,return_when=FIRST_COMPLETED)
                for future in done:
                    row=inflight.pop(future); active.remove(row["product_key"]); result=future.result(); results.append(result)
                    infra_streak=infra_streak+1 if result["infra"] else 0
                    status="published" if result["ok"] else "timeout_unverified" if result["infra"] else "failed"
                    with self._db() as cx:
                        token=result.get("token")
                        changed=0 if token is None else cx.execute("UPDATE combos SET status=?,alibaba_product_id=COALESCE(?,alibaba_product_id),error=? WHERE id=? AND status='publishing' AND reservation_token=?",(status,result.get("product_id"),result.get("reason"),row["id"],token)).rowcount
                        cx.execute("INSERT INTO attempts(run_id,product_key,combo_id,step,ok,infra,reason,alibaba_product_id,detail,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",(run_id,row["product_key"],row["id"],"live",int(result["ok"]),int(result["infra"]),result.get("reason"),result.get("product_id"),result.get("detail"),datetime.now(timezone.utc).isoformat()))
                        if changed and result["ok"]: self._settle_quota(cx,row["id"],succeeded=True,token=token)
                        elif changed and not result["infra"]: self._settle_quota(cx,row["id"],token=token)
                        if changed and (result["ok"] or not result["infra"]): cx.execute("DELETE FROM product_reservations WHERE combo_id=? AND token=?",(row["id"],token))
                    real=len(results); failures=sum(not x["ok"] and not x["infra"] for x in results)
                    if infra_streak>=3: stopped="infra-x3"
                    elif real>=10 and failures/real>.2: stopped="error-rate"
                    if call_interval: time.sleep(float(call_interval))
        return {"dry_run":False,"run_id":run_id,"queue_size":len(queue),"posted":sum(x["ok"] for x in results),"failed":sum(not x["ok"] and not x["infra"] for x in results),"infra":sum(x["infra"] for x in results),"stopped":stopped,"drained":len(results) if stopped else 0,"not_started":len(pending),"attempts":results}

    def _publish_combo(self, row, token):
        """Live boundary. A claimed combo is never generically retried."""
        with self._db() as cx:
            claimed=cx.execute("SELECT c.*,p.data_json FROM combos c JOIN listing_products p ON p.product_key=c.product_key JOIN product_reservations r ON r.combo_id=c.id AND r.token=c.reservation_token WHERE c.id=? AND c.reservation_token=? AND c.status='publishing'",(row["id"],token)).fetchone()
        if not claimed: raise ListingError("reservation_lost","publish reservation is no longer valid")
        source=json.loads(claimed["data_json"]); config=self._read(self.config_file)
        try: provenance=json.loads(claimed["provenance_json"] or "[]")
        except json.JSONDecodeError: provenance=[]
        current={"product_name_en":{str(source.get("name_en") or "")},"seed_keywords":{str(x) for x in source.get("seed_keywords",[])}}
        if not provenance or any(str(item.get("source_value") or "") not in current.get(item.get("source_field"),set()) for item in provenance):
            raise ListingError("stale_title_provenance","approved title provenance is no longer present in the current source")
        template=config.get("shipping_template_id")
        if not template: raise ListingError("shipping_not_ready","shipping template is required")
        if not source.get("language"): raise ListingError("language_required","workbook language is required")
        template=self._verify_shipping_template(template)
        schema=self._call("/alibaba/icbu/product/schema/get",{"cat_id":source["category_id"],"language":source["language"]})
        if not isinstance(schema,dict) or not schema: raise ListingError("schema_not_verified","a successful online schema/get is required")
        missing=[str(key) for key in schema.get("required",[]) if str(key) not in source.get("attributes",{})]
        if missing: raise ListingError("validation_failed","missing schema attributes: "+", ".join(missing))
        schema_hash=hashlib.sha256(json.dumps(schema,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()).hexdigest()
        original_root=Path(source["image_root"]); company=self.root.parent.resolve(strict=True)
        if original_root.is_symlink(): raise ListingError("invalid_image","approved image root became a symbolic link")
        try: resolved_root=original_root.resolve(strict=True)
        except (OSError,RuntimeError): raise ListingError("invalid_image","approved image root is unavailable") from None
        if not resolved_root.is_dir() or not resolved_root.is_relative_to(company): raise ListingError("invalid_image","approved image root escaped the company directory")
        urls=[]
        for name in source["images"]:
            expected=source.get("image_hashes",{}).get(name)
            raw=self._read_approved_image(resolved_root,name,expected)
            result=self._call("/alibaba/icbu/photobank/upload",multipart=[("file_name",name,None,"text/plain"),("image_bytes",raw,name,mimetypes.guess_type(name)[0] or "application/octet-stream")])
            result=result.get("response_object") or result.get("data") or result
            url=result.get("photobank_url") or result.get("url"); file_id=result.get("file_id") or result.get("fileId")
            if not url or not file_id: raise ListingError("timeout_unverified","photobank result omitted identity",True,True)
            urls.append({"url":url,"file_id":str(file_id)})
        product={"category_id":source["category_id"],"title":claimed["title"],"keywords":[x.strip() for x in claimed["keywords_field"].split(",")],"attributes":source["attributes"],"price_tiers":[{"min_quantity":x["quantity"],"unit_price":x["price"]} for x in source["price_tiers"]],"moq":source["moq"],"description":source.get("description_html") or "","language":source["language"]}
        xml=self._xml(product,urls,template); request=json.dumps({"cat_id":product["category_id"],"xml":xml,"language":source["language"]},separators=(",",":"))
        result=self._call("/icbu/product/schema/add",{"publish_request":request}); data=result.get("data") if isinstance(result,dict) else None
        product_id=(data.get("product_id") or data.get("productId")) if isinstance(data,dict) else None
        product_id=str(product_id or (result.get("product_id") if isinstance(result,dict) else "") or "")
        if not re.fullmatch(r"[A-Za-z0-9_-]+",product_id): raise ListingError("timeout_unverified","publish response omitted product identity",True,True)
        # Store the accepted remote identity before verification.  From this
        # point onward no read error can prove that publication did not occur.
        with self._db() as cx:
            changed=cx.execute("UPDATE combos SET alibaba_product_id=? WHERE id=? AND status='publishing' AND reservation_token=?",(product_id,row["id"],token)).rowcount
        if not changed: raise ListingError("reservation_lost","publish reservation is no longer valid",True,True)
        try: check=self._normalize_product_get(self._call("/icbu/product/get",{"product_id":product_id}))
        except Exception as error:
            raise ListingError("timeout_unverified","remote product identity was stored but readback was not verified",True,True) from error
        if not self._readback_matches(check,claimed["title"],source["category_id"],urls):
            raise ListingError("readback_mismatch","remote product did not confirm title, category, and every image identity",True,True)
        return {"ok":True,"product_id":product_id,"detail":json.dumps({"schema_sha256":schema_hash},separators=(",",":"))}

    @staticmethod
    def _normalize_product_get(response):
        """Remove the gateway envelopes used by /icbu/product/get."""
        value=response
        identity_fields={"title","subject","category_id","categoryId","cat_id","images"}
        while isinstance(value,dict) and not identity_fields.intersection(value):
            nested=next((value.get(key) for key in ("response_object","data","result") if isinstance(value.get(key),dict)),None)
            if nested is None: break
            value=nested
        return value

    @staticmethod
    def _readback_matches(check, title, category_id, images):
        """Require conclusive equality; an omitted readback field is not success."""
        if not isinstance(check,dict): return False
        returned_title=check.get("title",check.get("subject"))
        returned_category=check.get("category_id",check.get("categoryId",check.get("cat_id")))
        returned_images=check.get("images")
        if returned_title!=title or str(returned_category)!=str(category_id) or not isinstance(returned_images,list) or len(returned_images)!=len(images):
            return False
        def identity(item):
            if not isinstance(item,dict): return None
            url=item.get("photobank_url") or item.get("photobankUrl") or item.get("url")
            file_id=item.get("file_id") or item.get("fileId")
            return (str(url),str(file_id)) if url is not None and file_id is not None else None
        actual=[identity(item) for item in returned_images]
        expected=[identity(item) for item in images]
        # product/get does not promise that image arrays preserve schema/add order;
        # compare the complete identity multiset so reordering alone is harmless.
        return all(item is not None for item in actual+expected) and sorted(actual)==sorted(expected)

    def list(self):
        if not self.db_file.exists(): return {"items":[]}
        with self._db() as cx: return {"items":[dict(x) for x in cx.execute("SELECT * FROM products ORDER BY product_key")]}

    def get(self,key):
        if not self.db_file.exists(): raise ListingError("not_found","product not found")
        with self._db() as cx: row=cx.execute("SELECT * FROM products WHERE product_key=?",(key,)).fetchone()
        if not row: raise ListingError("not_found","product not found")
        return dict(row)
