-- One record per delivered document version. This demo uses full snapshots.
CREATE TABLE IF NOT EXISTS received (
  tenant VARCHAR NOT NULL, event_id VARCHAR NOT NULL,
  doc VARCHAR NOT NULL, revision INTEGER NOT NULL, state VARCHAR NOT NULL,
  department VARCHAR NOT NULL, employee_id VARCHAR NOT NULL, digest VARCHAR NOT NULL,
  PRIMARY KEY(tenant,event_id), UNIQUE(tenant,doc,revision)
);
CREATE TABLE IF NOT EXISTS versions (
  tenant VARCHAR NOT NULL, event_id VARCHAR NOT NULL, line_id VARCHAR NOT NULL,
  work_day DATE NOT NULL, minutes INTEGER NOT NULL CHECK (minutes > 0),
  PRIMARY KEY(tenant,event_id,line_id)
);
-- Select the newest version BEFORE testing for cancellation.
CREATE OR REPLACE VIEW current_overtime AS
WITH current_doc AS (
  SELECT * FROM received
  QUALIFY row_number() OVER (PARTITION BY tenant,doc ORDER BY revision DESC)=1
)
SELECT d.tenant,d.doc,d.employee_id,d.department,d.revision,l.line_id,l.work_day,l.minutes
FROM current_doc d JOIN versions l USING (tenant,event_id)
WHERE d.state='approved';
CREATE OR REPLACE VIEW monthly_overtime AS
SELECT tenant,department,strftime(work_day,'%Y-%m') AS period,
       SUM(minutes)::INTEGER AS minutes
FROM current_overtime
GROUP BY tenant,department,period;

-- Legacy events without a source timestamp can still feed the snapshot view.
-- As-of reports require a trusted source time and reject undated entries.
CREATE TABLE IF NOT EXISTS event_clock (
  tenant VARCHAR NOT NULL, event_id VARCHAR NOT NULL, known_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(tenant,event_id)
);
