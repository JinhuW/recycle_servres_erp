WX-1 DesktopActions.tsx:73 doMove returns early when card not in board items -> archive reopen / out-of-filter card status change silently no-op. RS-654 high
WX-2 home_page pages.tsx:364 (branch, not deployed) trapped bot submissions now sent to Formspree each time -> spam emails, quota drain. b859a9d medium
WX-3 scrub.sql:3 public_catalog token (plaintext workspace_settings) copied to dev nightly; not scrubbed. RS-668 medium
WX-4 publicForms.ts:380 trapped daily cap 50 global; one bot exhausts -> real trapped leads dropped. RS-642 low
WX-5 check.sh:74 telegram dead alert window %86400<300 can miss -> silent for a day. RS-628 low
WX-6 wechatMarket.ts:80 partial vs full push race (FOR UPDATE + DELETE/INSERT) -> full day replaced. RS-641 low
WX-7 labelPrinter.ts:296 follower reports failure for a label the owner later prints -> duplicate print. RS-627 low
