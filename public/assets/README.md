# Custom TRON visuals

All paths in `visual-config.json` are relative to `public/`. Keep custom files inside `public/assets/`. Refresh the game after changes.

## Custom 3D bike model
1. Export your bike as `.glb` and put it in `public/assets/bikes/` (example: `my-bike.glb`).
2. Set `bikeModel` to `/assets/bikes/my-bike.glb`.
3. Set `bikeScale` to adjust its size.
4. The model should face local **-Z**, with its origin near the bike center and its wheels near the ground. The custom GLB replaces the built-in bike and should include its own materials/textures.

## Custom bike texture
Put a PNG/JPG in `public/assets/textures/`, then set `bikeTexture` to its URL, e.g. `/assets/textures/bike-skin.png`. This textures the built-in bike body. For a completely different bike shape, use a GLB model.

## Custom trail effect sprite
Put a transparent PNG in `public/assets/effects/`, then set `trailEffectTexture` to its URL, e.g. `/assets/effects/trail-spark.png`. It appears as a subtle sprite at trail segments.

## Trail brightness settings
- `trailEmissiveIntensity`: trail core brightness (default `0.75`; lower is dimmer).
- `trailGlowOpacity`: halo opacity (default `0.07`; `0` disables it).
- `bloomStrength`: overall bloom strength (default `0.48`; lower is less glow).

Example `visual-config.json`:
```json
{
  "trailEmissiveIntensity": 0.55,
  "trailGlowOpacity": 0.04,
  "bloomStrength": 0.35,
  "bikeModel": "/assets/bikes/my-bike.glb",
  "bikeTexture": "",
  "trailEffectTexture": "/assets/effects/trail-spark.png",
  "bikeScale": 1.0
}
```

## Uploading on GitHub
Upload the asset into the matching folder, edit `public/assets/visual-config.json`, and commit. Render should redeploy from the commit. Keep assets optimized (GLB preferably under 5 MB; textures 512–1024 px).
