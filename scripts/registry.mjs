import assert from 'node:assert/strict';
import deployment from '../deployment.json' with { type: 'json' };

const registry = 'https://stellar-registry-testnet.fly.dev/v1';
async function read(path) {
  const response = await fetch(`${registry}/${path}`, { signal: AbortSignal.timeout(60000) });
  assert.ok(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}

await Promise.all(Object.entries(deployment.uploads).map(async ([name, { wasmHash }]) => {
  const key = name === 'oracle_guard' ? 'guard' : name;
  const path = `unverified/stabilian-${key}`;
  const wasm = await read(`wasms/${path}`);
  assert.equal(wasm.wasm_hash, wasmHash);
  assert.equal(wasm.meta.source_repo, 'github:Shijas786/stabilian');
  if (key !== 'policy') {
    const contract = await read(`contracts/${path}`);
    assert.equal(contract.contract_id, deployment.deployments[key].address);
    assert.ok(contract.versions.some(version => version.wasm_hash === wasmHash));
  }
  console.log(path, wasmHash, 'Registry verification:', wasm.verified);
  if (process.argv.includes('--require-verified')) assert.ok(wasm.verified, `${key}: not verified`);
}));
