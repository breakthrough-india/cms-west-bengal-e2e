# West Bengal sandbox Pages action

This repository is an isolated public copy. The only active workflow is a manual dispatch from `main` to Cloudflare Pages project `cms-west-bengal-e2e`. It has no GitHub Pages or automatic push/dispatch publication path. The archived upstream workflows are kept outside `.github/workflows/` for comparison.

Saving a published item in the pilot portal commits it to the West Bengal source repository. It reaches the sandbox public site only after a validated Pages build and deployment. Until the dedicated GitHub Actions Pages token is installed, Actions remains disabled; the 3 December 2026 `test-news-1` acceptance build was uploaded directly with an authenticated local Wrangler session and recorded in the parent Spec Kit quickstart. Do not treat the portal's save result as deployment confirmation.

## Owner setup before enabling Actions

1. Record the current successful Pages deployment URL and source commit for rollback.
2. GitHub environment `wb-e2e-pages` is already configured with only `main` as deployment branch, required reviewer `breakthrough-india`, and environment variable `CLOUDFLARE_ACCOUNT_ID` set to the pilot account ID. Verify these controls before first dispatch. Set `CMS_SNAPSHOT_ASSET_BASE_URL` as a repository variable only when approved national snapshots include R2 assets; it must point to the verified pilot asset reader, not a production write endpoint.
3. Create a dedicated Cloudflare API token scoped to this account with **Cloudflare Pages: Edit**. Store it only as environment secret `CLOUDFLARE_WB_E2E_PAGES_TOKEN`. Do not reuse a D1, R2, production, or local Wrangler login token. Note that Cloudflare Pages API token scope is account-wide, so the workflow's fixed project name and owner-controlled GitHub environment are also required.
4. Confirm `.github/workflows/` contains only `publish-sandbox-pages.yml`, then enable Actions for this repository. Do not give West Bengal state editors write access to this sandbox repository or its environment.
5. As the owner, dispatch **Publish West Bengal sandbox to Cloudflare Pages** on `main`. Review the build artifact and environment approval before deploy. Confirm the deployed Pages URL, root CSS/JS, `/states/west-bengal/`, the current test article, `X-Robots-Tag: noindex`, and absence of national placement unless an exact revision was approved. Record the run ID, commit, source lock, artifact inventory and Cloudflare deployment ID.

## Recovery

Cloudflare Pages retains previous deployments. If the new deployment is wrong, use the recorded prior deployment in Cloudflare Pages to roll back the sandbox project, disable this GitHub workflow or the Pages environment token, and retain the build artifact and editorial lock for investigation. Do not roll back the real main site or activate the inherited GitHub Pages workflows. Portal content and approved revisions remain in their repositories/D1; reverting a public build does not delete them.
