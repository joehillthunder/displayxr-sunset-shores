# CLAUDE.md

Sunset Shores 3D: an open-world driving / flying / police-chase game for glasses-free 3D (DisplayXR
inline-3D SDK), also runs 2D. Live at https://joehillthunder.github.io/displayxr-sunset-shores/.

## Ground rules

- **Original IP only.** The user asked for "GTA 6"; this is an original game in that genre. Never use
  names, characters, logos, map, art, music or UI from Rockstar games (no "Vice City", "Leonida", "Wasted",
  "Busted", wanted *stars*, pricedown-style logos, etc.). The repo is public.
- **Gadgets, not guns.** Cartoon chaos only: no blood, knocked-down people get up. Keep it booth-friendly.
- **No build step.** Plain ES modules; three 0.161 (+ `three/addons/`) and `@displayxr/inline3d` 1.45.1
  from jsDelivr via the import map in `index.html`. Everything has a procedural model. Optional GLB assets
  (`assets/manifest.json`, loaded by `js/assets.js`) replace them when present; `?assets=0` forces procedural,
  `?assets=dev` reads the git-ignored `assets/manifest.dev.json` (with `assets/_dev/`) for trying models.
- Asset pipeline: generate with Tripo (Blender MCP add-on, key in `BLENDERMCP_TRIPO_API_KEY`; never commit keys),
  rig with Tripo's rig task, then `blender -b --factory-startup -P tools/blender/prep_character.py -- IN OUT --tris N`
  (Draco + WebP). Budgets: hero ≤ 25k tris / 1024 tex, ped ≤ 8k / 512, car ≤ 30k, prop ≤ 3k, `assets/` ≤ 25 MB.
  Prompts describe original designs only: no real brands, likenesses or Rockstar look-alikes.
