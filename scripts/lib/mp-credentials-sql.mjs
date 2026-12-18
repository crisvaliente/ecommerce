import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { assertLocalMutationOptIn } from "./local-auth-fixtures.mjs";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const docker = ["--host", "unix:///var/run/docker.sock"];
const container = "supabase_db_ecommerce";
const failure = () => ({ code: 1, stdout: "", stderr: "local_sql_failed" });

// Never reject with a child-process Error: it may contain SQL or private output.
function execute(command, args, input) {
  return new Promise((resolve) => {
    const child = execFile(command, args, {
      cwd, encoding: "utf8", timeout: 8000, maxBuffer: 1024 * 1024,
      // Both status discovery and execution must use the local Docker socket.
      // Do not forward ambient credential variables or remote Docker contexts.
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DOCKER_HOST: "unix:///var/run/docker.sock" },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }));
    child.stdin.on("error", () => {}); // EPIPE is reported by the process callback.
    child.stdin.end(input);
  });
}

export async function runLocalSql({ sqlFilePath }, {
  executeImpl = execute, readFileImpl = readFile, optIn = assertLocalMutationOptIn,
} = {}) {
  try {
    optIn();
    // Do not use the fixture loader: it creates a service client and uses the
    // ambient Docker context. Only reuse its explicit operator opt-in here.
    const status = await executeImpl("pnpm", ["exec", "supabase", "status", "-o", "env"]);
    if (status.code !== 0) return failure();
    const value = (key) => status.stdout.match(new RegExp(`^${key}="([^"]+)"$`, "m"))?.[1];
    const api = new URL(value("API_URL"));
    const rest = new URL(value("REST_URL"));
    if (api.href !== "http://127.0.0.1:55491/" || rest.href !== `${api.origin}/rest/v1`) return failure();
    const identity = await executeImpl("docker", [...docker, "inspect", "--format",
      "{{.Id}}|{{.Name}}|{{.Config.Image}}|{{.State.Health.Status}}|{{json .NetworkSettings.Ports}}", container]);
    if (identity.code !== 0) return failure();
    const [id, name, image, health, portsJson] = identity.stdout.trim().split("|");
    const ports = JSON.parse(portsJson)["5432/tcp"] ?? [];
    if (!/^[a-f0-9]{64}$/.test(id) || name !== `/${container}` ||
        image !== "public.ecr.aws/supabase/postgres:15.8.1.085" || health !== "healthy" ||
        !ports.length || !ports.every(({ HostIp, HostPort }) =>
          ["127.0.0.1", "0.0.0.0", "::", "::1"].includes(HostIp) && HostPort === "55476")) return failure();

    // Read SQL only AFTER identity checks; stdin only, never argv/env. Pin the
    // inspected container ID so replacement of its name cannot redirect SQL.
    const sql = await readFileImpl(sqlFilePath, "utf8");
    const result = await executeImpl("docker", [...docker, "exec", "-i", id,
      "psql", "-X", "-h", "/var/run/postgresql", "-p", "5432", "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1",
      "-v", "VERBOSITY=verbose", "-At", "-f", "-"], sql);
    if (result.code === 0) return { code: 0, stdout: result.stdout, stderr: "" };
    // Return only allowlisted unique-constraint metadata, never DETAIL/SQL.
    if (/ERROR:\s+23505:/.test(result.stderr)) {
      for (const constraint of ["empresa_mercadopago_pkey", "empresa_mercadopago_mp_user_id_live_mode_key"]) {
        if (result.stderr.split("\n").some((line) => line.trim() === `CONSTRAINT NAME:  ${constraint}`)) {
          return { code: 1, stdout: "", stderr: constraint };
        }
      }
    }
    return failure();
  } catch {
    return failure();
  }
}
