"""The single application-service API used by both CLI and MCP."""
from datetime import datetime, timezone
import hashlib, json, shutil, uuid
from pathlib import Path
from .store import Store
from .money import total
from .extract import extract
from .transports import deliver
from .official import STATUS as OFFICIAL_STATUS
from .flows import validate as validate_flow

class OpsError(Exception):
    def __init__(self,code,message,retryable=False): self.error={"code":code,"message":message,"retryable":retryable}; super().__init__(message)

def now(): return datetime.now(timezone.utc).isoformat()
def uid(prefix): return prefix+"_"+uuid.uuid4().hex[:16]
def public_case(x): return {k:v for k,v in x.items() if k!="body"}

class SellerOps:
    def __init__(self,company_id):
        if not company_id: raise OpsError("company_required","company_id is required")
        try: self.s=Store(company_id)
        except ValueError as e: raise OpsError("invalid_company",str(e))
        self.company_id=company_id
    def _get(self,k,i):
        x=self.s.get(k,i)
        if not x: raise OpsError("not_found",f"{k} not found")
        return x
    def _idem(self,kind,key,payload,create):
        if not key: raise OpsError("idempotency_required","idempotency_key is required")
        fp=hashlib.sha256(json.dumps(payload,sort_keys=True,separators=(",",":"),ensure_ascii=False).encode()).hexdigest()
        row=self.s.cx.execute("SELECT fingerprint,object_id FROM idempotency WHERE kind=? AND key=?",(kind,key)).fetchone()
        if row:
            if row[0]!=fp: raise OpsError("idempotency_conflict","key was used with different content")
            return dict(self._get(kind,row[1]),duplicate=True)
        obj=create(); self.s.put(kind,obj["id"],obj)
        self.s.cx.execute("INSERT INTO idempotency VALUES(?,?,?,?)",(kind,key,fp,obj["id"])); self.s.cx.commit(); return dict(obj,duplicate=False)
    def company_init(self, **a):
        existing=self.s.get("company",self.company_id)
        if existing:return dict(existing,duplicate=True)
        return self.s.put("company",self.company_id,{"id":self.company_id,"created_at":now()})
    def company_get(self,**a): return self._get("company",self.company_id)
    def doc_add(self,file,kind,title,idempotency_key=None,**a):
        if kind not in ("brochure","proposal","other"): raise OpsError("invalid_kind","invalid document kind")
        source=Path(file); data=source.read_bytes(); digest=hashlib.sha256(data).hexdigest()
        key=idempotency_key or digest
        def create():
            oid=uid("doc"); target=self.s.directory/(oid+source.suffix.lower()); target.write_bytes(data)
            return {"id":oid,"kind":kind,"title":title,"sha256":digest,"file":str(target),"created_at":now()}
        return self._idem("doc",key,{"sha256":digest,"kind":kind,"title":title},create)
    def doc_list(self,**a): return {"items":self.s.list("doc")}
    def doc_get(self,doc_id,**a): return self._get("doc",doc_id)
    def doc_remove(self,doc_id,**a): self._get("doc",doc_id); self.s.remove("doc",doc_id); return {"id":doc_id,"removed":True}
    def doc_send(self,case_id,doc_id,idempotency_key=None,confirm_token=None,send=False,**a):
        self._get("case",case_id); doc=self._get("doc",doc_id); key=idempotency_key or case_id+":"+doc["sha256"]
        payload={"case_id":case_id,"doc_id":doc_id,"sha256":doc["sha256"]}
        return self._idem("delivery",key,payload,lambda:dict(deliver(self.s,"send-file",payload,confirm_token,send),id=uid("delivery"),kind="document"))
    def case_ingest(self,inquiry_id,cid,message_id,sender,timestamp,body,product_ids=None,**a):
        if self.s.cx.execute("SELECT 1 FROM messages WHERE message_id=?",(message_id,)).fetchone(): return {"processed":0,"duplicate":True}
        ik=inquiry_id+":"+cid; row=self.s.cx.execute("SELECT case_id FROM messages WHERE inquiry_key=? LIMIT 1",(ik,)).fetchone(); case_id=row[0] if row else uid("case")
        case=self.s.get("case",case_id) or {"id":case_id,"inquiry_id":inquiry_id,"cid":cid,"status":"open","created_at":now(),"message_count":0,"product_ids":[]}
        case["message_count"]+=1; case["updated_at"]=timestamp; case["product_ids"]=sorted(set(case["product_ids"]+(product_ids or [])))
        self.s.cx.execute("INSERT INTO messages VALUES(?,?,?,?,?)",(message_id,ik,case_id,body,json.dumps({"sender":sender,"timestamp":timestamp}))); self.s.cx.commit(); self.s.put("case",case_id,case)
        return {"processed":1,"case":public_case(case)}
    def case_get(self,case_id,**a): return public_case(self._get("case",case_id))
    def case_list(self,status=None,page=1,page_size=50,**a):
        rows=[public_case(x) for x in self.s.list("case") if not status or x["status"]==status]; start=(int(page)-1)*int(page_size); return {"items":rows[start:start+int(page_size)],"total":len(rows),"page":int(page)}
    def field_define(self,key,label,question,patterns,idempotency_key=None,**a):
        obj={"id":key,"key":key,"label":label,"question":question,"patterns":patterns}; return self._idem("field",idempotency_key or key,obj,lambda:obj)
    def case_extract(self,case_id,**a):
        self._get("case",case_id); bodies=[r[0] for r in self.s.cx.execute("SELECT body FROM messages WHERE case_id=? ORDER BY rowid",(case_id,))]
        return extract(bodies,self.s.list("field"))
    def reply_draft(self,case_id,template=None,fields=None,**a):
        info=self.case_extract(case_id); wanted=set(fields or info["fields_missing"]); definitions={x["key"]:x for x in self.s.list("field")}
        questions=[definitions[x]["question"] for x in info["fields_missing"] if x in wanted and x in definitions]
        return {"case_id":case_id,"text":((template+" ") if template else "")+" ".join(questions),"asked_fields":[x for x in info["fields_missing"] if x in wanted],"needsReview":False}
    def reply_send(self,case_id,text,idempotency_key,confirm_token=None,send=False,**a):
        self._get("case",case_id); payload={"case_id":case_id,"text":text}
        return self._idem("delivery",idempotency_key,payload,lambda:dict(deliver(self.s,"reply",payload,confirm_token,send),id=uid("delivery"),kind="reply"))
    def order_draft_create(self,case_id,items,shipping_fee,incoterm,valid_until,idempotency_key,total_amount=None,**a):
        self._get("case",case_id)
        try: computed=total(items,shipping_fee)
        except ValueError as e: raise OpsError("invalid_money",str(e))
        if total_amount and total_amount!=computed: raise OpsError("total_mismatch","provided total does not match")
        payload={"case_id":case_id,"items":items,"shipping_fee":shipping_fee,"incoterm":incoterm,"valid_until":valid_until,"total":computed}
        return self._idem("order",idempotency_key,payload,lambda:dict(payload,id=uid("order"),created_at=now(),official=OFFICIAL_STATUS))
    def order_draft_get(self,order_id,**a): return self._get("order",order_id)
    def order_draft_list(self,case_id=None,**a): return {"items":[x for x in self.s.list("order") if not case_id or x["case_id"]==case_id]}
    def quote_create(self,order_id,valid_until,idempotency_key,**a):
        order=self._get("order",order_id)
        try: computed=total(order["items"],order["shipping_fee"])
        except ValueError as e: raise OpsError("invalid_money",str(e))
        if computed!=order["total"]: raise OpsError("total_mismatch","order snapshot total mismatch")
        payload={"order_id":order_id,"valid_until":valid_until,"order_snapshot":order,"total":computed}
        return self._idem("quote",idempotency_key,payload,lambda:dict(payload,id=uid("quote"),link="seller-ops://quote/"+order_id,official=OFFICIAL_STATUS,created_at=now()))
    def quote_get(self,quote_id,**a): return self._get("quote",quote_id)
    def quote_list(self,order_id=None,**a): return {"items":[x for x in self.s.list("quote") if not order_id or x["order_id"]==order_id]}
    def flow_create(self,name,match=None,idempotency_key=None,**a):
        payload={"name":name,"match":match or {},"steps":[]}
        return self._idem("flow",idempotency_key or name,payload,lambda:dict(payload,id=uid("flow"),version=1,active=False,created_at=now()))
    def flow_get(self,flow_id,**a): return self._get("flow",flow_id)
    def flow_list(self,**a): return {"items":self.s.list("flow")}
    def _flow_edit(self,flow_id,edit):
        flow=self._get("flow",flow_id); edit(flow); flow["version"]+=1; flow["active"]=False; self.s.put("flow",flow_id,flow); return flow
    def flow_step_add(self,flow_id,kind,config=None,index=None,**a):
        step={"id":uid("step"),"kind":kind,"config":config or {}}
        return self._flow_edit(flow_id,lambda f:f["steps"].insert(len(f["steps"]) if index is None else int(index),step))
    def flow_step_update(self,flow_id,step_id,kind=None,config=None,**a):
        def edit(f):
            step=next((x for x in f["steps"] if x["id"]==step_id),None)
            if not step: raise OpsError("not_found","step not found")
            if kind is not None: step["kind"]=kind
            if config is not None: step["config"]=config
        return self._flow_edit(flow_id,edit)
    def flow_step_move(self,flow_id,step_id,index,**a):
        def edit(f):
            candidates=[x for x in f["steps"] if x["id"]==step_id]
            if not candidates: raise OpsError("not_found","step not found")
            f["steps"].remove(candidates[0]); f["steps"].insert(int(index),candidates[0])
        return self._flow_edit(flow_id,edit)
    def flow_step_remove(self,flow_id,step_id,**a):
        return self._flow_edit(flow_id,lambda f:f.update(steps=[x for x in f["steps"] if x["id"]!=step_id]))
    def flow_validate(self,flow_id,**a): return validate_flow(self._get("flow",flow_id))
    def flow_activate(self,flow_id,**a):
        flow=self._get("flow",flow_id); check=validate_flow(flow)
        if not check["valid"]: raise OpsError("invalid_flow","flow validation failed")
        for other in self.s.list("flow"):
            if other["active"]: other["active"]=False; self.s.put("flow",other["id"],other)
        flow["active"]=True; self.s.put("flow",flow_id,flow); return flow
    def flow_deactivate(self,flow_id,**a):
        flow=self._get("flow",flow_id); flow["active"]=False; self.s.put("flow",flow_id,flow); return flow
    def flow_run_event(self,event,max_retries=3,**a):
        ingested=self.case_ingest(**event)
        if ingested["processed"]==0:return {"processed":0,"runs_created":0,"deliveries":0}
        case_id=ingested["case"]["id"]; flows=[x for x in self.s.list("flow") if x["active"]]
        if not flows:return {"processed":1,"runs_created":0,"case_id":case_id}
        flow=flows[0]; actions=[]; state="completed"
        for step in flow["steps"]:
            kind=step["kind"]; cfg=step["config"]
            if kind=="ask_missing": actions.append({"step_id":step["id"],"result":self.reply_draft(case_id,fields=cfg.get("fields"))})
            elif kind=="send_document": actions.append({"step_id":step["id"],"result":self.doc_send(case_id,cfg["doc_id"])})
            elif kind=="wait_for_reply": state="waiting"; actions.append({"step_id":step["id"],"next_action":cfg}); break
            elif kind in ("notify","assign","follow_up"): actions.append({"step_id":step["id"],"result":{"mock":True,**cfg}})
            else: actions.append({"step_id":step["id"],"result":{"planned":kind,"config":cfg}})
        run={"id":uid("run"),"flow_id":flow["id"],"case_id":case_id,"event_id":event["message_id"],"state":state,"steps":actions,"created_at":now()}; self.s.put("run",run["id"],run)
        return {"processed":1,"runs_created":1,"run":run}
    def run_get(self,run_id,**a): return self._get("run",run_id)
    def run_list(self,case_id=None,**a): return {"items":[x for x in self.s.list("run") if not case_id or x["case_id"]==case_id]}
    def case_timeline(self,case_id,**a):
        self._get("case",case_id); return {"case_id":case_id,"runs":self.run_list(case_id)["items"]}
    def analytics_summary(self,start,end,ad_report_path=None,**a):
        orders=self.s.list("order"); quotes=self.s.list("quote"); totals={}
        for x in orders:
            t=x["total"]; totals[t["currency"]]=str(__import__('decimal').Decimal(totals.get(t["currency"],"0"))+__import__('decimal').Decimal(t["amount"]))
        ads=None
        if ad_report_path: ads=json.loads(Path(ad_report_path).read_text())
        return {"period":{"start":start,"end":end},"source":"seller_ops SQLite","inquiries":len(self.s.list("case")),"responses":len([x for x in self.s.list("delivery") if x["kind"]=="reply"]),"orders":len(orders),"quotes":len(quotes),"amounts":totals,"ads":{"source":ad_report_path,"data":ads,"partial":True,"attribution":"only explicit campaign/product matches"} if ad_report_path else None}

def call(name,args):
    args=dict(args); company=args.pop("company_id",None)
    try:
        service=SellerOps(company); fn=getattr(service,name,None)
        if not fn or name.startswith("_"): raise OpsError("unknown_operation",name)
        return {"ok":True,"result":fn(**args)}
    except OpsError as e: return {"ok":False,"error":e.error}
    except (TypeError,ValueError,OSError,PermissionError) as e: return {"ok":False,"error":{"code":"invalid_request","message":str(e),"retryable":False}}
