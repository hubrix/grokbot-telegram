import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const setup = fileURLToPath(new URL("../scripts/setup.sh", import.meta.url));

describe("setup script", () => {
  it("generates secrets into files without printing them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tg-setup-"));
    const result = spawnSync("bash", [setup, "--generate-only"], {
      encoding: "utf8",
      env: { ...process.env, SECRETS_DIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    const combined = `${result.stdout}\n${result.stderr}`;

    const tg = (await readFile(join(dir, "tg_secret"), "utf8")).trim();
    const signing = (await readFile(join(dir, "signing_secret"), "utf8")).trim();
    assert.match(tg, /^[A-Za-z0-9_-]{32,}$/);
    assert.match(signing, /^[A-Za-z0-9_-]{32,}$/);
    assert.equal(combined.includes(tg), false);
    assert.equal(combined.includes(signing), false);

    const tgMode = (await stat(join(dir, "tg_secret"))).mode & 0o777;
    const signingMode = (await stat(join(dir, "signing_secret"))).mode & 0o777;
    assert.equal(tgMode, 0o600);
    assert.equal(signingMode, 0o600);
  });

  it("reuses existing secret files instead of rotating them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tg-setup-"));
    const first = spawnSync("bash", [setup, "--generate-only"], {
      encoding: "utf8",
      env: { ...process.env, SECRETS_DIR: dir },
    });
    assert.equal(first.status, 0, first.stderr);
    const tg = (await readFile(join(dir, "tg_secret"), "utf8")).trim();

    const second = spawnSync("bash", [setup, "--generate-only"], {
      encoding: "utf8",
      env: { ...process.env, SECRETS_DIR: dir },
    });
    assert.equal(second.status, 0, second.stderr);
    const tgAgain = (await readFile(join(dir, "tg_secret"), "utf8")).trim();
    assert.equal(tgAgain, tg);
  });

  it("loads allowlist values from gitignored secret files, not wrangler.toml", async () => {
    const wrangler = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
    assert.equal(/ALLOWED_USER_ID\s*=\s*"[^"]+"/.test(wrangler), false);
    assert.equal(/ALLOWED_CHAT_IDS\s*=\s*"[^"]+"/.test(wrangler), false);
    assert.match(wrangler, /gitignored|deploy time|Worker secret/i);

    const dir = await mkdtemp(join(tmpdir(), "tg-setup-"));
    await writeFile(join(dir, "allowed_user_id"), "YOUR_TELEGRAM_USER_ID\n", { mode: 0o600 });
    const result = spawnSync("bash", [setup, "--generate-only"], {
      encoding: "utf8",
      env: { ...process.env, SECRETS_DIR: dir },
    });
    assert.equal(result.status, 0, result.stderr);
  });

  it("keeps the bot token and webhook secret out of curl and wrangler argv", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tg-setup-"));
    const bin = await mkdtemp(join(tmpdir(), "tg-setup-bin-"));
    const curlArgv = join(dir, "curl.argv");
    const curlStdin = join(dir, "curl.stdin");
    const wranglerLog = join(dir, "wrangler.log");
    const token = "000000000:TESTTOKEN_setup_do_not_leak";
    const workerUrl = "https://worker.example.test/telegram";
    const routineUrl = "https://routine.example.test/webhook";

    await writeFile(
      join(bin, "curl"),
      `#!/usr/bin/env bash
set -euo pipefail
: >"$CURL_ARGV_FILE"
for arg in "$@"; do
  printf '%s\\0' "$arg" >>"$CURL_ARGV_FILE"
done
cat >"$CURL_STDIN_FILE"
printf '%s\\n' '{"ok":true}'
`,
      { mode: 0o755 }
    );
    await chmod(join(bin, "curl"), 0o755);

    const wrangler = join(bin, "wrangler");
    await writeFile(
      wrangler,
      `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >>"$WRANGLER_LOG"
cat >/dev/null
`,
      { mode: 0o755 }
    );
    await chmod(wrangler, 0o755);

    const generated = spawnSync("bash", [setup, "--generate-only"], {
      encoding: "utf8",
      env: { ...process.env, SECRETS_DIR: dir },
    });
    assert.equal(generated.status, 0, generated.stderr);
    const tgSecret = (await readFile(join(dir, "tg_secret"), "utf8")).trim();
    const signingSecret = (await readFile(join(dir, "signing_secret"), "utf8")).trim();

    const result = spawnSync("bash", [setup, "--skip-deploy"], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}${delimiter}${process.env.PATH}`,
        SECRETS_DIR: dir,
        WRANGLER: wrangler,
        TELEGRAM_BOT_TOKEN: token,
        WORKER_URL: workerUrl,
        ROUTINE_URL: routineUrl,
        CURL_ARGV_FILE: curlArgv,
        CURL_STDIN_FILE: curlStdin,
        WRANGLER_LOG: wranglerLog,
      },
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);

    const argvRaw = await readFile(curlArgv);
    const argv = argvRaw
      .toString("utf8")
      .split("\0")
      .filter(Boolean);
    const argvJoined = argv.join("\n");
    const curlInput = await readFile(curlStdin, "utf8");
    const wranglerArgs = await readFile(wranglerLog, "utf8");
    const combined = `${result.stdout}\n${result.stderr}\n${argvJoined}\n${wranglerArgs}`;

    assert.equal(argvJoined.includes(token), false, "bot token appeared in curl argv");
    assert.equal(argvJoined.includes(tgSecret), false, "webhook secret appeared in curl argv");
    assert.equal(wranglerArgs.includes(token), false);
    assert.equal(wranglerArgs.includes(tgSecret), false);
    assert.equal(wranglerArgs.includes(signingSecret), false);
    assert.equal(wranglerArgs.includes(routineUrl), false);
    assert.equal(combined.includes(token), false);
    assert.equal(combined.includes(tgSecret), false);
    assert.equal(combined.includes(signingSecret), false);

    const requestMaterial = `${argvJoined}\n${curlInput}`;
    assert.equal(requestMaterial.includes("setWebhook"), true);
    assert.equal(requestMaterial.includes(token), true);
    assert.equal(requestMaterial.includes(tgSecret), true);
    assert.equal(requestMaterial.includes(workerUrl), true);
  });
});
