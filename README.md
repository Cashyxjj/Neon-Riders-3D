# TRON ONLINE 3D — Console-ready controls update

A browser-based 3D lightcycle arena with Socket.IO multiplayer.

## Run locally

Requires Node.js 18 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. Keep the server process running while people play.

## Deploy

Deploy this folder as a Node.js web service on a host that supports persistent WebSocket connections.

- Build command: `npm install`
- Start command: `npm start`
- The server listens on `process.env.PORT` (or port 3000 locally).

## Controls

### Keyboard and mouse
- W / A / S / D or arrow keys: steer
- Drag on the arena: orbit camera
- Mouse wheel: zoom
- Q / E: rotate camera
- R: reset camera

### Xbox / PlayStation / standard gamepads
Uses the browser Gamepad API and detects connected controllers automatically.
- Left stick or D-pad: steer
- Right stick: orbit camera
- LB / RB: rotate camera
- LT / RT: zoom camera
- A (Xbox) / Cross (PlayStation): join; rematch when available
- Y (Xbox) / Triangle (PlayStation): rematch
- D-pad navigates menu controls before joining

Controller button mappings can vary by browser, operating system, and controller. A browser must expose the controller through the Gamepad API.

### Touch
On-screen directional buttons are available on touchscreens.

## Graphics
The Graphics selector offers Auto, High, Balanced, and Performance modes. Auto is the default. The renderer caps pixel ratio to avoid excessive GPU load; lower modes reduce pixel ratio and bloom. Layout adapts to narrow screens.

## Multiplayer capacity and limitations
There is no hard-coded player-count setting in the lobby. Actual simultaneous players are limited by available arena spawn space, server CPU/memory, network bandwidth, and the hosting provider's limits. The game uses a finite 100 × 70 arena; it is not literally unlimited.

## Console compatibility
The game is a web app, not a native Xbox, PlayStation, or Nintendo Switch release. Controller support works in browsers that expose the Gamepad API, but console browser availability and capabilities differ. Do not assume every console can open or run the hosted site. Test on each target console/browser before advertising console support.

## Dependencies
- Express
- Socket.IO
- Three.js loaded from jsDelivr CDN (internet connection required)


## 3.2 Camera, handling, and frame pacing update

- Automatic camera follow smoothly swings behind the local rider when direction changes.
- Dragging or using the right stick temporarily switches to free-look; use AUTO CAM to resume following.
- Lightcycle models now face the actual travel direction (corrected yaw mapping) and smoothly rotate into turns.
- Rider positions interpolate between authoritative server movement updates for smoother presentation.
- Rendering is paced for up to 120 FPS when the display/browser/GPU support it. Browser refresh rate and device performance determine the actual FPS; the browser cannot be forced above the monitor refresh rate.


## 3.3 Dimmer trails and custom art

Trail brightness and bloom have been reduced. See `public/assets/README.md` for adding a custom GLB bike, a bike texture, and transparent PNG trail-effect sprites using `public/assets/visual-config.json`.


## Version 3.4 updates

- Arena expanded to 160 × 110 grid cells.
- Online server movement interval reduced to 75 ms (faster cycles).
- Trail segments overlap slightly so straightaways and corners render as connected light walls.
- Trail emissive intensity, halo opacity, and bloom reduced further.
- Added a private, browser-local bot practice mode with Easy, Normal, and Hard AI difficulty. Practice bots are simulated on the player's browser and do not enter public online matches.

### Bot practice
Choose a difficulty beside the rider name, then select **BOT PRACTICE**. Use the same keyboard, touch controls, or gamepad steering. Select **END PRACTICE** to return to the online lobby.


## Version 3.5 updates
- Trail paths are rebuilt per rider in chronological order as connected segments with rounded corner joints, including bot practice trails.
- The camera follows the rendered/interpolated bike position instead of snapping to each authoritative grid coordinate.
- Server and local practice movement steps are now 60 ms (about 16.7 grid steps per second); rendering remains independently capped at 120 FPS where the display supports it.
- Trail emissive intensity and bloom have been reduced again.


## Version 4.5: queues, accounts and ranked
- Queues: Casual or Ranked, each with Few or Medium item drops (four separate queues). Medium matches the previous drop rate.
- Ranked requires an account. Wins, current streak and best streak are kept for player matches and for easy, normal and hard bot matches separately.
- Ranked arenas are fixed at Large. Quitting or disconnecting mid-round counts as a loss; a draw ends your streak.
- Normal and hard bots avoid dead ends better (`public/bots.js`).

### Hosting notes
- Accounts are stored in `data/accounts.json`. Set `DATA_DIR` to a persistent disk, or restarts on some hosts will erase them. Back this file up.
- Run a single server instance and serve it over HTTPS so passwords are encrypted in transit.
- Behind a reverse proxy, set `TRUST_PROXY=1` so login rate limiting is per visitor.
- There is no password reset.

## Version 4.6
- Impossible bots: they look further ahead and team up to shrink the human riders' space. Ranked has its own leaderboard for them.
- Bots use nitro only to cut a rider off or box them in.
- Stadium arena (500 × 500, casual and practice). Very long rounds on big arenas send more data each tick.
- Spectating: after you crash, steer left/right (or use the on-screen arrows) to switch riders.
- Removed the beams through item drops and dimmed the bright grid centre lines.

## Version 4.7: performance and fullscreen
**Lag fixes** (biggest on Large, Huge, Massive and Stadium arenas)
- Trails are no longer rebuilt every tick. Each rider keeps one set of instanced meshes (`public/trails.js`) that grows as cells arrive; only the few cells next to the bike and any cut-away cells are rewritten.
- The server now sends only the trail cells that were added or cut each tick instead of every trail cell (about 3 KB per tick instead of 1 MB late in a Stadium round). Full state is sent only at round start, when someone joins, and when a client asks to resync.
- The post-processing pipeline now honours the Graphics setting and pixel ratio (it used to always render at the device's full pixel ratio), and the canvas no longer allocates a redundant multisampled backbuffer.
- The mirror floor (renders the scene twice) and shadows are only used where they are affordable; they are off on big arenas and in Performance mode. Bloom, trail glow and bike lights are dropped in Performance mode.
- **Auto** graphics now adapts: if the frame rate falls it lowers render resolution first, then switches off effects, and raises resolution again when there is headroom. A small FPS readout is in the arena HUD.
- Bot pathfinding uses numeric grid keys instead of building strings.
- The rider list and HUD text are only touched when they change.

**Fullscreen**
- Fullscreen button in the arena (bottom right), a FULLSCREEN button in the toolbar, or press **F**. Press F or Esc to leave.
- On phones and tablets, fullscreen shows large on-screen turn and nitro buttons and tries to lock landscape. Browsers without the Fullscreen API (such as iPhone Safari) get a full-window fallback.
