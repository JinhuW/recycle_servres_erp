DD-1 sql.ts:339 erp_sql result fully loaded into Node before size cap; first row unbounded -> heap OOM crashes ERP. RS-685 high
DD-2 0296:143 no temp_file_limit/work_mem -> temp disk fill / backend OOM on prod Postgres. RS-685 medium
DD-3 (=ORD-B) patch.ts:683
DD-4 sql.ts:440 audit log keeps 4000 of 20000 chars. RS-685 medium
