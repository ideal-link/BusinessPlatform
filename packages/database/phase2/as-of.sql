-- Query only data known by the cutoff; select the latest visible revision first.
CREATE OR REPLACE TEMP VIEW live_lines AS
WITH visible AS (
  SELECT r.* FROM received r
  JOIN event_clock k USING (tenant,event_id)
  JOIN scope s USING (tenant)
  WHERE k.known_at <= s.cutoff
  QUALIFY row_number() OVER (PARTITION BY tenant,doc ORDER BY revision DESC)=1
)
SELECT d.tenant,d.doc,d.employee_id,l.line_id,l.work_day,l.minutes
FROM visible d JOIN versions l USING(tenant,event_id)
WHERE d.state='approved';

-- Effective on the start date, up to but not including the next start.
-- Within one effective day the last known correction wins.
CREATE OR REPLACE TEMP VIEW approved_work AS
WITH visible AS (
  SELECT a.* FROM assignment a JOIN scope s USING(tenant)
  WHERE a.known_at<=s.cutoff
  QUALIFY row_number() OVER (PARTITION BY a.tenant,a.employee,a.work_day ORDER BY a.known_at DESC)=1
)
SELECT w.tenant,a.department,strftime(w.work_day,'%Y-%m') AS period,w.minutes,w.line_id
FROM live_lines w ASOF LEFT JOIN visible a
ON w.tenant=a.tenant AND w.employee_id=a.employee AND w.work_day>=a.work_day;

-- Credit the department on each sale and payroll allocation, even after staff transfers.
CREATE OR REPLACE TEMP VIEW confirmed_sales AS
SELECT tenant,department,strftime(work_day,'%Y-%m') AS period,cents
FROM sale JOIN scope USING(tenant) WHERE known_at<=cutoff;

CREATE OR REPLACE TEMP VIEW payroll_costs AS
SELECT tenant,department,strftime(work_day,'%Y-%m') AS period,cents
FROM pay JOIN scope USING(tenant) WHERE known_at<=cutoff;
