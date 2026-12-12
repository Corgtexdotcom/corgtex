import { randomUUID, X509Certificate } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import net from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { POSTGRES_CLIENT_IMAGE } from "./run-postgres-restore-rehearsal.mjs";
import { SOURCE_IMAGE, SOURCE_CONFIG_IMAGE, SOURCE_PINS, verifyBundle, pinnedBytes, readSourceBaseline, check, ATTEST_SQL, assertRuntime, collectCorpus, compareCorpus } from "./synthetic-ops-source.mjs";
import { localToolEnvironment } from "./synthetic-subprocess.mjs";
import { HOST } from "./probe-ops-azure-target.mjs";

export const LABEL = "corgtex.synthetic.ops";
export const LOCAL_CLIENT_HOST = "synthetic-target.invalid";
export const SOURCE_PHASES = Object.freeze(["LOAD_IMAGE", "INSPECT_SOURCE_IMAGE", "INSPECT_CLIENT_IMAGE", "TLS", "CREATE_NETWORK", "START_CONTAINER", "INSPECT_NETWORK", "WAIT_DATABASE", "RESTORE", "SOURCE_ATTESTATION", "CORPUS", "ROUTES", "CLIENT_TRANSPORT", "READY"]);
export const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
export async function relay(bind, host, port) {
  const sockets = new Set();
  const server = net.createServer(socket => {
    const upstream = net.connect({ host, port });
    sockets.add(socket); sockets.add(upstream);
    socket.pipe(upstream); upstream.pipe(socket);
    for (const s of [socket, upstream]) {
      s.on("error", () => { socket.destroy(); upstream.destroy(); });
      s.on("close", () => { sockets.delete(s); socket.destroy(); upstream.destroy(); });
    }
  });
  await new Promise((yes, no) => { server.once("error", no); server.listen(0, bind, yes); });
  return { port: server.address().port, close: () => new Promise(done => { for (const s of sockets) s.destroy(); server.close(done); }) };
}
export async function withDatabase(config, run) {
  const client = new pg.Client({ ...config, connectionTimeoutMillis: 5000, query_timeout: 10000 });
  const timer = setTimeout(() => client.connection?.stream?.destroy(), 60000);
  try { await client.connect(); return await run(client); }
  finally { try { await client.end(); } finally { clearTimeout(timer); } }
}
export function dockerTools(supervisor, deadline, env = process.env) {
  return args => supervisor.run("docker", args, { deadline, env: localToolEnvironment(env), maxBytes: 4 * 1024 * 1024 });
}

// The init banner precedes the final TCP listener. Connecting through the
// relay too soon can turn a refusal into an unexpected TLS disconnect.
export async function sourceListenerReady(docker, container) {
  const status = await docker(["exec", container, "sh", "-c",
    'status=0; pg_isready -q -h 127.0.0.1 -p 5432 -U postgres -d postgres -t 1 || status=$?; echo "$status"']);
  // Only rejecting connections (1) and no response (2) are retryable.
  check(["0", "1", "2"].includes(status), "SOURCE_LISTENER_PROBE_FAILED");
  return status === "0";
}

