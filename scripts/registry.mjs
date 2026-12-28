import assert from 'node:assert/strict';
import deployment from '../deployment.json' with { type: 'json' };

const registry = 'https://stellar-registry-testnet.fly.dev/v1';
async function read(path) {
  const response = await fetch(`${registry}/${path}`, { signal: AbortSignal.timeout(60000) });
  assert.ok(response.ok, `${path}: HTTP ${response.status}`);
  return response.json();
}

await Promise.all(['factory', 'policy', 'oracle_guard'].map(async name => {
  const { wasmHash } = deployment.uploads[name];
  const deploymentKey = name === 'oracle_guard' ? 'guard' : name;
  const wasmKey = name === 'oracle_guard' ? 'guard' : name;
  const contractKey = name === 'oracle_guard' ? 'guard' : name === 'factory' ? 'factory-v2' : name;
  const wasmPath = `unverified/stabilian-${wasmKey}`;
  const contractPath = `unverified/stabilian-${contractKey}`;
  const wasm = await read(`wasms/${wasmPath}`);
  assert.equal(wasm.wasm_hash, wasmHash);
  assert.equal(wasm.meta.source_repo, 'github:Shijas786/stabilian');
  if (wasmKey !== 'policy') {
    const contract = await read(`contracts/${contractPath}`);
    assert.equal(contract.contract_id, deployment.deployments[deploymentKey].address);
    assert.ok(contract.versions.some(version => version.wasm_hash === wasmHash));
  }
  console.log(wasmPath, wasmHash, 'Registry verification:', wasm.verified);
  if (process.argv.includes('--require-verified')) assert.ok(wasm.verified, `${wasmKey}: not verified`);
}));
