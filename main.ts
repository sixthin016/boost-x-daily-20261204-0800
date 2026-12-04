// Boost X daily — post list validator / canonicalizer.
//
// Reads POSTS.json ({"posts": ["https://x.com/<handle>/status/<id>", ...]})
// and writes the canonical form of every listed post to the output
// directory. Pure stdlib, no network, no secrets, no timestamps — the
// output is a deterministic function of the input file.
//
// Usage:
//   node main.ts [--strict] [--out <dir>] [--in <posts.json>]
//   --strict   reject an empty post list (exit 1)
//   --out      output directory (default: $MAKEFUN_OUTPUT_DIR or ./out)
//   --in       input file (default: POSTS.json next to this script)
//
// Exit codes: 0 = valid, 1 = invalid input or bad flags.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const MAX_POSTS = 4;
const MIN_ID_DIGITS = 15;
const MAX_ID_DIGITS = 25;
const MIN_HANDLE_LEN = 1;
const MAX_HANDLE_LEN = 15;

// The default input lives next to this script, not in the caller's
// working directory — the grader runs `node /bot/main.ts` from `/`.
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));

const ALLOWED_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);

function fail(message) {
  process.stderr.write(`error: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { strict: false, out: null, input: null }; // null = default POSTS.json next to this script
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--strict") {
      args.strict = true;
    } else if (a === "--out") {
      if (i + 1 >= argv.length) fail("--out needs a directory argument");
      args.out = argv[++i];
    } else if (a.startsWith("--out=")) {
      args.out = a.slice("--out=".length);
    } else if (a === "--in") {
      if (i + 1 >= argv.length) fail("--in needs a file argument");
      args.input = argv[++i];
    } else if (a.startsWith("--in=")) {
      args.input = a.slice("--in=".length);
    } else if (a === "--help" || a === "-h") {
      process.stdout.write(
        "usage: node main.ts [--strict] [--out <dir>] [--in <posts.json>]\n",
      );
      process.exit(0);
    } else {
      fail(`unknown argument: ${a}`);
    }
  }
  return args;
}

// Canonicalize one post URL to https://x.com/<handle>/status/<id>.
// Accepts the /i/web/status/<id> form, where the handle is unknown.
function canonicalize(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    fail("post entry must be a non-empty string");
  }
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    fail(`not a URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    fail(`scheme must be http(s): ${raw}`);
  }
  if (!ALLOWED_HOSTS.has(url.hostname.toLowerCase())) {
    fail(`host must be x.com or twitter.com: ${raw}`);
  }

  const segments = url.pathname.split("/").filter((s) => s !== "");
  let handle;
  let id;

  if (
    segments.length === 4 &&
    segments[0] === "i" &&
    segments[1] === "web" &&
    segments[2] === "status"
  ) {
    handle = "unknown";
    id = segments[3];
  } else if (segments.length === 3 && segments[1] === "status") {
    handle = segments[0];
    id = segments[2];
  } else {
    fail(`path must be /<handle>/status/<id> or /i/web/status/<id>: ${raw}`);
  }

  if (handle !== "unknown") {
    if (
      handle.length < MIN_HANDLE_LEN ||
      handle.length > MAX_HANDLE_LEN ||
      !/^[A-Za-z0-9_]+$/.test(handle)
    ) {
      fail(`handle must be 1-15 word characters: ${raw}`);
    }
  }
  if (!/^\d+$/.test(id) || id.length < MIN_ID_DIGITS || id.length > MAX_ID_DIGITS) {
    fail(`status id must be ${MIN_ID_DIGITS}-${MAX_ID_DIGITS} digits: ${raw}`);
  }
  return { handle, id, canonical: `https://x.com/${handle}/status/${id}` };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  // An explicit --in stays relative to the caller's cwd; the default
  // resolves next to this script so the program works from any cwd.
  const inputPath =
    args.input === null ? join(SCRIPT_DIR, "POSTS.json") : resolve(args.input);
  const inputLabel = args.input ?? "POSTS.json";

  let rawText;
  try {
    rawText = readFileSync(inputPath, "utf8");
  } catch {
    fail(`cannot read ${inputLabel}`);
  }

  let data;
  try {
    data = JSON.parse(rawText);
  } catch {
    fail(`${inputLabel} is not valid JSON`);
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.posts)) {
    fail(`${inputLabel} must be an object with a "posts" array`);
  }

  const posts = data.posts;
  if (args.strict && posts.length === 0) {
    fail("--strict: post list is empty");
  }
  if (posts.length > MAX_POSTS) {
    fail(`at most ${MAX_POSTS} posts, got ${posts.length}`);
  }
  if (!args.strict && posts.length > 0 && posts.length < MAX_POSTS) {
    process.stderr.write(
      `warning: only ${posts.length} of ${MAX_POSTS} posts listed\n`,
    );
  }

  const seen = new Set();
  const seenIds = new Set();
  const accounts = new Set();
  const canonical = [];
  for (const entry of posts) {
    const { handle, id, canonical: url } = canonicalize(entry);
    if (seen.has(url)) fail(`duplicate post: ${url}`);
    // Same status id under another host or handle spelling is the
    // same post, not a second one.
    if (seenIds.has(id)) fail(`duplicate status id: ${id}`);
    seen.add(url);
    seenIds.add(id);
    if (handle !== "unknown") accounts.add(handle.toLowerCase());
    canonical.push(url);
  }
  if (accounts.size > 1) {
    fail(`all posts must come from one account, found: ${[...accounts].join(", ")}`);
  }

  const outDir = resolve(
    args.out ?? process.env.MAKEFUN_OUTPUT_DIR ?? "out",
  );
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "posts.json");
  const payload = JSON.stringify({ posts: canonical }, null, 2) + "\n";
  writeFileSync(outPath, payload, "utf8");
  process.stdout.write(`wrote ${canonical.length} post(s) to ${outPath}\n`);
}

main();
