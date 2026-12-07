# CLAUDE.md

Sunset Shores 3D: an open-world driving / flying / police-chase game for glasses-free 3D (DisplayXR
inline-3D SDK), also runs 2D. Live at https://joehillthunder.github.io/displayxr-sunset-shores/.

## Ground rules

- **Original IP only.** The user asked for "GTA 6"; this is an original game in that genre. Never use
  names, characters, logos, map, art, music or UI from Rockstar games (no "Vice City", "Leonida", "Wasted",
  "Busted", wanted *stars*, pricedown-style logos, etc.). The repo is public.
- **No build step.** Plain ES modules; three 0.161 (+ `three/addons/`) and `@displayxr/inline3d` 1.45.1
  from jsDelivr via the import map in `index.html`. No asset files: everything is procedural.
- **Deploy = push to `main`** (Pages from the main root, `.nojekyll`; the gh token lacks `workflow` scope).
- Style: 2-space indent, single quotes, `// ── name ───` banners, a header comment per module explaining why.

## Layout

| File | Role |
|---|---|
| `js/main.js` | Boot, title, pause menu, URL params |
| `js/game.js` | `Game` (frame loop, traffic, car-car collisions, crashes, explosions, arrest/wreck, demo mode) and `Player` (on foot, enter/exit, carjack) |
| `js/city.js` | Island layout (8×8 grid, `ROADS`), block kinds, buildings (one InstancedMesh, window shader), beach, pier + wheel, lamps, palms, sea, `Solids` collision, `route()` BFS |
| `js/sky.js` | `Daylight`: Sky shader, clouds, moon, PMREM env, atmospheric fog patch, sun/moon shadow light following the player, night dome + stars, `night` factor |
| `js/vehicles.js` | `CARS` specs, extruded car models, `Car` arcade physics (world-frame velocity, grip → drifts), `Heli` |
| `js/ai.js` | `steerTo`, `TrafficDriver` (right-hand lanes, random turns), `PoliceDriver`, `RacerDriver` |
| `js/police.js` | Heat 0–5, spawn/despawn cruisers, police heli + searchlight, line-of-sight search timer, arrest meter |
| `js/people.js` | Jointed `Person`, `Pedestrians` (sidewalk loops, flee, knocked down then get up) |
| `js/missions.js` | Marker beams; race, parcel, sky tour, getaway |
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
- Facades (`facadeMaterial`) do interior mapping in the fragment shader; roads use `wetRoad` (uWet).
- Demo mode (`game.auto`): police tail instead of ramming, no arrests, crimes ignored except `Demo…`.

## Testing

No Node/Python on PATH on the demo PC: use a portable Node in a scratchpad to serve the folder and drive
headless Chrome over CDP. Software GL (swiftshader) only renders a few fps, so test logic with
`shores.game.simulate(seconds)` from `Runtime.evaluate`, then screenshot.

- Chase: `?auto&freeze&time=21.5` then `simulate(60)`; heat should hold 2–3, cops tail at ~10 m.
- Heli: enter the heliport heli, override `game.input.heli`, `simulate()`; it should climb and fly.
- Race: put the car at the pink marker (276.5, −152), `missions.tryStart()`, rivals' `driverAI.cp` rises.
