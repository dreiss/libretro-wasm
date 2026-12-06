; A tiny NES program whose memory, picture, and sound
; react to the joypad in simple, predictable ways.
; Assembled by test/smoke.mjs with ca65 and ld65 (from cc65).
;
; Every frame, during vblank, it:
;   - stores the joypad byte (read from $4016) at $0010,
;     and controller 2's (read from $4017) at $0018,
;     counts frames at $0012 and new presses of B at $0014;
;   - sets the backdrop color, from a table indexed by
;     A (1), Select (2), and Start (4):
;     black, red, green, yellow, blue, magenta, cyan, white.
;     The background tiles are transparent (showing the backdrop)
;     at x = 64..191 and black elsewhere,
;     so only the middle half of each line shows the color;
;   - plays a square wave on pulse channel 1 while B is held:
;     16 steps of 56 CPU cycles each (timer 55, plus 1), so about 2 kHz,
;     or steps of 28 cycles (about 4 kHz) while Up is also held.

.setcpu "6502"
.smart -

joy     = $10   ; byte: joypad bits as read from $4016
frames  = $12   ; word: frames since start
presses = $14   ; word: new presses of B
prev    = $16   ; byte: last frame's joypad bits
joy2    = $18   ; byte: controller 2's joypad bits as read from $4017

; Joypad bits, in the order they are read: A B Select Start Up Down Left Right
JOY_A      = $80
JOY_B      = $40
JOY_SELECT = $20
JOY_START  = $10
JOY_UP     = $08

PERIOD      = 55   ; pulse timer: 1789773 / (16 * 56) = 1997.5 Hz
PERIOD_UP   = 27   ; 1789773 / (16 * 28) = 3995.0 Hz

.segment "HEADER"
  .byte "NES", $1A
  .byte 1           ; 16 KiB of PRG ROM
  .byte 1           ; 8 KiB of CHR ROM
  .byte $00         ; mapper 0 (NROM), horizontal mirroring
  .byte $00
  ; The rest is zero.

.segment "CODE"

reset:
  sei
  cld
  ldx #$40
  stx $4017         ; no APU frame interrupt
  ldx #$FF
  txs
  inx
  stx $2000         ; no NMI yet
  stx $2001         ; rendering off while setting up
  stx $4010         ; no DMC interrupt
  stx $4015         ; all sound channels off

  bit $2002
: bit $2002         ; wait for the PPU to warm up: two vblanks
  bpl :-

  ; Clear our variables ($00-$FF of RAM).
  lda #$00
  tax
: sta $00,x
  inx
  bne :-

: bit $2002
  bpl :-

  ; Background palette 0: backdrop black, color 1 black.
  lda #$3F
  sta $2006
  lda #$00
  sta $2006
  lda #$0F
  sta $2007
  sta $2007

  ; Nametable 0: 30 rows of 8 black tiles (tile 1), 16 transparent
  ; tiles (tile 0), and 8 black tiles. Then the attribute table, all
  ; palette 0.
  lda #$20
  sta $2006
  lda #$00
  sta $2006
  ldy #30
@row:
  lda #$01
  ldx #8
: sta $2007
  dex
  bne :-
  lda #$00
  ldx #16
: sta $2007
  dex
  bne :-
  lda #$01
  ldx #8
: sta $2007
  dex
  bne :-
  dey
  bne @row
  lda #$00
  ldx #64
: sta $2007
  dex
  bne :-

  ; Pulse 1: 50% duty, constant full volume, no length counter
  ; or sweep. It is enabled (in $4015) while B is held.
  lda #$BF
  sta $4000
  lda #$08
  sta $4001
  lda #PERIOD
  sta $4002

  jsr set_scroll
  lda #$0A
  sta $2001         ; background on, including the leftmost 8 pixels

forever:
  jmp forever

nmi:
  pha
  txa
  pha
  tya
  pha

  ; Read both joypads: strobe, then 8 bits from each, A first.
  lda #$01
  sta $4016
  lda #$00
  sta $4016
  ldx #8
: lda $4016
  lsr a
  rol joy
  lda $4017
  lsr a
  rol joy2
  dex
  bne :-

  inc frames
  bne :+
  inc frames+1
:

  ; Backdrop color from A, Select, and Start.
  ldx #0
  lda joy
  bpl :+            ; A is bit 7
  inx
: and #JOY_SELECT
  beq :+
  inx
  inx
: lda joy
  and #JOY_START
  beq :+
  inx
  inx
  inx
  inx
: bit $2002
  lda #$3F
  sta $2006
  lda #$00
  sta $2006
  lda colors,x
  sta $2007
  jsr set_scroll

  ; Sound: pulse 1 on when B is pressed, off when released.
  lda joy
  eor prev
  and #JOY_B
  beq @pitch
  lda joy
  and #JOY_B
  beq @release
  lda #$01
  sta $4015
  lda #$08
  sta $4003         ; load the length counter (halted), timer high bits 0;
                    ; this restarts the waveform
  inc presses
  bne @pitch
  inc presses+1
  jmp @pitch
@release:
  lda #$00
  sta $4015

@pitch:
  ; Pulse 1 pitch: period 55, or 27 with Up.
  ldx #PERIOD
  lda joy
  and #JOY_UP
  beq :+
  ldx #PERIOD_UP
: stx $4002

  lda joy
  sta prev

  pla
  tay
  pla
  tax
  pla
  rti

; After writing $2006, point the PPU back at nametable 0, scroll 0,
; with the frame interrupt (NMI) on.
set_scroll:
  lda #$00
  sta $2005
  sta $2005
  lda #$80
  sta $2000
  rts

irq:
  rti

.segment "RODATA"

; Backdrop colors (NES palette indexes) for A (1), Select (2), Start (4).
colors:
  .byte $0F         ; black
  .byte $16         ; red
  .byte $1A         ; green
  .byte $28         ; yellow
  .byte $12         ; blue
  .byte $14         ; magenta
  .byte $1C         ; cyan
  .byte $30         ; white

.segment "VECTORS"
  .word nmi
  .word reset
  .word irq

.segment "CHARS"
  ; Tile 0: transparent (color 0). Tile 1: solid color 1.
  .res 16, $00
  .res 8, $FF
  .res 8, $00
