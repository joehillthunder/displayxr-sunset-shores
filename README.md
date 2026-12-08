# Sunset Shores 3D

An open-world island city for glasses-free 3D (DisplayXR inline-3D SDK) that also runs in 2D in any browser.

**Play:** https://joehillthunder.github.io/displayxr-sunset-shores/ · **Demo / attract mode:** add `?auto`

- Drive any car on the street: parked cars, traffic (carjacking calls the police), even a police cruiser.
- **Police chases:** crimes raise your heat (0–5). Cruisers spawn out of sight and chase you; from heat 3 a
  police helicopter tracks you with a searchlight. Break line of sight to lose them, or get arrested.
- **Helicopters:** two at the heliport, one on the police HQ roof. Land on any rooftop.
- Missions: a street race against three rivals, a hot-parcel delivery, a helicopter ring tour, a getaway.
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
| Anywhere | E start mission, C camera distance, drag to look, T time of day, Esc menu |

Gamepads work (standard mapping).

Graphics (all procedural, no asset files): interior-mapped windows (every pane looks into a
room with real parallax), wet streets with puddles and lamp reflections, sun-lit atmospheric haze,
a cloud layer that catches the sunset, sculpted cars with smooth shading, spoked rims and brakes,
working traffic signals, a film grade and, on Ultra (the default), ground-truth ambient occlusion
and a 4K shadow map. Ultra runs woven at ~60 fps on the 32" 8K panel's demo PC.

Gadgets (1–5 or Tab to pick, G to use): Firework Launcher, Paint Blaster (repaints cars), Gravity
Gun (grab a car, throw it), Shock Pulse (stalls cars, knocks people over), Meteor Flare. Demo mode
shows each one off during the chase.

URL params: `?play`, `?auto`, `?time=0..24`, `?freeze`, `?heat=0..5`, `?quality=ultra|high|medium|low`, `?mono`, `?depth=0..2`, `?seed=n`.
