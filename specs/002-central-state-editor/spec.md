# Feature Specification: Central State Editor and National Revision Approval Pilot

**Feature Branch**: `pilot/west-bengal-editor`; specifications are independent of branch naming.
**Created**: 2026-10-30
**Status**: Local editor, approval, build and access-management candidates implemented; security remediation and release acceptance in progress; pilot not deployed.
**Input**: Keep state repositories, centralize editing, prevent cross-state/national edits, allow only national editors to approve exact state revisions for national placement, and provide tested restoration paths.

Additive image clarification 2026-12-03: the owner requires R2-only image bytes. The build must refuse a generated state image in Git, fetch its published R2 object by a fixed state/hash key, verify bytes, and copy it into the Pages artifact. Draft images have no public URL. This extends the backend-owned editorial-media-v1 contract without changing national placement authority.

## User Scenarios & Testing

### User Story 1 — Edit only my state's content (Priority: P1)

A West Bengal editor uses the shared editor to create and update West Bengal articles, news, and events without receiving authority over Kerala or national content.

**Why this priority**: Centralization must preserve editorial isolation.
**Independent Test**: With West Bengal-only, Kerala-only, national-only, revoked, and owner identities, exercise visible controls and direct requests against every content target.

**Acceptance Scenarios**:

1. **Given** a West Bengal-only editor, **When** they publish West Bengal content, **Then** the state page updates while national placement is unchanged.
2. **Given** that editor, **When** they manipulate a target, path, state field, or request to change Kerala, national content, permissions, workflows, or editor settings, **Then** the operation is denied and no mutation occurs.
3. **Given** revoked access, **When** the next mutation is attempted, **Then** access is rechecked and denied, preserving unsaved work for recovery.
4. **Given** an existing item's newer revision, **When** a stale editor saves, **Then** no overwrite occurs and local values remain recoverable.

### User Story 2 — Approve an exact revision nationally (Priority: P1)

A nationally authorized editor previews a published state item and explicitly approves that version for national placement.

**Why this priority**: State publication must not imply national endorsement.
**Independent Test**: Approve revision A, publish state revision B, and confirm the national card, destination page, and assets still show A. Approve B separately and then withdraw approval.

**Acceptance Scenarios**:

1. **Given** an unapproved state item, **When** a state editor publishes it or sets an old national-display flag, **Then** it appears only in state contexts.
2. **Given** published revision A, **When** a national editor approves it, **Then** national surfaces and their destination render the reviewed A, with an audit record identifying reviewer and time.
3. **Given** approved A, **When** the state changes body, title, slug, date, images, or documents in B, **Then** national A remains unchanged and B is shown as awaiting further review.
4. **Given** approved A, **When** the state deletes/unpublishes its current item, **Then** national A remains available until a national editor withdraws it; the reviewer sees a source-status warning.
5. **Given** a withdrawal, **When** the next successful release completes, **Then** national listings and the national snapshot page stop exposing that item; the state's publication is unchanged.
6. **Given** a stale preview or competing approval, **When** approval is submitted, **Then** the exact reviewed revision is required and conflicting edits do not silently replace it.

### User Story 3 — Restore the pre-pilot service (Priority: P1)

An operator can disable the pilot and restore the previous editor/build while retaining all content written during the pilot.

**Why this priority**: A pilot must be reversible without data loss.
**Independent Test**: Rehearse a cutover and reversal outside production, checking publication availability, edit access, national decisions, and pilot-created content.

**Acceptance Scenarios**:

1. **Given** a failed candidate release, **When** validation fails, **Then** the last successful public deployment remains available.
2. **Given** pilot-created content and recorded baselines, **When** rollback is executed, **Then** the old editor works and that content remains in its state repository.
3. **Given** an operator chooses rollback, **When** the old application/build is restored, **Then** state users still cannot select national content. If the old pipeline cannot enforce this, the last approved public build remains frozen while the pipeline is repaired; revision-based approval can be reintroduced later.

### User Story 4 — Release one editor fix (Priority: P2)

An operator releases one shared editor fix without modifying or deploying state editor copies.

**Why this priority**: This is the maintenance benefit motivating centralization.
**Independent Test**: Release a visible editor correction for the pilot and verify the state's content repository and legacy editor assets need no changes.

**Acceptance Scenarios**:

1. **Given** the shared editor, **When** its runtime changes, **Then** all enabled pilot users receive the same version and Kerala's existing editor remains available.

### Edge Cases

- Identical slugs across states, renamed/deleted source files, rewritten history, missing approved revisions, mutable external images, unsafe HTML, and draft/future source revisions.
- Missing or malformed approval records, manipulated repository/state identifiers, disabled chapters, revoked roles, expired sessions, concurrent saves/approvals, and failed release notifications.
- Source revision or asset unavailable: reject the candidate approval/release; never substitute latest content. Already published pages remain available.
- Withdrawal takes effect only after a successful release; report pending/failed release accurately.

