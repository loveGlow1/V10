/* "Remove the lip sync" is its own setting: it never mutes the video. */
export const title = "lip sync off keeps the voice";

export default async function check({ has, root, join, readFileSync, load }) {
  const S = await load("sound");
  const L = await load("plan");
  const C = await load("cut-settings");
  const cmd = S.lipSyncCommand;

  // The message that was turned into "mute everything" (version 2 of the water-bottle video).
  has(cmd("remove the lip sync") === false && cmd("Remove the lyp sync".replace("lyp", "lip")) === false, "'remove the lip sync' is the lip-sync setting off");
  has(["turn off lip sync", "no lip sync", "disable the lip sync", "get rid of the lip sync", "remove lip sync keep only the voice over", "don't use lip sync", "lip sync off"].every((t) => cmd(t) === false), "…in the ways people say it, with or without 'keep the voice over'");
  has(["add lip sync", "bring back the lip sync", "turn on lip sync", "enable lip sync"].every((t) => cmd(t) === true), "…and back on");
  has(cmd("make the hook funnier") === null && cmd("remove the voiceover") === null && cmd("the lip sync is bad") === null, "anything else is left to the editor, including a complaint about it");
  has(cmd("remove the lip sync and then rewrite scene 2 so it is shorter and add a big call to action at the end please") === null, "a long message that mentions it goes to the editor, not the shortcut");

  // The setting itself.
  has(L.normalizeCut({ lipSync: false }).lipSync === false && L.normalizeCut({ lipSync: true }).lipSync === true && L.normalizeCut({ lipSync: "no" }) === undefined, "the plan keeps a lip-sync setting that is a real yes or no");
  const plan = (cut) => ({ pipeline: "ugc_influencer", aspect: "9:16", music: "", scenes: [{ n: 1, duration: 4, voiceover: "Hi.", engine: "avatar" }], cut });
  has(C.resolveCut(plan(undefined)).lipSync === true && C.resolveCut(plan({ audio: "none" })).lipSync === true && C.resolveCut(plan({ lipSync: false })).lipSync === false, "lip sync is on unless it is turned off, and does not depend on the sound setting");

  // Where it is used.
  const cl = readFileSync(join(root, "src/lib/video/compose-local.ts"), "utf8");
  const pr = readFileSync(join(root, "src/lib/video/production.ts"), "utf8");
  const ae = readFileSync(join(root, "src/lib/video/apply-edit.ts"), "utf8");
  const ws = readFileSync(join(root, "src/lib/video/workspace.ts"), "utf8");
  const rt = readFileSync(join(root, "src/app/api/video/[id]/plan/route.ts"), "utf8");
  const ed = readFileSync(join(root, "src/lib/video/editor.ts"), "utf8");
  has(/const talking = cut\.lipSync \? pick\(scene\.n, "avatar"\) : undefined/.test(cl), "with lip sync off the cut uses the clip as filmed (and so the voice-over and the UGC captions)");
  has(/if \(!clone && plan\.cut\?\.lipSync === false\) continue;/.test(pr), "with lip sync off nothing is sent to be lip-synced");
  has(/function pic\(n\)/.test(ws) && !/media\(s\.n,'avatar'\)\|\|media\(s\.n,'video'\)/.test(ws), "the board shows the plain clips when lip sync is off");
  has(/export async function setLipSync/.test(ae) && /heardAgain = !input\.on && loaded\.plan\.cut\?\.audio === "none"/.test(ae) && /charge: 0/.test(ae), "turning it off is free, and gives a silent cut its voice-over back");
  has(/lipSyncCommand\(prompt\)/.test(ws) && /lipSyncCommand\(note\)/.test(rt), "both ways a chat message reaches the editor try the shortcut first");
  has(/LIP SYNC \(.*\) is NOT the sound: set cut\.lipSync false and leave cut\.audio exactly as it is/.test(ed), "the editor is told that lip sync is not the sound, and never to mute for it");

  // A lip-sync-only render must wake the box.
  has(/await readyGpu\(120_000\);\s*\n\s*const sent = await submitGpuLine/.test(pr), "lip sync and music wake the GPU before they are sent, even when no clip needs making");
}
