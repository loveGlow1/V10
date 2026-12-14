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
| lip sync | Wan 2.2 S2V (via a local ComfyUI, `setup-s2v.sh`), LatentSync 1.6 as the fallback (`setup-audio.sh`) | on-camera scenes, synced to their own line. S2V moves the whole face with the speech and cuts at the last word; LatentSync only repaints the mouth. `GPU_LIPSYNC_ENGINE=latentsync` in `qs-gpu.env` turns S2V off. |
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

## How the app reaches the box

Through a Cloudflare quick tunnel the box opens itself (`cloudflared`,
installed by `setup.sh`), not Brev's port gateway, which refused requests
from the app's servers (403). The tunnel's address changes every time the box
starts, so the box reports it to the app (`/api/gpu/register`, signed with
`GPU_ENGINE_TOKEN`) when it comes up and every 5 minutes; the app uses the
address reported last and falls back to `GPU_ENGINE_URL`. `curl
localhost:8000/health` shows the current `tunnel`. `QS_APP_URL` points it at
another deployment; `GPU_TUNNEL=0` turns it off.

## Sleep when idle, wake on demand

The box bills by the hour, so it stops itself after 2 hours with no job
and no call from the app (`GPU_IDLE_STOP_MINUTES` to change it, `0` to turn
it off). The video board shows whether the GPU is awake; when it is asleep,
**Generate video** wakes it and starts filming as soon as it answers (about
5–10 minutes), and **Wake** wakes it ahead of time.

1. In the Brev console, create an API key (Settings → API keys).
2. On the box, add it to `~/qs-gpu/qs-gpu.env` and restart:

   ```bash
   echo "BREV_API_KEY=<the key>" >> ~/qs-gpu/qs-gpu.env && sudo systemctl restart qs-gpu
   ```
3. On the deployment, set the same key as `BREV_API_KEY`, and
   `BREV_INSTANCE_ID` to the instance's id (`brev ls`).

A stopped box keeps its disk, models and port address; only storage is billed.

## Speed and progress

- **Wan 2.2 Lightning** (lightx2v, Apache-2.0) is loaded on top of Wan 2.2: a
  clip takes 4 steps without CFG instead of 40 with it, about a tenth of the
  time. `GPU_WAN_FAST=0` in `qs-gpu.env` keeps the full 40-step render. If the
  LoRA cannot load, Wan renders at 40 steps by itself.
- Wan renders at 480p (`GPU_WAN_RES=720` for 720p); the app's cut scales it up.
- The app sends every scene to Wan by default, so one model stays on the GPU
  instead of swapping between scenes.
- HunyuanVideo 1.5 runs 30 steps (`GPU_HUNYUAN_STEPS`).
- **Fair turns:** jobs from different videos take turns (the video served
  longest ago goes next), and same-shape Wan scenes from every video share a
  batch, so a new video never waits behind another video's whole queue.
- **Time limit:** no job holds the GPU longer than 5 minutes of rendering
  (`GPU_JOB_MAX_SECONDS`, `0` for none); past it the job fails and the app
  hands the scene to its next engine. HunyuanVideo renders at 480p
  (`GPU_HUNYUAN_RES=720` for 720p) to stay inside it.
- **All scenes at once:** a video's Wan text-to-video scenes of the same
  shape are made in one pipeline call and finish together (`GPU_BATCH`,
  default 10; `1` for one at a time). A batch too big for memory splits in
  half until it fits. The app starts every scene at once; only a scene that
  says it carries straight on waits for the one before.
- **Lip sync (LatentSync 1.6):** the clip's missing frames (16 fps to the
  25 it works in) are made by motion interpolation, not repeated, so the face
  and mouth move smoothly. A line up to 1.6× its clip slows the clip to fit
  before the mouth is drawn (`GPU_LIPSYNC_MAX_SLOW`); a longer one loops it.
  It runs 30 steps at guidance 2.0 (`GPU_LIPSYNC_STEPS`,
  `GPU_LIPSYNC_GUIDANCE`); `GPU_LIPSYNC_DEEPCACHE=1` is about twice as fast
  with a softer mouth.
- **The same person (face check):** after a clip is animated from a picture of
  a person (the creator keyframe), the face in it is compared with the face in
  the picture (insightface, CPU, ~4 s). Below `GPU_FACE_MIN` (0.35; the same
  person scores 0.5+, a different one under 0.15) it is made again with another
  seed, up to `GPU_FACE_RETRIES` (2) more times, and the best take is kept.
  Nothing fails because of it: no face to judge, or no face environment, and
  the first take stands. The server installs it by itself the first time it
  starts without it (`bash gpu/setup-face.sh` does the same by hand;
  `GPU_FACE_AUTOINSTALL=0` turns that off); `/health` says `"face": true` when
  it is on. Each take is logged: `sudo journalctl -u qs-gpu | grep "face match"`.
- `GET /v1/queue` says which job is on the GPU, at which step, and the order
  of the rest; the app's board shows it per scene. Reading it never counts as
  use, so an open board does not keep the box awake.

## Updating (nothing to do)

The box updates itself: each time the service starts — including every time
the app wakes the box — `update.sh` runs first (`ExecStartPre`). It
fast-forwards `~/V10` to `main`, copies `server.py` and `music_runner.py` into
`~/qs-gpu` if they parse, and installs new `requirements.txt` entries. It never
stops the server from starting: with no GitHub, a dirty checkout or a file that
does not parse, it keeps what is installed. Look at what it did with
`sudo journalctl -u qs-gpu | grep '\[update\]'`.

Turn it on once, on a box that was set up before this existed:

```bash
cd ~/V10 && git pull -q && bash gpu/enable-auto-update.sh && sudo systemctl restart qs-gpu
```

To turn it off: `sudo rm /etc/systemd/system/qs-gpu.service.d/auto-update.conf && sudo systemctl daemon-reload`.
A box that stays up for days only updates when it next starts.

## Restarting safely

A restart (`systemctl restart qs-gpu`, an update) takes no new job, lets the
one on the GPU finish and report, then restarts; waiting jobs are picked up
again after. It waits up to 20 minutes (`GPU_DRAIN_SECONDS`), so the restart
command can take that long. `sudo systemctl kill -s KILL qs-gpu` restarts at
once and loses the job on the GPU.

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
