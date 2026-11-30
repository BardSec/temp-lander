// Cloudflare Worker that starts the GitHub Actions deploy workflow of every
// EdTech IRL news site on a cron (K12 Cyber Watch, HiEd Security News,
// Research Security News).
//
// Why: GitHub's own `schedule:` trigger is best-effort and was running every
// 6-9 hours instead of every 30 minutes. Cloudflare cron triggers fire on time,
// so this Worker calls each workflow's workflow_dispatch endpoint instead.
// The GitHub schedules are left in place as a fallback.
//
// Config (set by worker/deploy.sh):
//   TARGETS       plain var, JSON list of {repo, workflow, ref}
//   GITHUB_TOKEN  secret: fine-grained PAT limited to those repos, Actions: read & write

async function dispatch(token, { repo, workflow, ref }) {
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'edtechirl-news-rebuild-cron',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ ref }),
  });
  // GitHub answers 204 No Content on success
  if (res.status !== 204) {
    const body = await res.text();
    throw new Error(`${repo}: ${res.status} ${body.slice(0, 200)}`);
  }
  return repo;
}

export default {
  async scheduled(event, env, ctx) {
    const targets = JSON.parse(env.TARGETS);
    const results = await Promise.allSettled(targets.map(t => dispatch(env.GITHUB_TOKEN, t)));

    const failed = results.filter(r => r.status === 'rejected').map(r => r.reason.message);
    const ok = results.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (ok.length) console.log(`Dispatched: ${ok.join(', ')}`);

    // One site failing doesn't stop the others, but the run is still marked
    // failed in the Cloudflare dashboard so a bad/expired token is visible.
    if (failed.length) throw new Error(`workflow_dispatch failed — ${failed.join(' | ')}`);
  },
};
