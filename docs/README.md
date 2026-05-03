# Receipt Docs

This directory carries over the upstream Receipt runtime and Factory documentation from `/Users/kishore/receipt` so the monorepo keeps the original architectural and operator references alongside the integrated app code.

Use these entrypoints first:

- [`../architecture.md`](../architecture.md): upstream Receipt architecture overview
- [`receipt-runtime-readme.md`](./receipt-runtime-readme.md): original Receipt runtime README
- [`agent-framework.md`](./agent-framework.md): agent/runtime framework notes
- [`memory.md`](./memory.md): receipt-backed memory model
- [`factory-on-receipt.md`](./factory-on-receipt.md): how Factory sits on top of Receipt
- [`factory-agent-orchestration.md`](./factory-agent-orchestration.md): Factory execution and orchestration details
- [`factory-self-improvement.md`](./factory-self-improvement.md): audit and improvement model
- [`receipt-connect-command-proxy-mvp.md`](./receipt-connect-command-proxy-mvp.md): MVP plan for `receipt connect` local CLI command proxying
- [`api/README.md`](./api/README.md): CLI, HTTP, SDK, SSE, and stream API docs

These files are intentionally preserved as imported Receipt documentation. Some path examples still describe the original standalone Receipt repo layout rather than every integrated monorepo path in `ReceiptFactory`.
