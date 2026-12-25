-- Inputs contain one effective record per business line. Aggregate independently.
-- A missing feed/measure stays NULL until the business certifies full coverage.
WITH hours AS (
  SELECT tenant, department, period, sum(minutes)::BIGINT AS minutes
  FROM approved_work GROUP BY tenant, department, period
), sales AS (
  SELECT tenant, department, period, sum(cents)::BIGINT AS sales_cents
  FROM confirmed_sales GROUP BY tenant, department, period
), costs AS (
  SELECT tenant, department, period, sum(cents)::BIGINT AS payroll_cents
  FROM payroll_costs GROUP BY tenant, department, period
)
SELECT tenant, department, period, minutes, sales_cents, payroll_cents
FROM hours
FULL OUTER JOIN sales USING (tenant, department, period)
FULL OUTER JOIN costs USING (tenant, department, period)
