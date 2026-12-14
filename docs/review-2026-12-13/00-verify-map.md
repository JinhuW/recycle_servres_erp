# Verifier ID map (Phase 2, 12 verifiers launched)
P1..P8 payments backend: P1=F1-1 transfer passthrough flips on link; P2=F1-2 autoPair joined txn; P3=F1-3 passthrough_manual survives move; P4=F2-1 drawer toggle on lone txn; P5=F1-4 partial join no tombstone; P6=F1-5 hasMatch display amount; P7=F1-6 join target before lock; P8=F1-7 numeric paymentNo 1e21
Q1..Q5 payments frontend: Q1 stale reload; Q2 Link popover clip; Q3 RS-706 ask after non-commission; Q4 drawer not cleared on unpin; Q5 pay-drawer width
S1..S8 found stock: S1 Sold found lot reuse phantom (=F7-1 too); S2 dashboard/profile commission; S3 cascade delete; S4 lock order deadlock; S5 SO editor double find; S6 qty input 13; S7 line_found sellOrder to purchaser; S8 home count/category
O1..O5 orders: O1 Review stockQty Sold; O2 apply count stale stock; O3 serial zeroing 400; O4 inventory PATCH Sold qty; O5 mobile draft expectQty
M1..M6 mcp sql: M1 memory exhaustion; M2 error message size; M3 WM-5 half; M4 builder filter literals; M5 0297 comments found lots; M6 service client bridged scopes
B1..B8 bridged/wechat: B1 list_activity counts leak; B2 r.get cap list_reddit_leads; B3 get_purchase_order SO data; B4 inventory list ebay; B5 wechat_refresh_day scope; B6 refresh midnight; B7 9999-12-31; B8 since UTC
F1..F6 fleet: F1 unpark race; F2 exhausted unlisted; F3 unseal breaks claims; F4 assign gate before unseal; F5 last_seen bump; F6 healthy chip
C1..C4 catalog: C1 photo queue 503; C2 >40MP 503; C3 scrub ai_env_imported; C4 IPv6 /64 trapped cap
E1..E6 ebay: E1 0299 backfill; E2 LAST_TOKEN_DIGITS; E3 cancellation one row; E4 multi-unit regex; E5 live-item protection; E6 NOT_LISTED
R1..R6 reddit/ai: R1 poReview URLs; R2 candidate block live; R3 failing_since idle; R4 403 limit_source; R5 404 run-wide; R6 key removal marker
T1..T6 fbchat/devbar/actions: T1 bot takeover overlap; T2 0298 drop constraint; T3 dev bar covers; T4 archive save patch; T5 touched(); T6 uptime slot drift
K1..K8 conventions
