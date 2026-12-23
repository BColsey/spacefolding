<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="wordmark/lockup-light.svg">
    <img src="wordmark/lockup-dark.svg" width="468" height="124" alt="space folding, a tool by nebnet">
  </picture>
</p>

Space Folding's name, logo, colours and the rules for using them. Read this before you change how the project looks, add a screen, or put the name on something new.

- [The idea](#the-idea)
- [Name](#name)
- [Logo](#logo)
- [The living logo](#the-living-logo)
- [Colour](#colour)
- [Type](#type)
- [The Nebnet family](#the-nebnet-family)
- [What's in this folder](#whats-in-this-folder)

## The idea

The name already contains the image: a fold in space. The mark is a flat sheet of space with one corner folded in along a crease. The corner that travelled is the one bright thing, and it glows where it landed. An orbit of points turns around the sheet, and a few strays drift through.

A fold is also what the tool does. It takes a repository too large to hold in a prompt and folds it down to the few files an agent needs. The mark shows the fold, not the files.

## Name

- **Space Folding**, two words with capital S and F, in prose and on nebnet.tech.
- **space folding**, lowercase, in the wordmark only.
- The repository, the npm package and the CLI stay `spacefolding`, one word. Do not rename them for the brand.
- The existing technical documentation says "Spacefolding" in running text. New brand-facing text says "Space Folding". Neither is wrong; the wordmark is what the brand owns.
- Space Folding is a tool by Nebnet. Where there is room, the lockup says so: "space folding, a tool by nebnet".
- **Tagline:** The local-first context-engineering engine for coding agents.
- **Status:** building.

## Logo

The logo is a living cloud of about 9,000 points: a square sheet, densest along its edges, with one corner folded in. The crease is the densest line and carries the accent colour. The folded corner is the glowing core. A tilted ring of points orbits the sheet, and stray points drift through. Use it on dark backgrounds only. On a light background, put the mark inside its app-icon square.

| File | What it is | Use it for |
|---|---|---|
| `logo.js` | The Nebnet living-marks engine with the Space Folding mark (`data-mark="folding"`) added. The three earlier marks are byte-identical to the website's copy. | Web pages that show the mark: the brand sheet, the web inspector, the Nebnet website. |
| `logo/spacefolding-logo.js` | The same mark as a one-canvas `mount(canvas, options)`. Draws the same pixels as the engine at the same seed, span and time. | Apps and pages that show one mark and want an imperative API. The web inspector inlines this file. |
| `logo/living-logo.html` | A page that shows the living logo. | Seeing it move, and copying the setup. |
| `logo/png/app-icon-*.png` | The sheet with its fold on a `#1C1440` square, full bleed, from 16 to 1024 px. | App stores and launchers. They round the corners themselves. |
| `logo/png/app-icon-rounded-512.png` | The same with rounded corners. | Web pages, avatars. |
| `logo/png/favicon.ico` | 16, 32 and 48 px. | Browser tabs. |
| `logo/png/mark-{512,1024,2048}.png` | The sheet with its orbit, on the field. | Anywhere a still logo is needed. |
| `logo/png/mark-transparent-1024.png` | The same on a transparent background. | Dark backgrounds only. The points are lit, so they wash out on light ones. |
| `logo/png/mark-mono-1024.png` | Starlight points only. | Where only one colour is possible. |
| `logo/png/mark-nebnet-palette-1024.png` | The same mark in Nebnet's own palette. | Showing the family resemblance. |
| `wordmark/wordmark-light.svg`, `wordmark-dark.svg` | "space folding" drawn as lines, in starlight or the field colour. | Headers. Light lettering on dark, dark on light. |
| `wordmark/lockup-light.svg`, `lockup-dark.svg` | The wordmark with "a tool by nebnet". | The README header, footers, about screens. |
| `icon.svg` | The app icon recipe: the fold as a dashed starlight path, a dashed accent orbit and the core glow on the tile square. | The favicon, the app icon, the avatar. |
| `spacefolding.html` | The brand sheet, the fourth in the Nebnet system. | Seeing every size and colour at once. Open it from disk. |

`render.mjs` renders app icons from `icon.svg` and the larger marks from `logo/spacefolding-logo.js` at 5 seconds, with the fold lifted.

The wordmark is drawn as lines, not set in a font, so it looks the same everywhere. The letters s, p, a, c, f, g and i are new, drawn on the family's 14-unit pitch with 5-unit bowls; e, o, l, d and n are Nebnet's and Keyhole's paths. The "a tool by" in the lockup is text, set in Figtree, then Inter, then the system font.

Rules:

- **Use the files as they are.** Scale the whole mark. Do not crop the orbit, recolour single parts, add an outline or a drop shadow, or put it in a frame other than the app-icon square.
- **Dark backgrounds.** The points are lit and add up where they overlap. On light backgrounds they disappear.
- **Small sizes.** Use the supplied icon. At 24 px and below its outlines become continuous so the crease stays visible.
- **One fold, one core.** Do not add a second crease, a second bright point or a grid. The grid and stars of the earlier logo are gone.

## The living logo

```html
<canvas id="logo" style="width: 320px; height: 320px"></canvas>
<script src="logo/spacefolding-logo.js"></script>
<script>SpaceFoldingLogo.mount(document.getElementById('logo'));</script>
```

`mount(canvas, options)` returns `{ stop(), drawAt(seconds) }`. The options are listed at the top of `logo/spacefolding-logo.js`. The ones you will use most:

| Option | Default | What it does |
|---|---|---|
| `points` | 9000 | Fewer for small canvases: about 1,700 at 88 px, 1,200 at 64 px, 500 at 32 px and 180 at 16 px. |
| `seed` | 15 | The mark's own point-layout seed. Keep it. |
| `span` | 76 | 74 to 76 shows the orbit ring. 56 to 60 crops to the sheet. |
| `mode` | `'folding'` | `'mono'` for starlight only, `'nebnet'` for Nebnet's palette. |
| `bg`, `radius` | none | Fill a background first. With `radius: 0.22` it is an app icon. |
| `still`, `time` | false, 0 | Draw one frame. `time: 5` is the still the PNGs show, with the fold lifted. |

On a web page with the shared engine, use a `canvas.mark` instead:

```html
<canvas class="mark" data-mark="folding" data-n="9000" data-span="76" data-hud="1" data-seed="15" role="img"
        aria-label="Space Folding mark: a folded sheet of space made of a cloud of points, with an orbit"></canvas>
<script src="logo.js"></script>
```

How it moves:

- **The fold lifts and settles.** Every 16 seconds the flap turns about the crease, rising off the sheet and lying flat again. The core, which is the folded corner, turns with it. This is the mark's own motion; the cat blinks and the keyhole has a glint.
- **It sways** slowly in 3D.
- **It breathes.** Every 12 seconds the cloud drifts out and comes back together.
- **The ring turns** and stray points drift.
- **It can stop.** With the device's reduced-motion setting on, it draws one still frame. Keep it that way.

## Colour

`colour/tokens.css` and `colour/tokens.json` have the same values, with contrast ratios against the field.

| Name | Hex | Used for | On the field |
|---|---|---|---|
| Field | `#060410` | The near-black field behind everything. Deep space with a violet cast. | |
| Tile | `#1C1440` | The app-icon square and the card tile. | |
| Sheet background | `#0C0820` | The brand sheet's background. | |
| Border | `#2A2350` | Hairlines and dividers. | 1.4:1, never text |
| Starlight | `#F4EFE6` | Main text and the points' white. Shared with every Nebnet product. | 17.8:1 |
| Lavender | `#B0A0EA` | The sheet of the mark. Secondary text. | 8.8:1 |
| Blue | `#6E9FE8` | The orbit ring, links, quiet marks. | 7.5:1 |
| Violet | `#B388FF` | The one accent: the crease and the core, focus rings, primary actions. | 7.6:1 |
| Violet hover | `#C9ABFF` | Hover state of the accent. | 10.4:1 |
| Core | `#DCC8FF` | The folded corner's glow. Headings where starlight is too plain. | 13.3:1 |
| Muted | `#9E96C4` | Captions and secondary text. | 7.4:1 |
| Indigo | `#4A3F7A` | Quiet depth in the mark. | 2.2:1, never text |

The mark's six-colour palette, in `COLS.folding` order: lavender `#B0A0EA`, starlight `#F4EFE6`, blue `#6E9FE8`, violet `#B388FF`, core `#DCC8FF`, indigo `#4A3F7A`.

Rules:

- **One accent.** Violet is the only accent. Do not add a second. It is not Nebnet's cyan, BD Code's lime or Keyhole's amber.
- **Violet is never text on a light background.** It is 2.7:1 on white. On light grounds, use the field colour.
- **Dark text on violet is fine.** The field colour on violet is 7.6:1, so violet buttons take dark labels.
- **Keep text at 4.5:1 or better** against what is behind it.

## Type

Three fonts, all SIL OFL, self-hosted as latin subsets in `fonts/`. No CDN. The licence is in `fonts/OFL.txt`.

| Font | Use |
|---|---|
| **Figtree** 400–600 | Interface and body text, buttons. |
| **Fraunces italic** 400–600 | Display: `h1` and taglines. |
| **Martian Mono** 400–500 | Labels, eyebrows, filters: uppercase, `letter-spacing: .1em` to `.16em`, 11 to 12 px. |

The wordmark does not depend on a font.

### Web inspector

Run `node brand/inspector-page.mjs` after editing the icon or palette.
Use `--check` to verify that the generated header matches those files.
The inspector embeds the packaged fonts and living mark on its first
request. The browser loads no external assets. Keep the fonts, their
licence and `logo/spacefolding-logo.js` in both the npm and Docker builds.

## The Nebnet family

Space Folding is a Nebnet product, so its logo is built the same way as Nebnet's and every other Nebnet product's:

- One figure drawn as a cloud of points, densest at its edges. For Space Folding, a sheet with one corner folded in.
- A glowing core inside the figure. For Space Folding, the folded corner.
- An orbit of points around it, and stray points drifting through.
- The name in lowercase, drawn as round-ended lines.
- A near-black field, with points lit so that overlaps glow.

What changes from product to product is the figure and the palette. Do not change the construction.

## What's in this folder

| What | Where |
|---|---|
| This guide | `README.md` |
| The brand sheet, the fourth in the system | `spacefolding.html` |
| The living-marks engine with the folding mark | `logo.js` |
| The one-canvas variant and its demo page | `logo/spacefolding-logo.js`, `logo/living-logo.html` |
| Still logos, app icons, favicon, and the script that renders them | `logo/png/`, `render.mjs` |
| Wordmarks and lockups | `wordmark/` |
| App icon and favicon | `icon.svg` |
| Colour tokens | `colour/` |
| Fonts and their licence | `fonts/` |
| The handoff for the nebnet.tech website card | `website.json` |
| Nebnet social preview and profile header | `social/share.png`, `social/banner.png` |

To re-render the stills after changing the mark: `node brand/render.mjs`. It needs a headless Chromium; set `CHROME` to one if it is not at the path in the script. `node brand/render.mjs --check` names any still that no longer matches.
