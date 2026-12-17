PRAGMA foreign_keys=ON;
CREATE TABLE analysis_run(scope TEXT, run TEXT, raw_version TEXT NOT NULL, model TEXT NOT NULL, rules TEXT NOT NULL, state TEXT CHECK(state IN ('running','partial','ready','failed')), PRIMARY KEY(scope,run));
CREATE TABLE buyer_snapshot(scope TEXT, run TEXT, buyer TEXT, first_month TEXT NOT NULL, country TEXT NOT NULL DEFAULT 'unknown', level TEXT, observed_at TEXT, level_source TEXT, qualified INTEGER CHECK(qualified IN (0,1)), label_state TEXT NOT NULL, input_hash TEXT NOT NULL, PRIMARY KEY(scope,run,buyer), FOREIGN KEY(scope,run) REFERENCES analysis_run);
CREATE TABLE label_cache(scope TEXT, buyer TEXT, input_hash TEXT, model TEXT, rules TEXT, checked_json TEXT NOT NULL CHECK(json_valid(checked_json)), PRIMARY KEY(scope,buyer,input_hash,model,rules));
CREATE TABLE evidence(scope TEXT, run TEXT, buyer TEXT, event TEXT, raw_ref TEXT NOT NULL, occurred_at TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('ledger','ai','review')), stage INTEGER CHECK(stage BETWEEN 1 AND 8), verdict TEXT NOT NULL CHECK(verdict IN ('confirmed','inferred','unknown')), kind TEXT NOT NULL, PRIMARY KEY(scope,run,buyer,event), FOREIGN KEY(scope,run,buyer) REFERENCES buyer_snapshot);
CREATE TABLE marketing_fact(scope TEXT,run TEXT,raw_ref TEXT,day TEXT,channel TEXT,campaign TEXT,currency TEXT,cost_minor INTEGER,impressions INTEGER,clicks INTEGER,visits INTEGER,PRIMARY KEY(scope,run,raw_ref),FOREIGN KEY(scope,run) REFERENCES analysis_run);
CREATE TABLE attribution(scope TEXT,run TEXT,raw_ref TEXT,buyer TEXT,action TEXT,event TEXT,PRIMARY KEY(scope,run,event),FOREIGN KEY(scope,run,raw_ref) REFERENCES marketing_fact, FOREIGN KEY(scope,run,buyer) REFERENCES buyer_snapshot);
CREATE VIEW reached AS SELECT scope,run,buyer,stage,min(occurred_at) AS first_at,max(verdict='confirmed') AS confirmed FROM evidence WHERE stage IS NOT NULL AND verdict!='unknown' GROUP BY scope,run,buyer,stage;
CREATE VIEW monthly_country AS SELECT scope,run,first_month,country,stage,count(*) AS total,sum(qualified IS 1) AS qualified_count,sum(qualified IS NULL) AS pending,sum(confirmed) AS confirmed_count FROM buyer_snapshot JOIN reached USING(scope,run,buyer) GROUP BY scope,run,first_month,country,stage;

CREATE TABLE scopes(scope TEXT PRIMARY KEY,customer TEXT NOT NULL,account TEXT NOT NULL,job TEXT,UNIQUE(account,customer));
CREATE TABLE ledger_page(scope TEXT REFERENCES scopes, seq INTEGER, payload TEXT NOT NULL CHECK(json_valid(payload)), PRIMARY KEY(scope,seq));
CREATE TABLE dashboard_snapshot(scope TEXT,run TEXT,payload TEXT NOT NULL CHECK(json_valid(payload)),PRIMARY KEY(scope,run),FOREIGN KEY(scope,run) REFERENCES analysis_run);
PRAGMA user_version=1;
