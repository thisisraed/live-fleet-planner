# Community flight requests · deployment notes

The public page is hosted on GitHub Pages. The API runs as a Vercel Node Function. Proposal and vote data are stored only in the private GitHub repository `thisisraed/live-fleet-planner-data`, in `community-requests/requests.json`.

## Vercel environment variable

The Vercel project `raed-community-api` needs a valid production environment variable named `GITHUB_TOKEN`.

Create a GitHub fine-grained personal access token with:
- Repository access: **Only select repositories** → `live-fleet-planner-data`
- Repository permissions: **Contents: Read and write**
- No other permissions are required by the public API.

In Vercel → Project `raed-community-api` → Settings → Environment Variables, edit the existing `GITHUB_TOKEN` entry, replace its value, select Production, and redeploy. Keep the token encrypted. Do not put it in the public repository, browser code, or a chat message.

## Planner moderation

The Routes inbox uses the GitHub token already saved locally in Live Fleet Planner. That token must belong to `thisisraed` and have Contents read/write access to `live-fleet-planner-data`. It is sent only to the API for owner verification and moderation; it is not written to the public request data.

## Behaviour and limits

- Visitors do not need a GitHub account.
- Visitors can submit multiple suggestions; there is no daily submission cap. A technical request-rate limit helps discourage automated bursts. Each browser can like each request once.
- An optional nickname (up to 30 characters) is stored with each suggestion and displayed publicly. Older submissions without a nickname appear as ANONYMOUS.
- Removing a suggestion is a soft archive: it disappears from the public board but remains in the private JSON history.
- The API accepts ICAO/IATA-like airport identifiers of 3–4 alphanumeric characters; the form labels them as ICAO.

The API endpoint is `https://raed-community-api.vercel.app/api/community-requests`. CORS is restricted to `https://thisisraed.github.io`.
