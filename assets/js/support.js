const USDT = { tron: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t", bsc: "0x55d398326f99059fF775485246999027B3197955" };
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const BSC_NODES = ["https://bsc-rpc.publicnode.com/", "https://1rpc.io/bnb"];
const POLL_MS = 10000;
const WATCH_MS = 30 * 60 * 1000;

async function getJson(url, body) {
  const response = await fetch(url, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

async function bscCall(method, params) {
  let failure;
  for (const node of BSC_NODES) {
    try {
      const reply = await getJson(node, { jsonrpc: "2.0", id: 1, method, params });
      if (!reply.error) return reply.result;
      failure = new Error(reply.error.message);
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}

function onlyNew(idOf) {
  let seen;
  return (items) => {
    const fresh = seen ? items.filter((item) => !seen.has(idOf(item))) : [];
    seen = new Set([...(seen || []), ...items.map(idOf)]);
    return fresh;
  };
}

const watchers = {
  bitcoin(address) {
    const fresh = onlyNew((tx) => tx.txid);
    return async () => fresh(await getJson(`https://mempool.space/api/address/${address}/txs`))
      .filter((tx) => !tx.vin.some((input) => input.prevout?.scriptpubkey_address === address))
      .map((tx) => [tx.vout.filter((out) => out.scriptpubkey_address === address).reduce((sum, out) => sum + out.value, 0) / 1e8, "BTC"]);
  },
  tron(address) {
    const fresh = onlyNew((transfer) => transfer.transaction_id);
    return async () => fresh((await getJson(`https://api.trongrid.io/v1/accounts/${address}/transactions/trc20?only_to=true&limit=20&contract_address=${USDT.tron}`)).data)
      .map((transfer) => [transfer.value / 10 ** transfer.token_info.decimals, "USDT"]);
  },
  bsc(address) {
    const topic = `0x${address.slice(2).toLowerCase().padStart(64, "0")}`;
    let next;
    return async () => {
      // A few blocks of slack, because public nodes behind a load balancer can lag the newest block.
      const head = parseInt(await bscCall("eth_blockNumber", []), 16) - 3;
      next ??= head + 1;
      const found = [];
      // 1rpc.io allows at most 50 blocks per log query.
      for (let calls = 0; next <= head && calls < 20; calls++) {
        const to = Math.min(head, next + 49);
        let logs;
        try {
          logs = await bscCall("eth_getLogs", [{ fromBlock: `0x${next.toString(16)}`, toBlock: `0x${to.toString(16)}`, address: USDT.bsc, topics: [TRANSFER, null, topic] }]);
        } catch {
          break;
        }
        found.push(...logs.map((log) => [Number(BigInt(log.data)) / 1e18, "USDT"]));
        next = to + 1;
      }
      return found;
    };
  },
};

const amountText = (amount) => amount.toLocaleString("en-US", { maximumFractionDigits: amount < 1 ? 8 : 2 });

document.querySelectorAll("details.coin").forEach((box) => {
  const status = box.querySelector(".status");
  let check, until, timer, busy = false;
  const show = (text, state) => {
    status.textContent = text;
    status.className = `status ${state}`;
  };

  async function tick() {
    if (busy || document.hidden) return;
    clearTimeout(timer);
    if (Date.now() > until) {
      if (!status.classList.contains("thanks")) show("Stopped checking after 30 minutes. Reload the page to check again.", "stopped");
      return;
    }
    busy = true;
    try {
      for (const [amount, symbol] of await check()) {
        if (amount > 0) {
          show(`Thank you! Your tip of ${amountText(amount)} ${symbol} just arrived.`, "thanks");
          box.open = true;
          box.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      }
    } catch {
      // Rate limits and network hiccups: the next tick tries again.
    } finally {
      busy = false;
    }
    timer = setTimeout(tick, POLL_MS);
  }

  box.addEventListener("toggle", () => {
    if (!box.open || check) return;
    check = watchers[box.dataset.chain](box.dataset.address);
    until = Date.now() + WATCH_MS;
    show("Checking for your tip. Keep this page open: this box will say thank you as soon as it arrives.", "watching");
    document.addEventListener("visibilitychange", tick);
    tick();
  });

  box.querySelector(".copy").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    try {
      await navigator.clipboard.writeText(box.dataset.address);
      button.textContent = "Copied";
    } catch {
      button.textContent = "Press Ctrl+C";
      getSelection().selectAllChildren(box.querySelector("code"));
    }
    setTimeout(() => { button.textContent = "Copy"; }, 1800);
  });
});
