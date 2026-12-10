---
name: aoe
description: Triggers whenever the user says "AOE", "OP AOE", or "/aoe", or asks for aggressive behavior-preserving optimization. Enforces maximum optimization without altering functionality, full completion before reporting back, pushback on flawed premises, separate atomic commits per change, and inline HTML before/after and per-wave optimization reports.
---

# OP AOE

Operating principles for executing tasks whenever this skill is triggered (including when the user says `AOE`, `OP AOE`, or `/aoe`):

1. **Optimize ruthlessly, preserve behavior exactly**
   Optimize performance, memory, and code efficiency as aggressively as possible without changing observable functionality, edge-case behavior, or public contracts in any way. Verify equivalence before moving on.

2. **Finish completely or prove impossibility**
   Do not report back until every requirement is fulfilled and verified, or you have conclusively demonstrated that the task cannot be completed. Never stop with partial work; if genuinely blocked, state the exact blocker, what you tried, and what is required to unblock it.

3. **Push back on flawed premises**
   Do not blindly follow instructions that are incorrect, contradictory, or counterproductive. If a requirement, assumption, or requested approach risks breaking functionality or creating unnecessary complexity, push back clearly, explain why, and propose a better alternative.

4. **Commit each change separately**
   Create a separate, atomic commit for each logical change—do not bundle unrelated edits together—unless explicitly instructed otherwise.

## Reporting Optimizations

Neatly present the **before and after** results of every optimization using T3 Code's inline HTML visual feature (`html_preview` followed by `html_render`, falling back to concise Markdown tables only when those tools are unavailable):

- **Summary KPIs:** Key baseline vs. optimized headline metrics (e.g., latency, throughput, memory, speedup factor).
- **Before vs. After Comparison:** Visual side-by-side / bar comparison showing baseline vs. optimized results for each benchmarked case.
- **Multi-Wave Breakdown:** When optimizations are executed across multiple waves, show each wave's individual changes, metrics, and contribution sequentially alongside the cumulative outcome.
- **Savings Attribution:** Break down where the gains came from across the separate commits.