export async function resolveSourceImage(docker) {
  let images;
  try { images = JSON.parse(await docker(["image", "inspect", SOURCE_IMAGE])); }
  catch (error) {
    if (error.code !== "CHILD_FAILED") throw error;
    images = JSON.parse(await docker(["image", "inspect", SOURCE_CONFIG_IMAGE]));
  }
  check(images.length === 1 && [SOURCE_IMAGE, SOURCE_CONFIG_IMAGE].includes(images[0].Id)
    && images[0].Architecture === "arm64" && images[0].Os === "linux", "SOURCE_IMAGE_MISMATCH");
  return images[0].Id;
}
export async function inspectSource(docker, owned) {
  check(/^[a-f0-9-]{36}$/u.test(owned.id) && owned.network === `syn-ops-${owned.id}` && owned.container === `syn-source-${owned.id}`, "FIXTURE_IDENTITY_INVALID");
  const [network] = JSON.parse(await docker(["network", "inspect", owned.network]));
  const [container] = JSON.parse(await docker(["inspect", owned.container]));
  check(network.Internal === true && network.EnableIPv6 === false && network.Labels?.[LABEL] === owned.id
    && container.Config.Labels?.[LABEL] === owned.id
    && [SOURCE_IMAGE, SOURCE_CONFIG_IMAGE].includes(owned.image ?? SOURCE_IMAGE)
    && container.Image === (owned.image ?? SOURCE_IMAGE)
    && Object.keys(container.NetworkSettings.Networks).join() === owned.network
    && Object.keys(container.HostConfig.PortBindings ?? {}).length === 0, "FIXTURE_NETWORK_OR_OWNER_DRIFT");
  const address = container.NetworkSettings.Networks[owned.network].IPAddress;
  const gateway = network.IPAM.Config[0].Gateway;
  check(net.isIPv4(address) && net.isIPv4(gateway), "FIXTURE_NETWORK_ADDRESS_INVALID");
  return { address, gateway };
}
// Preparation and qualification use the same wrapper and gateway binding. The
// local variant can reach only the label-verified source, never an Azure endpoint.
export async function clientTransport({ supervisor, deadline, directory, owned, target, env = process.env }) {
  check(["local", "azure"].includes(target), "CLIENT_TRANSPORT_TARGET_INVALID");
  const { address, gateway } = await inspectSource(dockerTools(supervisor, deadline, env), owned);
  const hostname = target === "local" ? LOCAL_CLIENT_HOST : HOST;
  const bridge = await relay(gateway, target === "local" ? address : HOST, 5432);
  const bin = resolve(directory, "client-bin");
  let created = false;
  try {
    const dockerPath = (await supervisor.run("which", ["docker"], { deadline, env: localToolEnvironment(env) })).trim();
    check(/^\/[A-Za-z0-9_./-]+$/u.test(dockerPath), "DOCKER_PATH_INVALID");
    mkdirSync(bin, { mode: 0o700 }); created = true;
    writeFileSync(`${bin}/docker`, `#!/bin/sh\n[ "$1" = run ] || exit 91\nshift\nexec '${dockerPath}' run --pull=never --label '${LABEL}=${owned.id}' --add-host '${hostname}:${gateway}' "$@"\n`, { mode: 0o700, flag: "wx" });
    chmodSync(`${bin}/docker`, 0o700);
    return { port: bridge.port, hostname, env: { ...localToolEnvironment(env), PATH: `${bin}:${env.PATH}` },
      close: async () => { try { await bridge.close(); } finally { rmSync(bin, { recursive: true, force: true }); } } };
  } catch (e) {
    await bridge.close(); if (created) rmSync(bin, { recursive: true, force: true }); throw e;
  }
}
export async function probeLocalClientTransport({ supervisor, deadline, directory, owned, config, env = process.env }) {
  const transport = await clientTransport({ supervisor, deadline, directory, owned, target: "local", env });
  const clientDir = resolve(directory, "transport-client"), input = resolve(directory, "transport-input.json");
  try {
    mkdirSync(clientDir, { mode: 0o700 });
    const ca = readFileSync(`${directory}/tls/ca.crt`, "utf8");
    save(input, { owned, tempDir: clientDir, artifactDir: clientDir,
      sourceConfig: { dockerHost: owned.container, port: 5432, user: "fixture_reader", database: "source", password: "synthetic-local-only", sslmode: "require", sourceTlsRootCert: ca },
      targetAdminConfig: { host: LOCAL_CLIENT_HOST, dockerHost: LOCAL_CLIENT_HOST, port: transport.port, user: "fixture_reader", database: "source",
        password: "synthetic-local-only", sslmode: "verify-full", targetTlsRootCert: ca, targetTlsRootCertFingerprints: [new X509Certificate(ca).fingerprint256] } });
    await supervisor.run(process.execPath, [fileURLToPath(new URL("./synthetic-ops-worker.mjs", import.meta.url)), "transport", input],
      { deadline, env: transport.env });
    const docker = dockerTools(supervisor, deadline, env);
    const clients = (await docker(["ps", "-aq", "--filter", `label=${LABEL}=${owned.id}`])).split(/\s+/u).filter(Boolean);
    for (const id of clients) {
      const [c] = JSON.parse(await docker(["inspect", id]));
      check(c.Name === `/${owned.container}` && c.Config.Labels?.[LABEL] === owned.id, "LOCAL_CLIENT_CLOSE_UNPROVEN");
    }
    // psql must exit naturally and its single reader session must be gone.
    await withDatabase(config, async c => {
      const until = Math.min(deadline, Date.now() + 5000);
      do {
        if ((await c.query("SELECT count(*)::int AS count FROM pg_stat_activity WHERE usename='fixture_reader'")).rows[0].count === 0) return;
        await new Promise(r => setTimeout(r, 100));
      } while (Date.now() < until);
      check(false, "LOCAL_CLIENT_CLOSE_UNPROVEN");
    });
    return { status: "LOCAL_CLIENT_TRANSPORT_PASS", client: "unchanged-probeTargetClientConnection", hostname: LOCAL_CLIENT_HOST,
      gatewayRelay: true, tlsMode: "verify-full", disconnected: true, clientContainerAbsent: true, providerEffects: 0 };
  } finally {
    rmSync(input, { force: true }); rmSync(clientDir, { recursive: true, force: true }); await transport.close();
  }
}
export async function bootstrapSource({ bundle, directory, evidenceDirectory, supervisor, deadline }) {
  check(process.platform === "linux" && process.arch === "arm64", "SOURCE_BOOTSTRAP_REQUIRES_LINUX_ARM64");
  verifyBundle(bundle);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const docker = dockerTools(supervisor, deadline);
  const phase = value => {
    check(SOURCE_PHASES.includes(value), "SOURCE_PHASE_INVALID");
    writeFileSync(resolve(evidenceDirectory, "source-phase.json"), JSON.stringify({ phase: value }) + "\n", { mode: 0o600 });
  };
  // The tar is pinned before loading. Runtime tools never pull an image.
  phase("LOAD_IMAGE");
  await docker(["load", "--input", resolve(bundle, "source-image.tar")]);
  phase("INSPECT_SOURCE_IMAGE");
  const image = await resolveSourceImage(docker);
  phase("INSPECT_CLIENT_IMAGE");
  await docker(["image", "inspect", POSTGRES_CLIENT_IMAGE]);
  const id = randomUUID(), owned = { id, network: `syn-ops-${id}`, container: `syn-source-${id}`, image };
  save(`${directory}/local-owner.json`, owned);
  save(`${evidenceDirectory}/local-owner.json`, owned);
  phase("TLS");
  const tls = resolve(directory, "tls"); mkdirSync(tls, { mode: 0o700 });
  const tool = (args) => supervisor.run("openssl", args, { deadline, env: localToolEnvironment() });
  await tool(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${tls}/ca.key`, "-out", `${tls}/ca.crt`, "-days", "2", "-subj", "/CN=Synthetic Ops CA"]);
  await tool(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-keyout", `${tls}/server.key`, "-out", `${tls}/server.csr`, "-subj", "/CN=localhost"]);
  writeFileSync(`${tls}/server.ext`, `subjectAltName=DNS:localhost,DNS:${LOCAL_CLIENT_HOST},IP:127.0.0.1\nextendedKeyUsage=serverAuth\n`, { mode: 0o600, flag: "wx" });
  await tool(["x509", "-req", "-in", `${tls}/server.csr`, "-CA", `${tls}/ca.crt`, "-CAkey", `${tls}/ca.key`, "-CAcreateserial", "-out", `${tls}/server.crt`, "-days", "2", "-extfile", `${tls}/server.ext`]);
  chmodSync(`${tls}/server.key`, 0o644);
  phase("CREATE_NETWORK");
  await docker(["network", "create", "--internal", "--label", `${LABEL}=${id}`, owned.network]);
  phase("START_CONTAINER");
  await docker(["run", "--pull=never", "-d", "--name", owned.container, "--label", `${LABEL}=${id}`, "--network", owned.network,
    "--memory", "1g", "--cpus", "1", "--mount", "type=tmpfs,destination=/var/lib/postgresql",
    "--mount", `type=bind,source=${tls},target=/tls,readonly`,
    "--mount", `type=bind,source=${resolve(bundle, "synthetic.dump")},target=/synthetic.dump,readonly`,
    "-e", "POSTGRES_PASSWORD=synthetic-local-only", "-e", "POSTGRES_INITDB_ARGS=--locale=en_US.utf8 --encoding=UTF8",
    "--entrypoint", "sh", image, "-c",
    "cp /tls/server.crt /tmp/server.crt && cp /tls/server.key /tmp/server.key && chown postgres:postgres /tmp/server.* && chmod 600 /tmp/server.key && exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/server.crt -c ssl_key_file=/tmp/server.key"]);
  phase("INSPECT_NETWORK");
  const { address } = await inspectSource(docker, owned);
  const bridge = await relay("127.0.0.1", address, 5432);
  const ca = readFileSync(`${tls}/ca.crt`, "utf8");
  const config = { host: "127.0.0.1", port: bridge.port, user: "postgres", password: "synthetic-local-only", database: "postgres", ssl: { ca, rejectUnauthorized: true } };
  try {
    phase("WAIT_DATABASE");
    let ready = false;
    const startupDeadline = Math.min(deadline, Date.now() + 60000);
    const startupDocker = dockerTools(supervisor, startupDeadline);
    while (Date.now() < startupDeadline && !ready) {
      const logs = await startupDocker(["logs", owned.container]);
      if (logs.includes("PostgreSQL init process complete") && await sourceListenerReady(startupDocker, owned.container)) {
        try { await withDatabase(config, c => c.query("SELECT 1")); ready = true; }
        catch (e) { if (!["ECONNREFUSED", "57P03"].includes(e.code)) throw e; }
      }
      if (!ready) await new Promise(r => setTimeout(r, 500));
    }
    check(ready, "SOURCE_STARTUP_UNPROVEN");
    phase("RESTORE");
    await withDatabase(config, c => c.query("CREATE DATABASE source TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'en_US.utf8' LC_CTYPE 'en_US.utf8'"));
    await docker(["exec", owned.container, "pg_restore", "--exit-on-error", "--no-owner", "--no-acl", "-U", "postgres", "-d", "source", "/synthetic.dump"]);
    phase("SOURCE_ATTESTATION");
    await withDatabase({ ...config, database: "source" }, async c => {
      assertRuntime((await c.query(ATTEST_SQL)).rows[0], "2.41");
      await c.query("CREATE ROLE fixture_reader LOGIN PASSWORD 'synthetic-local-only' NOSUPERUSER; ALTER ROLE fixture_reader SET default_transaction_read_only=on; GRANT CONNECT ON DATABASE source TO fixture_reader; GRANT USAGE ON SCHEMA public TO fixture_reader; GRANT SELECT ON ALL TABLES IN SCHEMA public TO fixture_reader; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO fixture_reader");
      for (const { oid } of (await c.query("SELECT oid FROM pg_largeobject_metadata")).rows) {
        check(Number.isSafeInteger(oid) && oid > 0, "SYNTHETIC_LO_ID_INVALID");
        await c.query(`GRANT SELECT ON LARGE OBJECT ${oid} TO fixture_reader`);
      }
    });
    phase("CORPUS");
    await withDatabase(config, c => c.query("CREATE DATABASE corpus TEMPLATE template0 ENCODING 'UTF8' LOCALE_PROVIDER libc LC_COLLATE 'en_US.utf8' LC_CTYPE 'en_US.utf8'"));
    const baseline = readSourceBaseline(bundle);
    const captured = await withDatabase({ ...config, database: "corpus" }, async c => {
      await c.query(pinnedBytes(bundle, "corpus.sql").toString());
      assertRuntime((await c.query(ATTEST_SQL)).rows[0], "2.41");
      return collectCorpus(c);
    });
    const comparison = compareCorpus(captured, baseline);
    check(comparison.observationsEqual && comparison.indexesValid, "SOURCE_BASELINE_DIVERGED");
    phase("ROUTES");
    const routes = await docker(["exec", owned.container, "cat", "/proc/net/route"]);
    check(!routes.split("\n").slice(1).some(row => row.trim().split(/\s+/u)[1] === "00000000"), "SOURCE_DEFAULT_ROUTE_PRESENT");
    phase("CLIENT_TRANSPORT");
    const clientTransport = await probeLocalClientTransport({ supervisor, deadline: Math.min(deadline, Date.now() + 60000), directory, owned, config });
    const receipt = { status: "SYNTHETIC_SOURCE_PREPARED", owned, pins: SOURCE_PINS,
      runtime: "PG18.6/en_US.utf8/libc2.41/vector0.8.2/linux-arm64", sourceCorpus: captured, comparison,
      clientTransport, tlsVerified: true, disconnected: true, noDefaultRoute: true, productionAccepted: false };
    save(`${directory}/source-ready.json`, receipt);
    phase("READY");
    return receipt;
  } finally { await bridge.close(); }
}
export async function cleanupLocal(docker, owned) {
  check(/^[a-f0-9-]{36}$/u.test(owned.id), "FIXTURE_IDENTITY_INVALID");
  const ids = (await docker(["ps", "-aq", "--filter", `label=${LABEL}=${owned.id}`])).split(/\s+/u).filter(Boolean);
  for (const id of ids) {
    const [container] = JSON.parse(await docker(["inspect", id]));
    check(container.Config.Labels?.[LABEL] === owned.id, "FIXTURE_CLEANUP_OWNER_MISMATCH");
    await docker(["rm", "-f", "-v", id]);
  }
  const networks = JSON.parse(await docker(["network", "ls", "--filter", `label=${LABEL}=${owned.id}`, "--format", "json"])
    .then(s => `[${s.split("\n").filter(Boolean).join(",")}]`));
  for (const n of networks) {
    const [network] = JSON.parse(await docker(["network", "inspect", n.ID]));
    check(network.Labels?.[LABEL] === owned.id && network.Name === owned.network && Object.keys(network.Containers ?? {}).length === 0, "FIXTURE_CLEANUP_OWNER_MISMATCH");
    await docker(["network", "rm", n.ID]);
  }
  check(!(await docker(["ps", "-aq", "--filter", `label=${LABEL}=${owned.id}`])), "FIXTURE_CLEANUP_UNPROVEN");
  check(!(await docker(["network", "ls", "--filter", `label=${LABEL}=${owned.id}`, "--format", "{{.ID}}"])), "FIXTURE_CLEANUP_UNPROVEN");
}
