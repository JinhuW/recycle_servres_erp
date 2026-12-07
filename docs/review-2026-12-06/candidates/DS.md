DS-1 tokens.css:296 .btn.ghost:hover:not(:disabled) (0,4,0) beats .sel-bar .btn.ghost:hover (tokens.css loads after desktop.css) -> near-white bg + white text on sel-bar; bc-editbtn hover. RS-687 high
DS-2 tokens.css:266 .btn min-height 32 beats .pk-printer-btn 44 -> label printer controls 32px. RS-687 high
DS-3 tokens.css:281 focus-visible outline none + accent-soft ring ~1.1:1 contrast; status-chip lost 2px accent outline. RS-687 medium
DS-4 tokens.css:297 .btn.sm min-height 26 / padding 0 8px overrides compact icon buttons & inline heights. RS-687 medium
DS-5 desktop.css:1481 max-width:100% moved into :focus-within -> settings search overflows at rest. RS-687 medium
DS-6 desktop.css:647 card-title/sub sizes, toast/sel-bar radius contradict DESIGN.md. RS-687 low
DS-7 phone.css:904 bottom sheets shadow now downward (shadow-lg). RS-687 low
