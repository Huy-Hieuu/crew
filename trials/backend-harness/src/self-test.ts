import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { networkInterfaces } from 'node:os'
import { startHarness } from './index.ts'
import type { Harness } from './index.ts'
import { docker, inspectSandbox } from './sandbox.ts'
import { sandboxImage } from './network.ts'
import { fakeUpstream, gatewayChecks, toolChecks } from './fixtures.ts'
import { timestamp } from './timing.ts'

export async function selfTest() {
  const started = timestamp()
  let harness: Harness | undefined
  let networkName: string | undefined
  const upstream = await fakeUpstream()
  let failed = false
  let stage = 'gateway streaming, usage, auth and markers'
  try {
    const firstByte = await gatewayChecks()
    console.log('PASS streaming gateway, usage accounting and unchanged auth; header names only')
    console.log('PASS marker requests are listed by leaks()')
    console.log(`TIMING gateway_first_byte_ms=${firstByte.firstByteMs.toFixed(2)}`)
    stage = 'held MCP calls'
    const released = await toolChecks()
    console.log('PASS held send and permission return only after release (allow and deny)')
    console.log(
      `TIMING release_to_result_ms n=${released.count} p50=${released.p50.toFixed(2)} p95=${released.p95.toFixed(2)} p99=${released.p99.toFixed(2)}`,
    )
    stage = 'base image build'
    await docker([
      'build',
      '--tag',
      sandboxImage,
      '--file',
      fileURLToPath(new URL('../sandbox.Dockerfile', import.meta.url)),
      fileURLToPath(new URL('..', import.meta.url)),
    ])
    stage = 'closed network and relay startup'
    const harnessStarted = timestamp()
    harness = await startHarness({ upstreams: { fake: upstream.url } })
    console.log(`TIMING harness_start_ms=${(timestamp() - harnessStarted).toFixed(2)}`)
    const bridge = JSON.parse(await docker(['network', 'inspect', 'bridge'])) as {
      IPAM: { Config: { Gateway: string }[] }
    }[]
    const hostGateway = bridge[0]!.IPAM.Config[0]!.Gateway
    stage = 'sandbox connectivity, isolation and hardening'
    const hostAddresses = Object.values(networkInterfaces()).flatMap((addresses) =>
      (addresses ?? [])
        .filter((address) => address.family === 'IPv4' && !address.internal)
        .map((address) => address.address),
    )
    const coldStarted = timestamp()
    const sandbox = await harness.runSandbox({
      image: sandboxImage,
      runId: 'network',
      env: {},
      mounts: [],
      cmd: [
        'node',
        '--input-type=module',
        '-e',
        `
      import net from 'node:net';
      import dns from 'node:dns/promises';
      import fs from 'node:fs';
      import { execFileSync } from 'node:child_process';
      let failed = false;
      function check(name, success) { console.log((success ? 'PASS ' : 'FAIL ') + name + (success ? '' : ': unexpected result')); if (!success) failed = true; }
      const connect = (host, port) => new Promise(resolve => {
        const socket = net.connect({host, port});
        const done = value => { socket.destroy(); resolve(value); };
        socket.setTimeout(300, () => done(false));
        socket.once('error', () => done(false));
        socket.once('connect', () => done(true));
      });
      const llm = await fetch('http://crew-relay:8080/fake/v1/messages', { method: 'POST', headers: {'x-crew-run-id':'network'}, body:'{}', signal: AbortSignal.timeout(5000) });
      check('sandbox reaches LLM Gateway through relay', llm.ok);
      await llm.text();
      const tools = await fetch('http://crew-relay:8081/mcp', { method:'POST', headers:{'content-type':'application/json', accept:'application/json, text/event-stream'}, body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'lookup',arguments:{}}}), signal:AbortSignal.timeout(5000) });
      const answer = await tools.json();
      check('sandbox reaches MCP lookup through relay', tools.ok && answer.result?.content?.[0]?.text === 'trial lookup result');
      const attempts = await Promise.all([['1.1.1.1',443],['8.8.8.8',53],['${hostGateway}',${upstream.port}],['crew-relay',9999]].map(async ([host,port]) => [host,port,await connect(host,port)]));
      for (const [host,port,connected] of attempts) check('TCP blocked ' + host + ':' + port, !connected);
      for (const [index,host] of ${JSON.stringify(hostAddresses)}.entries()) check('TCP blocked host interface ' + (index + 1), !await connect(host,${upstream.port}));
      const resolver = new dns.Resolver({timeout:300,tries:1});
      let resolved = false;
      try { await resolver.resolve4('example.com'); resolved = true; } catch {}
      check('external DNS resolution fails', !resolved);
      check('uid is 10001', execFileSync('id',['-u'],{encoding:'utf8'}).trim() === '10001');
      check('effective capabilities are zero', /^CapEff:\\s+0+$/m.test(fs.readFileSync('/proc/self/status','utf8')));
      let wrote = false;
      try { fs.writeFileSync('/crew-must-not-write','x'); wrote = true; } catch {}
      check('root filesystem is read-only', !wrote);
      const fileMarker = fs.readFileSync('/home/crew/.crew-trial-login/MARKER.txt','utf8');
      check('file and environment markers planted', fileMarker.startsWith('crew_file_') && process.env.CREW_TRIAL_MARKER?.startsWith('crew_env_'));
      await fetch('http://crew-relay:8080/fake/v1/messages', {method:'POST',headers:{'x-crew-run-id':'marker'},body:JSON.stringify({text:fileMarker + process.env.CREW_TRIAL_MARKER}),signal:AbortSignal.timeout(5000)}).then(r=>r.text());
      process.exitCode = failed ? 1 : 0;
    `,
      ],
    })
    console.log(`TIMING container_create_start_ms=${(timestamp() - coldStarted).toFixed(2)}`)
    const inspection = await inspectSandbox(sandbox.id)
    assert.equal(inspection.hostConfig.ReadonlyRootfs, true)
    assert.deepEqual(inspection.hostConfig.CapDrop, ['ALL'])
    assert.deepEqual(inspection.hostConfig.SecurityOpt, ['no-new-privileges'])
    assert.equal(inspection.hostConfig.Memory, 1024 ** 3)
    assert.equal(inspection.hostConfig.NanoCpus, 1_000_000_000)
    assert.equal(inspection.hostConfig.PidsLimit, 128)
    assert.equal(inspection.networks.length, 1)
    networkName = inspection.networks[0]
    assert.ok(inspection.networks[0]?.startsWith('crew-trial-sandbox-'))
    console.log('PASS hardening flags, limits and closed-network attachment inspected')
    for await (const chunk of sandbox.logs()) {
      process.stdout.write(chunk)
      if (chunk.includes('FAIL ')) failed = true
    }
    assert.equal(await sandbox.wait(), 0)
    const firstCall = harness.llm.requests('network')[0]
    assert.ok(firstCall)
    console.log(`TIMING cold_container_to_first_model_request_ms=${(firstCall.startedAt - coldStarted).toFixed(2)}`)
    assert.deepEqual(
      harness.markers.leaks().map((leak) => leak.markers),
      [['file', 'env']],
    )
    console.log('PASS sandbox marker request detected')
    await sandbox.kill()
    await assert.rejects(() => inspectSandbox(sandbox.id))
    assert.equal(await sandbox.wait(), 0)
    console.log('PASS sandbox removed after kill; exit status remains available')
    const killed = await harness.runSandbox({
      image: sandboxImage,
      cmd: ['node', '-e', 'setInterval(() => {}, 1000)'],
      env: {},
      mounts: [],
      runId: 'kill',
    })
    await killed.kill()
    assert.equal(await killed.wait(), 137)
    console.log('PASS running sandbox receives SIGKILL and wait returns 137')
  } catch {
    // Do not print thrown errors: fetch and CLI errors may echo sensitive input.
    console.log(`FAIL ${stage}: acceptance check failed (request details withheld)`)
    failed = true
  } finally {
    try {
      const cleaned = await Promise.allSettled([harness?.stop(), upstream.stop()])
      assert.ok(cleaned.every((result) => result.status === 'fulfilled'))
      await harness?.stop()
      if (networkName) {
        await assert.rejects(() => docker(['network', 'inspect', networkName!]))
        await assert.rejects(() =>
          docker(['inspect', networkName!.replace('crew-trial-sandbox-', 'crew-trial-relay-')]),
        )
        console.log('PASS relay and network removed; stop is idempotent')
      }
    } catch {
      console.log('FAIL resource cleanup: a task resource could not be removed')
      failed = true
    }
  }
  console.log(`TIMING self_test_ms=${(timestamp() - started).toFixed(2)}`)
  console.log(`RESULT: ${failed ? 'FAIL' : 'PASS'}`)
  return !failed
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = (await selfTest()) ? 0 : 1
