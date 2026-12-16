#!/usr/bin/env node
/* Profile pictures: what may be chosen, where it is stored, and that the
 * app shows it and can take it away.
 *
 *   npm run check:avatar
 *
 * lib/avatar.ts (the rules), the storage policies that keep a picture to its
 * owner, and the places the picture is shown. Offline. */

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.cwd();
const out = join(root, "node_modules", ".cache", "quickstark-avatar");
mkdirSync(out, { recursive: true });
const config = join(out, "tsconfig.json");
writeFileSync(config, JSON.stringify({
  compilerOptions: { outDir: ".", rootDir: join(root, "src"), module: "esnext", target: "es2022", moduleResolution: "bundler", skipLibCheck: true, strict: true, types: ["node"], lib: ["es2022", "dom"] },
  files: [join(root, "src/lib/avatar.ts")],
}));
execFileSync("npx", ["tsc", "-p", config], { stdio: "inherit" });
writeFileSync(join(out, "package.json"), JSON.stringify({ type: "module" }));
const A = await import(join(out, "lib/avatar.js"));
const read = (p) => readFileSync(join(root, p), "utf8");

let failed = 0, passed = 0;
const has = (cond, t, d) => { if (cond) { passed++; console.log(`ok    ${t}`); } else { failed++; console.log(`FAIL  ${t}${d ? `\n        ${d}` : ""}`); } };

has(A.checkAvatarFile({ type: "image/jpeg", size: 200_000 }).ok, "a JPEG is accepted");
has(A.checkAvatarFile({ type: "image/png", size: 200_000 }).ok && A.checkAvatarFile({ type: "image/webp", size: 1 }).ok, "PNG and WebP are accepted");
has(!A.checkAvatarFile({ type: "image/svg+xml", size: 100 }).ok, "an SVG is refused (it can carry script)");
has(!A.checkAvatarFile({ type: "image/gif", size: 100 }).ok && !A.checkAvatarFile({ type: "application/pdf", size: 100 }).ok, "a GIF or a PDF is refused");
has(!A.checkAvatarFile({ type: "image/png", size: 0 }).ok, "an empty file is refused");
has(!A.checkAvatarFile({ type: "image/png", size: 9 * 1024 * 1024 }).ok, "a picture over 8 MB is refused, with a message that says so");
const big = A.checkAvatarFile({ type: "image/png", size: 9 * 1024 * 1024 });
has(!big.ok && /8 MB/.test(big.message), "the message names the limit");

has(A.avatarPath("user-1", "image/webp", 1700000000000) === "user-1/avatar-1700000000000.webp", "a picture is stored in the owner's own folder under a fresh name");
has(A.avatarPath("user-1", "image/webp", 1) !== A.avatarPath("user-1", "image/webp", 2), "a changed picture never reuses a cached address");
has(A.avatarPath("u", "image/png", 5) === "u/avatar-5.png" && A.avatarPath("u", "image/jpeg", 5) === "u/avatar-5.jpg", "a file is named for the type the browser really made (older Safari turns WebP into PNG)");

const url = "https://x.supabase.co/storage/v1/object/public/avatars/user-1/avatar-5.webp";
has(A.readAvatarUrl({ avatar_url: url }) === url, "the account's picture address is read back");
has(A.readAvatarUrl({ avatar_url: "javascript:alert(1)" }) === null && A.readAvatarUrl({ avatar_url: "http://x/y.png" }) === null, "only an https address is ever shown");
const project = "https://x.supabase.co";
has(A.readAvatarUrl({ avatar_url: url }, project) === url, "an address in this project's avatars bucket is shown");
has(A.readAvatarUrl({ avatar_url: "https://tracker.example/p.png" }, project) === null, "an address anywhere else is never loaded, even though the user can edit their own metadata");
has(A.readAvatarUrl({ avatar_url: "https://x.supabase.co/storage/v1/object/public/project-assets/a.png" }, project) === null, "nor one in another bucket of the same project");
has(A.readAvatarUrl({}) === null && A.readAvatarUrl(null) === null && A.readAvatarUrl({ avatar_url: 7 }) === null, "no picture, or a bad value, means the initial is shown");
has(A.avatarPathFromUrl(url) === "user-1/avatar-5.webp", "the stored file can be found from its address, to remove it");
has(A.avatarPathFromUrl(`${url}?t=1`) === "user-1/avatar-5.webp", "a query string does not change which file it is");
has(A.avatarPathFromUrl(null) === null && A.avatarPathFromUrl("https://elsewhere.example/a.png") === null, "an address that is not ours points at no file of ours");

const sql = read("supabase/migrations/20261216120000_profile_pictures.sql");
has(/'avatars', 'avatars', true, 1048576/.test(sql), "the bucket is public with a 1 MB cap");
has(!/for select\s*\n?\s*using \(bucket_id = 'avatars'\)/.test(sql) && /for select to authenticated[\s\S]{0,120}auth\.uid\(\)::text/.test(sql), "nobody can list the bucket: a listing would expose every user's id; a person sees only their own folder");
has(!/svg/i.test(sql), "the bucket does not accept SVG");
has((sql.match(/\(storage\.foldername\(name\)\)\[1\] = auth\.uid\(\)::text/g) ?? []).length >= 5, "seeing, adding, replacing and removing are each limited to the person's own folder");
has(!/for all|to anon|to public/i.test(sql.replace(/storage\.objects for select/g, "")), "no write is open to anyone signed out");

const settings = read("src/app/dashboard/components/AccountSettingsModal.tsx");
has(/Profile picture/.test(settings) && !/Picture uploads aren't available yet/.test(settings), "settings offers the upload, not the old 'not available yet' note");
has(/checkAvatarFile\(file\)/.test(settings) && /squareAvatarBlob\(file\)/.test(settings), "a chosen file is checked and shrunk before it is sent");
has(/avatar_url: publicUrl/.test(settings) && /avatar_url: null/.test(settings), "a picture can be saved and removed from the account");
has(/<input\s+ref=\{avatarInput\}/.test(settings) && settings.indexOf("ref={avatarInput}") < settings.indexOf('<Row title="Profile picture"'), "the file input sits outside Row, which remounts its children on every render and would lose a choice made in an open file dialog");
has(/contentType: blob\.type/.test(settings), "the file is stored as the type it is");
has(/AccountAvatar/.test(read("src/app/dashboard/components/TopNav.tsx")) && /AccountAvatar/.test(read("src/app/dashboard/components/Sidebar.tsx")), "the header and the drawer both show it");
has(/USER_UPDATED/.test(read("src/app/dashboard/components/AccountAvatar.tsx")), "a change shows everywhere without a reload");

console.log(`\n${failed ? `${failed} checks failed.` : "All avatar checks passed."} (${passed} passed)`);
process.exit(failed ? 1 : 0);
