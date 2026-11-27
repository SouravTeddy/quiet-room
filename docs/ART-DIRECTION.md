# The Quiet Room — Art Direction

One sentence: **a Hopper painting that breathes.** The atmosphere is the entire
product; if a frame of it isn't wallpaper-grade, it isn't done.

## Mood references (pull these yourself)
- Edward Hopper, *Nighthawks* — the warm light against urban night, but emptied.
- Rainswept anime city windows — Makoto Shinkai's rain-on-glass stills.
- The final minutes of *Blade Runner 2049*'s blue-grey exteriors vs one amber interior.
- Your own Elara aged-paper warmth, translated from day to night.

## Palette (launch scene: rain on a window, night)
| role | color | use |
|---|---|---|
| Night | `#0B1020` | background, fog |
| Sitter light | `#FFB35C` | the strangers, your own light |
| Lamp | `#FFD9A0` | the one interior light, bottom-left |
| Rain on glass | `#8FA3C7` at 35–80% alpha | cool against warm, never white |
| Copy ink | `#E8E4DA` | the single serif line |
| Dim ink | `#8A94B0` | counters, footnotes |

Warm lights against a cool field is the whole color story. Nothing else may be warm.

## Composition
- Far layer: defocused city bokeh (amber, blue, coral, teal at half-strength) — the
  city is *out there*, you are *in here*.
- Mid: rain on glass, two particle systems (fine mist + slow heavy streaks, slight
  wind). Rain is the clock: it proves time is passing without asking anything of you.
- Near: sitter lights drifting at parallax depths. Elders glow brighter (opacity
  scales with stillness, capped at ~10 min). Your own light is 20% larger, foreground.
- Bottom-left: the lamp, a slow organic flicker (two sine beats, 3.1 and 7.7 rad/s).
- Camera: autonomous sway, ±0.35 on x, ±0.18 on y, ~10 s periods. The room breathes
  so the user never has to. **No mouse parallax — the mouse is the enemy.**

## The three moments
1. **Light-out (loss)**: over 1.4 s the light dims to zero and sinks half a unit,
   like an ember falling. A bell fifth (C5+G5, 1.8 s decay). Never red, never a buzzer.
   Loss must feel gentle enough that people sit again.
2. **Milestone (lasting)**: at 10:00 the rain visibly softens (speed ×0.45, filter
   closes 1400→700 Hz). At 30:00 (scene 2 note) a distant train passes: a light sweep
   and low rumble. The room rewards you for the only thing it asks.
3. **The long minute (communion)**: once daily, 60 s. Exposure eases +0.9, every
   light blooms ×1.6, a three-note chord (C4 E4 G4) swells and decays across the
   minute. This is the screenshot moment — schedule posts around it.

## Typography
Two faces only, same family logic as Elara:
- **Playfair Display, italic** — the one-line voice of the room
  ("5,231 people are here. don't do anything." / "you lasted 14:32."). Lowercase.
  Never more than one serif line on screen at once.
- **Monospace (system mono)** — counters and stats, 11–13 px, letter-spacing 0.12em,
  dim ink. The machine voice under the poem.
Buttons: pill, hairline border `rgba(232,228,218,.35)`, italic serif, no fills.

## Sound
- Rain: procedural brown noise → lowpass 1400 Hz, slow swell in over 3 s, occasional
  droplet plinks (randomized sines 1.8–4.2 kHz, 90 ms). Drop-in `rain.mp3` supported —
  record real rain on your own window if you can; authenticity reads.
- No music. The chime and the long-minute chord are the only composed sounds.

## The share card (what spreads)
1200×630 PNG, scene snapshot with a bottom gradient, then:
- duration in large italic serif (lamp color),
- "still, with N strangers" in italic serif (ink),
- "calmer than P% of today's visitors" and the bare URL in mono (dim).
The card is a humblebrag postcard from a place the viewer can't picture — that's the
click. Dark frames with one warm light outperform busy cards on every feed.

## Craft bar / definition of done
- 60 fps on a 3-year-old phone in lite mode; full mode on anything decent.
- Every motion loop is drift-level slow. If any element reads as "animated", slow it down.
- First paint to "inside the room" under 3 seconds on 4G.
- A stranger shown one frame, with no context, should say: "what is this place?"