## Requirements

### Notification receiver clarification — 2026-11-30

Permanent production infrastructure and automated tests are retained; local keys/fake providers/disposable D1 remain test-only. Implement T031 locally under the user's explicit instruction without changing reviewer approvals or authorizing live activation. Backend owns notification-v1; state clients stay disabled until live acceptance/credential migration.

- **FR-016**: POST /v1/notifications/state-content MUST accept only a bounded closed versioned sourceCommit body and a verified GitHub Actions RS256 identity for audience bss-state-content-publish. Verify issuer/signature/time plus immutable repository/owner IDs, exact repository/workflow/main-ref/push event and matching commit. Reject browser Origin headers; this machine route is explicitly separate from the mandatory-Origin editorial user API. No test key/provider URL or authorization bypass in runtime configuration.
- **FR-017**: Notification authority MUST come from a closed operator allowlist including fixed main target identity and enabled source identities. Main cannot be a source. Dispatch only fixed state-content-updated to the independently verified main repository; caller cannot choose repository/action/payload. Keep a main-repository-only credential exclusively server-side. Notifications confer no editing, approval or grant authority.
- **FR-018**: Atomically reserve a receipt per immutable repository/run/attempt before dispatch, with shared D1 rate/capacity bounds. Concurrent duplicates and refreshed tokens for the same run/attempt MUST cause at most one external dispatch attempt. Lost/failed dispatch or receipt finalization remains unconfirmed; no automatic retry/new operation. A new workflow attempt is an explicit new operation. Retain minimal receipts24h, no JWTs/credentials/human profiles.
- **FR-019**: Notifications default off with independent pause, bounded input/JWKS/provider calls/deadline and fail closed. Local tests MUST use actual signed tokens/test public keys, fake fixed-host provider responses and real disposable SQLite/local D1; cover identity tampering, replay/races, rate/DB/upstream failures and disabled operation. No live credentials/provider writes in tests.
- **FR-020**: Reuse pilot Worker/D1 with additive migration004. Reconcile strict bootstrap schema/empty-state verification with all four migrations; receipt rows cannot be silently ignored during first-owner checks. No new database/paid service. Record dependency cost, bounded storage, request assumptions and rollback: pause receiver, preserve grants/content/history and resolve pending receipts; never restore legacy main-write credentials.

### Security remediation clarification — 2026-11-30

T029/C1: legacy state repositories are untrusted inputs too. Retain existing state URLs and ordinary Markdown, but reject raw `<` HTML/autolink syntax and Hugo `{{` directives before import (including drafts and fenced snippets); editors can escape literal less-than characters or use Markdown links. Do not silently strip or execute unsupported content. Disable unsafe Goldmark rendering globally as defense in depth; main-owned template shortcodes remain supported. Narrow the public script CDN policy to the exact pinned Fuse search asset rather than an entire host. No new dependency or service. Failed validation retains the previous public deployment.

T030/C2: all editorial session/state/national endpoints and authorizers require a nonempty exact configured Origin, including preflights. Missing, literal-null, alternate and malformed origins fail403 before provider/data/body work. OPTIONS is permitted only for a valid configured origin and never requires a bearer. Actual operations still require bearer identity, active grants and repository permissions. CLI/operator bootstrap stays outside this browser API; no implicit nonbrowser exception. The backend-owned contract is authoritative and is clarified before the implementation.

### Functional Requirements

- **FR-001**: Keep independent state content stores and pilot West Bengal first; use Kerala as a cross-state denial/control case without moving its editor.
- **FR-002**: Reuse existing sign-in and grants; check both active state/action authorization and repository write permission before every mutation. Deny unknown targets and overbroad paths.
- **FR-003**: Allow state editors to change their own articles, news, and events only; prohibit edits to national approvals, other states, layouts, settings, workflows, and grants.
- **FR-004**: Offer national selection only to explicitly authorized national editors. State-controlled display flags MUST NOT authorize national placement. Owner access is explicit, not inferred from a state grant.
- **FR-005**: Approval MUST bind a stable state/item identity, an exact reviewed content version, reviewer identity, time, and allowed national placement. Source changes never automatically advance approval.
- **FR-006**: National cards, search results, feeds, taxonomies, destination pages, and associated media MUST use the approved version. State pages may use the latest published state version. Ordinary links MUST NOT send national readers to an unapproved latest version.
- **FR-007**: Material supporting media MUST be immutable or captured with the approved content; changing an image or PDF at the source MUST NOT change the approved presentation silently.
- **FR-008**: Validate source state, path, published status, revision existence, and media availability before approval. Block draft/future content approval and reject invalid snapshots without exposing private material.
- **FR-009**: Support review of newer state revisions, approval replacement, and national withdrawal with optimistic concurrency and auditable history. Retain state content on national withdrawal.
- **FR-010**: Generate enabled state targets and build inputs from one reviewed registry; reject unknown sources and content collisions rather than silently omitting or overwriting content.
- **FR-011**: Preserve current public routes wherever possible; distinguish national approved snapshots from current state pages and avoid duplicate canonical URLs.
- **FR-012**: Preserve the previous editor/deployment and record restorable baselines before cutover. Rehearse reversal without deleting pilot-created content. Rollback must not restore state-controlled national selection; retain the last approved public build while repairing any pipeline that cannot enforce this. Cross-state repository permissions must remain unchanged.

  Recovery clarification (T032): a public build retained only as an expiring Actions artifact is not a durable rollback baseline. A main-site operator must explicitly promote a validated build into a repository release with enforced immutability, source run/artifact IDs, source commit, pinned input lock, file inventory and bundle digest. Restore must select the exact release and digest, verify every public byte and require the retained national approval manifest hash to equal the current main-owned manifest. A stale build after withdrawal must fail closed. The ordinary deploy workflow must be frozen and drained before a restored artifact can reach GitHub Pages. Synthetic acceptance artifacts are never promoted as production baselines.
  The input lock also binds the reviewed chapter registry bytes; a changed chapter enablement or source mapping invalidates an older recovery artifact even when the approvals manifest is unchanged.
