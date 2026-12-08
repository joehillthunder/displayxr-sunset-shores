# Sunset Shores 3D

An open-world island city for glasses-free 3D (DisplayXR inline-3D SDK) that also runs in 2D in any browser.

**Play:** https://joehillthunder.github.io/displayxr-sunset-shores/ · **Demo / attract mode:** add `?auto`

The title screen is a ~64 s in-engine trailer that loops until someone presses a key or taps: a jet ski
jumps out of the glass, the hero switch sweeps across the island, a taxi gets thrown into the sea, then
a time-lapse into neon and fireworks. After 90 s with no input the game goes back to it, so it works
as a booth loop. `?trailer=0` shows the plain title menu instead.

- Drive any car on the street: parked cars, traffic (carjacking calls the police), even a police cruiser.
- **Police chases:** crimes raise your heat (0–5). Cruisers spawn out of sight and chase you; from heat 3 a
  police helicopter tracks you with a searchlight. Break line of sight to lose them, or get arrested.
- **Helicopters:** two at the heliport, one on the police HQ roof. Land on any rooftop.
- **Two heroes:** Kai (starts in a Vela GT) and Rio (at the marina). X switches between them with an
  overhead sweep across the island. Each keeps their own heat.
- **Water:** speedboats and jet skis at Shoreline Marina, fan-boats in Saltgrass Marsh. Hit the orange
  ramps for air. Fall in and you swim; climb out at a dock or the beach.
- **Witnesses:** a crime only raises heat if someone sees it. A witness pulls out a phone (the `!`) and
  calls it in after a few seconds; knock them over or get out of sight first. Reports build a
  description (hero, vehicle colour, plate). Change rides or visit the Spray Shack to lose it.
- **Shoreline feed** (P): a parody social feed that posts your stunts, with snapshots and likes.
- **Living world:** gators and flamingos in the marsh, pelicans and gulls on the beach, camera drones,
  a volleyball net with a ball you can head or drive into, fuel with two Sunfuel stations.
- **Detailed, still procedural:** buildings get cornices, floor ledges, wrap-around condo balconies with glass
  rails, striped shop awnings and roof water tanks; people have sculpted faces, jointed fingers, clumped hair,
  collars, belts and two-tone sneakers. No model files: it is all built in code.
- Missions: a street race against three rivals, a hot-parcel delivery, a helicopter ring tour, a getaway,
  Wave Runner (jet ski rings), Tide Run (a two-hero crate hand-off) and High Dive (off the pier tower).
- A day/night cycle: golden-hour sunset, then lit windows, neon hotel signs, street-lamp pools and a
  rainbow observation wheel on the pier. Synthesised engine, sirens, rotor, surf and three generative
  radio stations.

Everything is original and procedural: no model, texture or audio files.

## Controls

| | |
|---|---|
| On foot | WASD run, Shift sprint, Space jump (again in mid-air: double jump with a front flip), F get in. Run into any building to climb it (W/S up/down, A/D shimmy, Space kicks off the wall) and mantle onto the roof; sprint at a car to roll across the hood; long drops end in a landing roll |
| Car | W/S gas/brake, A/D steer, Space handbrake, R radio, H horn, F get out |
| Helicopter | Space/Shift up/down, W/S forward/back, A/D turn, Q/E strafe, F get out (landed) |
| Boat | W/S throttle, A/D steer, Space power-slide, F get out (onto a dock, or into the water) |
| Swimming | WASD swim, Shift fast crawl; swim to a dock edge or the sand to climb out |
| Anywhere | X switch hero, P phone (`[` `]` tabs), E start mission or refuel at a pump, C camera distance, drag to look, T time of day, Esc menu |

**Controllers:** any pad the browser sees with the standard layout: Xbox, PlayStation (DualSense /
DualShock), Switch Pro, 8BitDo, and handheld PCs like Steam Deck and ROG Ally. On-screen prompts switch to
that controller's buttons (Ⓐ/✕/B…) as soon as you touch it, and back to keys when you type. Crashes rumble.
Paint and Meteor get a light aim assist on a pad. With a mouse, hold the right button to aim and left-click to fire.

| Pad (Xbox names) | |
|---|---|
| Left stick / right stick | move, steer, fly / camera |
| RT / LT | gas / brake · heli up / down |
| Ⓐ | jump, handbrake, power-slide |
| Ⓨ | get in / out |
| Ⓧ | start a mission, refuel |
| LT + RT (on foot) | aim over the shoulder with a crosshair + fire the gadget |
| Ⓑ | fire the gadget (anywhere, including in vehicles) |
| hold LB | gadget wheel: the world slows, point the right stick, let go to pick |
| D-pad ◀▶ | next/previous gadget (in a car: radio station) |
| RB (or press the left stick) | sprint · heli strafe with LB/RB |
| press right stick | horn |
| D-pad ▲ / ▼ | phone (▲▼ move, Ⓐ press, Ⓑ close, ◀▶ tabs) / camera distance |
| View · Menu | switch hero · pause (D-pad + Ⓐ in menus, Ⓑ back) |

**Consoles:** on **Xbox** open the URL in the console's Microsoft Edge browser. It plays in 2D with the
controller, starts at Medium quality and keeps the HUD inside the TV-safe area. PlayStation and Switch
have no general-purpose browser that can run it, and a native console build would need each platform's
developer program. Glasses-free 3D needs a DisplayXR display on a PC.

Graphics (all procedural, no asset files): interior-mapped windows (every pane looks into a
room with real parallax), wet streets with puddles and lamp reflections, sun-lit atmospheric haze,
a cloud layer that catches the sunset, sculpted cars with smooth shading, spoked rims and brakes,
working traffic signals, a film grade and, on Ultra (the default), ground-truth ambient occlusion
and a 4K shadow map. Ultra runs woven at ~60 fps on the 32" 8K panel's demo PC.

Gadgets (1–5 or Tab to pick, G to use): Firework Launcher, Paint Blaster (repaints cars), Gravity
Gun (grab a car, throw it), Shock Pulse (stalls cars, knocks people over), Meteor Flare. Demo mode
shows each one off during the chase.

URL params: `?play` (skip the trailer), `?auto`, `?trailer=0`, `?record` (save one trailer loop as a 2D .webm, best with `?mono`), `?time=0..24`, `?freeze`, `?heat=0..5`, `?quality=ultra|high|medium|low`, `?mono`, `?depth=0..2`, `?seed=n`.