- Props and vehicles: `tools/tripo.py NAME "prompt" --static` (no rig), then `tools/blender/prep_prop.py` (base on y=0,
  centred; `City.useProps` instances it over the procedural prop's slots) or `tools/blender/prep_vehicle.py --L --W --H`
  (fit to `CARS`, front at +Z — `--flip` if backwards —, cuts the model's wheels, de-badges emblems/scripts/plate text
  in texture space, prints wheel centres for the manifest). `useCarBody` keeps the procedural wheels, light bar and taxi
  sign; `bodyMaterial` tints the white paint (`repaint()` for the Spray Shack / paint gadget) and lights the model's own
  lamps (red texels at the rear, bright texels in the headlamp zone at night). Raised emblem *geometry* can't be
  de-badged: check fronts/rears with a render before shipping.
- Tripo costs (1 credit = $0.01; balance: GET `/v3/account/balance`): model 20 (standard tex) / 30 (detailed), rig 25.
- Boats: `FIT` in `js/boats.js` fits each Tripo hull at its own proportions (uniform scale, real draft, `flip`
  for models built facing backwards) and moves the rider's seat onto the model's cushion (numbers measured in
  Blender by ray-casting onto the model). The hull floats on a buoyancy spring, rises onto the plane, banks into
  turns and rocks on the swell; the rider (`Person.rideBoat`) leans with surge and turns and keeps the head level.
- Rigged characters keep the game's animation: `Person.useSkin(name)` hides the procedural meshes and `RigAdapter`
  copies the jointed figure's rotations onto bones matched by name (Mixamo, Tripo or Blender naming).
- **Deploy = push to `main`** (Pages from the main root, `.nojekyll`; the gh token lacks `workflow` scope).
- Style: 2-space indent, single quotes, `// ── name ───` banners, a header comment per module explaining why.

## Layout

| File | Role |
|---|---|
| `js/main.js` | Boot, title / attract trailer hand-off (any input plays, 90 s idle returns), pause menu, URL params |
| `js/game.js` | `Game` (frame loop, traffic, car-car collisions, crashes, explosions, arrest/wreck, fuel, Spray Shack, hero switch, demo mode) and `Player` (on foot, enter/exit, carjack); `HEROES` (Kai, Rio) |
| `js/trailer.js` | The attract-loop trailer: a shot list (`setup`/`tick`/`cam`) that scripts heroes, props and camera; `?record` webm |
| `js/boats.js` | `BOATS` (speedboat, jet ski, fan-boat), `Boat` planing physics, ramps, running aground (re-exports `swell()`) |
| `js/water.js` | The sea: `swell()` + `seaDepth()` (JS and an identical GLSL copy), camera-following radial grid displaced by the waves, depth absorption colour, surf/sea-wall/whitecap foam, boat Kelvin wakes, crest glow; `patchSand` adds caustics and wet sand |
| `js/phone.js` | Shoreline feed (event templates, snapshots, likes), Map and Contacts tabs, the slide-in post card |
| `js/wildlife.js` | Instanced gators (bask/slide/swim, chomp), flamingos, pelicans, gulls, beach drones; counts per tier |
| `js/beach.js` | Volleyball net and ball physics, rally counter |
| `js/city.js` | Island layout (8×8 grid, `ROADS`), block kinds, buildings (one InstancedMesh, window shader), beach, pier + wheel, lamps, palms, sea, `Solids` collision, `route()` BFS |
| `js/sky.js` | `Daylight`: Sky shader, clouds, moon, PMREM env, atmospheric fog patch, sun/moon shadow light following the player, night dome + stars, `night` factor |
| `js/vehicles.js` | `CARS` specs, extruded car models, `Car` arcade physics (world-frame velocity, grip → drifts), `Heli` |
| `js/ai.js` | `steerTo`, `TrafficDriver` (right-hand lanes, random turns), `PoliceDriver`, `RacerDriver` |
| `js/police.js` | Heat 0–5, witnesses (`report()` → peds phone it in), suspect description, spawn/despawn cruisers, police heli + searchlight, line-of-sight search timer, arrest meter |
| `js/people.js` | Jointed `Person` (lathed torso/pelvis, tapered limbs, sculpted head under a painted canvas face, jointed fingers and thumb, clumped/curly/locked hair, collars, cuffs, lapels, belts, soles and laces, gait), `Pedestrians` (sidewalk loops, flee, knocked down then get up) |
| `js/parkour.js` | On-foot movement: jog/sprint, double jump + flip, car-hood roll, wall climb + mantle (any `Solids` box, roofs are floors), landing roll; `ParkourDemo` = the scripted parkour break in `?auto` |
| `js/gadgets.js` | 5 gadgets (fireworks, paint, gravity gun, shock pulse, meteor flare), keys 1–5/Tab + G; demo-mode showcase every 11 s |
| `js/missions.js` | Marker beams; race, parcel, sky tour, getaway, Wave Runner, Tide Run (duo), High Dive |
| `js/fx.js` | Point-sprite pools (sparks, smoke, fire, explosion), skid marks, explosion light |
| `js/camera.js` | Chase camera (sets `stage.focusDist`), cinematic shots for `?auto` |
| `js/hud.js` | Heat badges, money, speed, toasts, banners, rotating minimap |
| `js/audio.js` | Web Audio synth: engine, skid, siren, rotor, surf, 3 generative radio stations |
| `js/stage.js` | DisplayXR stage (camera rig, attach pattern), per-eye post: GTAO (ultra), bloom, output, film grade |

## Conventions

- Yaw: forward = (sin yaw, cos yaw); right = (-cos yaw, sin yaw). Car `ctl.steer` +1 = right.
- Lanes: right-hand traffic, lane centre = road centre + right(dir) × `LANE` (3.5 m).
- Stereo: convergence on the player (`stage.focusDist` = camera→player distance, POP 1).
- Quality tiers live in `QUALITY` (game.js); `ultra` is the default. Bloom threshold is set each frame
  as 1.25 / exposure, so it tracks scene-referred light (day exposure is ~0.5).
- `sky.js` patches three's fog chunks globally (ray-length haze, height falloff, sun scattering) via
  shared plain-object uniforms `fogSun`/`fogSunCol`; any new built-in material picks it up.
- Facades (`facadeMaterial`) do interior mapping in the fragment shader, anti-aliased with `fwidth`: far windows fade
  to their average (`lod`) so towers don't sparkle; keep that when adding facade detail.
- `flushDetails()` (city.js) adds instanced cornices, parapets, floor ledges, condo balconies with glass rails,
  striped awnings, glass-tower fins and roof water tanks. Ledges sit on the shader's floor lines (`y0 + 0.2 + k*floorH`).
  It places things with a position hash, never `this.r`, so the city's random sequence and every spawn stay put.
- The head is a sphere sculpted along its vertex directions so the face texture's UVs still line up; clothing detail is
  merged into the torso/sleeve geometry (no extra draws). Left and right hands are mirrors (`mirrorX` keeps the winding). Roads use `wetRoad` (uWet).
- Shadow camera is snapped to texels (sky.js); ground decals use polygonOffset; no strobing lights (read as flicker).
- Parkour sets pose flags on the Person (`spinX`/`spinZ`/`tuck`/`climbing`/`mantle`); `Person.parkourPose` turns them into
  a pose and spins about the hips. Demo mode takes a parkour break every ~75 s (first at ~38 s); every phase has a timeout.
- Held/thrown cars set `v.held`: the game loop and car-car collisions skip them, gadgets.js moves them.
- Demo mode (`game.auto`): police tail instead of ramming, no arrests, crimes ignored except `Demo…`.
- The trailer runs with `game.auto` set plus `game.trailer.active`, which routes `Player.update` (foot controls),
  `ChaseCam.update` (shot cameras) and skips `updateAuto` and the gadget showcase. Every shot is a cut, so setups
  teleport freely; `Trailer.stop()` puts Kai back in his Vela at the start and Rio on the jetty.
- Water: the sea is solid `bound:true` boxes for cars; persons and boats skip bounds. `city.waterAt(x, z, depth)`
  gives the wave height there or null; boats ride `swell()`. Change the waves in BOTH `swell()` and `GLSL_WAVES`
  (water.js) or hulls stop sitting on the drawn surface. Depth is analytic (`seaDepth`: beach slope, drop-off, sea walls),
  no depth pre-pass. `game.update` calls `city.seaWater.update(time, night, stage.cam.position, vehicles)` after the camera. Swimming starts below `SWIM_D` (parkour.js).
- Crimes the player commits go through `police.report()` (witness flow); `police.crime()` applies heat directly
  (missions, demo). Vehicle `driver` strings: `'player'`, `'idle'` (the hero you're not playing), `'npc'`, `'cop'`, `'racer'`.
- `game.onEvent(kind, info)` feeds the phone; `onStunt` reports air/dive/flip.
- Controllers (input.js): standard-mapping pads; `PAD_KEYS` maps some buttons to key codes (Menu→Escape, D-pad ▲→P,
  ▼→C, LB→R, R3→H), so key-driven code works on a pad. Any text that names a control must use `input.label(action)`
  (keyboard key or the pad family's glyph: xbox / playstation / nintendo, by position). `input.rumble()` follows
  `fx.shake`. main.js `padMenus()` drives the title and pause menus. Xbox Edge: `navigator.gamepadInputEmulation =
  'gamepad'`, the `tv` body class (safe-area HUD) and default quality medium.
- Aiming: `game.aiming` (on foot, LT or right mouse) puts the camera over the right shoulder (camera.js), turns the
  hero to the camera yaw and aims `gadgets.muzzle()` at what the crosshair covers. Fire: RT on foot, Ⓑ anywhere,
  G, left click while aiming. Hold LB: gadget wheel (`gadgets.updateWheel`, world at 0.25× speed). The phone sets
  `input.uiCapture` while open and takes the D-pad, Ⓐ and Ⓑ. In a car the D-pad ◀▶ is the radio.
- main.js runs a slow frame (dt > 1/30) as two half steps; `game.update` still clamps each to 1/30.
- Perf on the demo PC: leftover headless/swiftshader test Chromes (from any session) eat the CPU and pull the game
  under 30 fps. Kill orphans (parent gone) before judging performance. Off-screen test windows need
  `--disable-backgrounding-occluded-windows --disable-renderer-backgrounding` or requestAnimationFrame stops.

## Testing

No Node/Python on PATH on the demo PC: use a portable Node in a scratchpad to serve the folder and drive
headless Chrome over CDP. Software GL (swiftshader) only renders a few fps, so test logic with
`shores.game.simulate(seconds)` from `Runtime.evaluate`, then screenshot.

- Chase: `?auto&freeze&time=21.5` then `simulate(60)`; heat should hold 2–3, cops tail at ~10 m.
- Heli: enter the heliport heli, override `game.input.heli`, `simulate()`; it should climb and fly.
- Gadgets: `?auto&freeze&time=21.5`, `simulate(62)` runs all five showcases (fireworks ~11 s, paint ~20, gravity ~31,
  pulse ~42, meteor ~53); check `gadgets.splatNext`, cars with `stall > 0`, peds with `down > 0`.
  Set `parkourDemo.wait = 1e9` first, or the parkour break at ~38 s shifts the later ones.
- Parkour: `?auto&freeze&time=15`, set `parkourDemo.wait = 0.1`, step `g.update(1/30)` and log `parkourDemo.s.phase` /
  `player.parkour.act`: stop → backoff → turn → vault → flip → toWall → climb → roof → leap (roll) → return, in ~25 s.
- Race: put the car at the pink marker (276.5, −152), `missions.tryStart()`, rivals' `driverAI.cp` rises.
- Trailer: load with no params (or `?trailer`), step `simulate()` through `trailer.shots` (jump with `trailer.i = k - 1;
  trailer.next()`); the jet ski should leave the ramp at ~3.3 s of its shot, the taxi splash down at ~6 s of `gravity`.
  `shores.attract.exit()` / `.start()` drive the hand-off.