- **FR-013**: Use established typography/components and accessible controls; clearly distinguish state publication, national approval, and pending public release. Preserve local work on conflicts or failures.
- **FR-014**: Keep public approved content readable during editor/service outages; failed validation must not replace the last successful release.
- **FR-015**: Reuse current hosting/storage where practical; document measured build/request/storage costs, bounded limits, an operating owner, and a 30-day review before rollout beyond the pilot.

### Key Entities

- **Chapter**: stable state identity, content source, enabled/pilot status, public/editor routes.
- **Editorial grant**: identity, permitted state targets, allowed actions, active/revoked status.
- **State item**: stable identity, collection, current version and publication state.
- **National approval**: state/item identity, exact approved version, placements, reviewer, timestamp, approval/withdrawal history.
- **Approved snapshot**: reviewed content and immutable supporting assets, provenance and national destination.
- **Pilot baseline**: source versions, deployment versions, configuration references, recovery evidence; no credentials.

## Success Criteria

### Measurable Outcomes

- **SC-001**: All cross-state, national-write, revoked-user, and path-manipulation denial cases pass with zero unauthorized mutations.
- **SC-002**: In all A-to-B revision tests, national content and assets remain A until B is explicitly approved.
- **SC-003**: Every national state item has a traceable reviewer and exact reviewed revision; no legacy flag alone qualifies an item.
- **SC-004**: One shared editor release updates the pilot without a state editor deployment.
- **SC-005**: A rehearsed rollback restores editing within 30 minutes excluding provider outage, retains all pilot content, preserves cross-state repository restrictions, and never restores state-selected national placement; freeze the last approved public build if necessary.
- **SC-006**: Keyboard and 320/768/1280-width checks pass for edit/review/approve/withdraw flows; users can distinguish publication and approval states.
- **SC-007**: Missing-source/revision/media tests leave the last successful public release available; duplicate-content tests never overwrite another state's item.

## Assumptions

Pilot publication clarification, 8 December 2026: the owner's request to publish the saved content refers to the West Bengal test article `pilot-access-test-20261201`, whose current Git record is `draft: false`. Publishing this state article means rebuilding the isolated West Bengal sandbox Pages preview from a fresh, exact-pinned state source revision and verifying the served state URL. It does not approve national placement, deploy the real main site, or claim that a portal save alone is live. If the source revision changes during preparation, rebuild from the new exact revision before release.

Deployment clarification30 November2026: the next deliverable is an exact-target, disabled deployment/recovery plan under existing FR-012/FR-014 and T020/T024. Plan preparation is not authorization to apply migrations, bootstrap an owner or enable routes. The isolated pilot database is not a production backup. First deployment has no prior pilot Worker version to roll back to; recovery must pause the new service while preserving its data. See deployment-recovery-plan.md.

- West Bengal is the initial pilot; expansion to Kerala follows acceptance, not automatic activation.
- State editors may retain existing direct access to their own repository; national approvals are stored outside state control.
- Existing state-owned national selections are not automatically approved. A national editor must review initial selections before national cutover.
- Latest state deletion does not silently revoke an approved national snapshot. National withdrawal is the explicit removal control.
- No repository deletion, history rewriting, new paid service, domain migration, or blanket permission expansion is part of this pilot.
- Pilot slug is `west-bengal`; proposed repository is `breakthrough-india/cms-west-bengal`. No separate public-site deployment initially: develop on pilot branches, validate local builds, and use a controlled release on the existing public site. Karnataka and Kerala keep existing editors. A separately configured pilot Worker can isolate the new backend code while reusing approved shared infrastructure.
- This specification authorizes preparation and implementation work. Live cutover follows verification of restore evidence and identity-specific acceptance checks; no successful deployment is claimed by writing these documents.
