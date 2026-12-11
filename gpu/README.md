# Own GPU engine (open-source models)

A small server for one GPU box (a Brev H200) that runs open-weight models
for the Video Studio and the flier art. The app treats it like any other
engine: clips go through the clip router, pictures through the flier chains.

| Engine | Model | Used for |
|---|---|---|
| `wan` | Wan 2.2 A14B (T2V + I2V) | clips from text or a first frame, 720p, 5s |
| `hunyuan` | HunyuanVideo 1.5 | clips from text, 720p, 4–5s (53 GB; `GPU_ENABLE_HUNYUAN=0` in `~/qs-gpu/qs-gpu.env` turns it off) |
| `ltx` | LTX-Video | fast drafts from text or a frame, 4–10s |
| `gpu-qwen` | Qwen-Image | flier art and whole fliers (best open lettering) |
| `gpu-flux` | Qwen-Image, fewer steps | the fast tier (FLUX.1-schnell was dropped to fit the disk) |
| lip sync | LatentSync 1.6 | on-camera scenes, synced to their own line (`setup-audio.sh`) |
| music | ACE-Step v1 3.5B | the score under the cut, instrumental (`setup-audio.sh`) |
| voice | Kokoro-82M (on the CPU) | voice-overs: English, Spanish, French, Portuguese, Hindi. German, Arabic and the male French narrator have no match and stay on MiniMax speech. |

## Set up the box

In the Brev console open the instance, then its Jupyter terminal:

```bash
git clone -b claude/gpu-open-models https://github.com/loveGlow1/V10 && bash V10/gpu/setup.sh
```

It installs everything, downloads the weights (~400 GB; use a 500 GB disk) and starts the
`qs-gpu` service on port 8000. At the end it prints `GPU_ENGINE_TOKEN`.

Then publish port 8000 over https (from any machine with the Brev CLI):

```bash
brev ports open video-h200 8000 --protocol http --public
```

## Connect the app

On the deployment (Vercel → Settings → Environment Variables):

| Variable | Value |
|---|---|
| `GPU_ENGINE_URL` | the https address Brev gave port 8000 |
| `GPU_ENGINE_TOKEN` | the token `setup.sh` printed |

Redeploy. While both are set:

- **Video**: on the default "credit" tier and on "economy" the GPU engines go
  first; on "best", Wan 2.2 comes right after Seedance 2.0. A clip the box
  refuses or cannot reach (box stopped) falls through to the next engine.
- **Fliers**: Qwen-Image first for graphic art and for `/api/flyers` jobs,
  Qwen-Image for photographic art too.

Remove the two variables to take the box out of every chain.

## Notes

- One job at a time. A picture waits behind a clip that is rendering, and a
  clip may queue behind others; GPU clips are given 2 hours before they count
  as lost.
- Finished clips live on the box for 48 hours (`GPU_KEEP_HOURS`); the app
  copies them into its own storage as they land.
- `sudo journalctl -u qs-gpu -f` shows the log; `curl localhost:8000/health`
  shows what is on the GPU and how many clips are queued.
- The box is billed by the hour whether or not it is working. Stop it in
  Brev when it is idle; the weights stay on its disk.
