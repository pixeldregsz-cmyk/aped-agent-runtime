#!/usr/bin/env bash
# Step-1 independent verification: raw curl JSON-RPC eth_call reads of
# ownerOf / agentIdOf / tokenAccount for the proving tokens, compared
# field-by-field against the identity loader's JSON output. This script
# shares NO code with the loader (curl transport, shell decoding).
set -u
RPC="${BASE_RPC_URL:-https://mainnet.base.org}"
CONTRACT="0x8baf3fe97cbffa5c4055b77a71de4194c55a8121"
cd "$(dirname "$0")/.."

# Selectors computed with the runtime's keccak (selector math only —
# the reads themselves go through curl).
read SEL_OWNER SEL_AGENT SEL_ACCT <<<"$(node -e "
import('./lib/keccak.js').then(({functionSelector}) => {
  console.log(
    functionSelector('ownerOf(uint256)').slice(2),
    functionSelector('agentIdOf(uint256)').slice(2),
    functionSelector('tokenAccount(uint256)').slice(2));
});")"

eth_call() { # $1=selector $2=tokenId
  local arg
  arg=$(printf '%064x' "$2")
  curl -s -X POST "$RPC" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"eth_call\",\"params\":[{\"to\":\"$CONTRACT\",\"data\":\"0x$1$arg\"},\"latest\"]}" \
    | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);if(j.error){console.error('RPC error',j.error);process.exit(1)}console.log(j.result)})"
}

fail=0
for id in 367 6; do
  owner_raw=$(eth_call "$SEL_OWNER" "$id")
  agent_raw=$(eth_call "$SEL_AGENT" "$id")
  acct_raw=$(eth_call "$SEL_ACCT" "$id")
  curl_owner="0x${owner_raw: -40}"
  curl_agent=$(node -e "console.log(Number(BigInt('$agent_raw')))")
  curl_acct="0x${acct_raw: -40}"
  read l_owner l_agent l_wallet <<<"$(node -e "
const j = require('./test-output/step1-token${id}.json');
console.log(j.owner, j.agentId, j.wallet);")"
  echo "token $id (curl): owner=$curl_owner agentId=$curl_agent wallet=$curl_acct"
  echo "token $id (loader): owner=$l_owner agentId=$l_agent wallet=$l_wallet"
  if [ "$curl_owner" = "$l_owner" ] && [ "$curl_agent" = "$l_agent" ] && [ "$curl_acct" = "$l_wallet" ]; then
    echo "token $id: MATCH"
  else
    echo "token $id: MISMATCH"; fail=1
  fi
done
exit $fail
