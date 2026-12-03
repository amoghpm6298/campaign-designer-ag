# Campaign Designer — the agent

One agent, one prompt, every tool. It takes a campaign manager from a business
goal to one built campaign with a journey per behavioural bucket, in one
conversation. Design doc: `docs/v3-design.md`.

## Shape

| File | What it holds |
|---|---|
| `agent/prompt.ts` | The single fixed system prompt (core + warehouse ON/OFF module) and the per-turn APP STATUS block |
| `agent/tools.ts` | The toolkit. Every tool is offered every round; none is refused because of where the conversation is. Campaign tools: `get_campaign`, `edit_campaign`, `edit_bucket`, `edit_journey`, `build_campaign`. Context tools: `get_context`, `add_context` |
| `campaignFiles.ts` | The two stores on disk, per chat: `data/campaigns/<sessionId>/campaign.json` (what executes) and `context.json` (what supports it). Atomic writes; migrates the old single file |
| `src/designer/v2/contextView.ts` | Reading the context (latest entry per kind + bucket + topic, history, per-bucket view). Shared by server and browser |
| `agent/state.ts` | Pure state transitions: plan file (brief, campaign shell, buckets), flags, timeline, questions, skips, journey edits |
| `agent/compile.ts` | Plan file → blueprint: the bucket chain (first match wins), holdouts, everyone-else tail, open membership |
| `agent/loop.ts` | The streaming agent loop behind `POST /api/agent/stream`. Loads both stores at the start of a turn, files the manager's answers in the context, and writes whichever store changed through after every tool call; emits `state.updated` so the canvas fills in live |
| `agent/journeySchema.ts` | The journey recipe schema the agent writes |
| `blueprint.ts` | `buildFromBlueprint`: compiles the recipe through the builder's own reducer (`dcConfirmAddNode`) |
| `warehouse.ts` | Read-only SQLite warehouse per tenant (`WAREHOUSE_DIR`), SELECT/WITH only, 200-row cap |
| `anthropic.ts` | The only place the API key is read; streaming client |
| `apiPlugin.ts` | The API, as a Vite dev-server plugin; `passwordGate.ts` gates the hosted copy |

Client: `src/designer/v2/` — canvas first. `CampaignCanvas` + `canvasModel`
(plan file → bucket columns, React Flow, minimap), `canvasNodes` (the builder's
card style), `QuestionOverlay` (Skip / Send answers), `ChatPanel` (tool chips,
cue card), `NodeDrawer` (message preview), `DesignerV2` (layout, Activity drawer).

## How a conversation works

- No approvals. Questions (as a canvas overlay) → buckets, journeys and the
  built campaign in one go → changes through chat.
- **One chat is one campaign, in two stores**, keyed by the chat's session id
  (nobody handles a campaign id):
  - the **campaign object** is what the core engine executes and nothing else:
    name, goal, entry, membership, buckets (id, name, priority, rule, holdout,
    journey) and everyone else. `get_campaign`, `edit_campaign`, `edit_bucket`,
    `edit_journey`, `build_campaign`. Only these mark a build stale.
  - the **campaign context** is everything that supports it: answers (filed by
    the app), brief, each bucket's behaviour / rationale (the AI rationale) / evidence / metric,
    sizing, research, notes, later metrics. Append-only: the latest entry per
    kind + bucket + topic is current, and history is kept, so it can keep being
    enriched. `get_context`, `add_context`.
  Every change is saved the moment it is made. The browser keeps only the
  conversation and loads both from `GET /api/campaign?sessionId=`. On the server
  `data/` is protected from the deploy's rsync. Deliberately not in the
  campaign object yet: the window and message cap (context text for now); each
  message's "why" note stays on the step.
- **The canvas draws what the builder builds**: a step after a fork with
  several open paths is drawn once per path, as the builder places it.
- The backend keeps **flags** that all start false
  (goalClear, successClear, membershipClear, questionsAnswered, readyToDesign,
  campaignBuilt) and an append-only **timeline**, carried with the chat. The app
  writes them, plus a short summary of what is on file, into an APP STATUS block
  on the latest user message, so the system prompt never changes between rounds.
  Flags are guidance, not gates.
- **Skip**: skipped (or blank) questions are marked `skipped`; the agent makes
  its best assumption, files it as an assumption and states it in one line.
- **Changes**: a bucket definition change goes through `edit_bucket` (and its
  reasoning through `add_context`) and only
  that bucket's journey is re-thought; a flow change uses `edit_journey` at an
  outline address. The client diffs the plan file before/after the turn and
  highlights exactly the changed steps.
- **Warehouse** is per tenant (`server/tenants.ts`). ON: buckets are explored and
  sized from data. OFF: hypotheses from the answers and the agent's knowledge.
- **Data access for the main agent** (2026-11-20): its own `get_table_schema` +
  `run_sql_query` for exploring (5-10 queries, plus 2-3 "why are they stuck"
  queries per bucket), and `ask_data` for bigger questions: a data analyst
  (`agent/askData.ts`) that returns its ANSWER plus its WORKBOOK (each query's
  purpose, SQL and rows, capped at 20 rows per query / 16k characters), filed as
  research. Tried and reverted the same day: analyst-only access (no SQL for the
  main agent). The agent then asked only ~2 broad questions and stopped testing
  why each bucket is stuck; it explores far more when it can query itself.
  Buckets with SIGNAL rules are sized by code at every build
  (`agent/autoSize.ts`: each signal's SQL, first match wins, do-not-contact and
  NPA left out); other rules are sized by the agent's own sizing SQL or by the
  analyst (`ask_data` with `sizeBucket`).
- **Long turns: compaction, not a low round cap** (2026-11-20, `agent/compaction.ts`,
  modelled on the propensity agent's `services/context_compaction.py`). The context
  only grows WITHIN a turn (between turns the agent restarts from chat text, the
  two stores and the status block), so compaction works mid-turn. Trigger: 75% of
  the model's window (Sonnet 5: 1M, so 750k), or `COMPACT_CUTOFF_TOKENS`. The
  estimate is calibrated every round against the API's real input token count,
  including the fixed system prompt + tools (~35-40k). Tier 1 (code, no AI):
  results older than the last 5 rounds keep 1 row, oldest first, until under the
  cutoff; the turn's opening messages are never touched and a tool call is never
  split from its result. Tier 2: if still over, Sonnet writes one recap of the
  older steps (numbers copied exactly, with their source). Emergency: the API
  refusing the prompt as too long forces both tiers (last 2 rounds kept) and
  retries once. Every `run_sql_query` is filed in the notebook (research, topic
  "query: <purpose>") so shortened rows stay retrievable. Each round's real input
  tokens are kept with the turn's events (`model.completed`); a compaction shows
  in Activity. MAX_ROUNDS is 60, a runaway net only, plus a loop check: the same
  call with the same input a 3rd time (reads exempt), or a rebuild with nothing
  changed, is refused; 3 refusals end the turn. Verified with forced 40k/90k
  cutoffs: turns ran to 44 rounds and finished, with full depth.
- **Insight per bucket, checked twice** (2026-11-20, `agent/insightChecks.ts`).
  The prompt optimises for the campaign's outcome for a sharp, hard-to-move
  Indian audience, and demands honesty (a pattern shared by every group explains
  none of them). Each bucket carries "why stuck" (cites query records WITH ROWS,
  not written notes; without data, basis manager/hypothesis) and "so we" (what
  it changed, naming real steps), shown first on the bucket card. At turn end:
  (1) code checks the notes exist and connect (with a "did you mean" for a
  paraphrased citation); (2) Claude Haiku 5.5 (the one non-Sonnet call, low
  effort, structured output, one retry) grades each bucket against the cited
  rows: backed / non-obvious / follows through; pass is recomputed from those.
  Only buckets whose notes changed are re-graded (re-grading identical text once
  flipped a pass to a fail). Up to 2 send-backs each; after that the failed
  reason shows on the card ("Needs a closer look"). Every check and grade is
  logged to `data/logs/insight-checks.jsonl` (time, tokens, grades) and kept in
  the notebook (topic "insight check"). Measured: a review takes 4-12 s and about
  ₹0.1.
- **Warehouse queries never freeze the server** (2026-11-20). node:sqlite is
  synchronous and can't interrupt a query; one runaway query froze the whole
  server (and ignored a normal stop). SQL the agent or analyst wrote (and bucket
  sizing) runs in its own process (`server/warehouseQuery.mjs`, ~36 ms start-up),
  killed outright at the limit (`WAREHOUSE_QUERY_TIMEOUT_MS`, default 30 s). An
  abandoned worker thread was tried first and kept burning CPU (99% for over an
  hour). Code-built queries (signals, for the cost model) stay in a worker
  thread (`server/warehouseWorker.mjs`): bounded and cached.
- **Two blocks per bucket** (2026-11-23): "rationale" = why this bucket (cited)
  and the bet (worded as a hypothesis); "metric" = what we'll track, by when,
  and what we'd do next. They replace "why stuck / so we" (now gone) and the
  bucket-level "AI rationale" toggle. The card reads top-down: name, size
  (headline, with SQL and Test buttons), one-line who, spend, the two blocks.
  The code check (`insightProblems`) requires both: the rationale cites a real
  query with rows (inline [Q7] or data.queries); the tracking names a next step.
- **A model call that fails on the network, a timeout or an overloaded API is
  retried** (the round, twice, with a pause) instead of ending the turn.
- **Inline sources, checked by code** (2026-11-20, `agent/citations.ts`,
  `src/designer/v2/Citations.tsx`). Every query is filed with a short id (Q1,
  Q2…, never reused). Everything the agent writes cites figures at the end of
  the sentence: [Q7] a query, [M] the manager (brief, messages, answers), [O]
  the offer menu. Code checks every cited number against that source (rounding,
  %, Indian formatting, k/L/crore and simple derivations allowed): a marker to
  nothing or a number not in its source is an error (sent back up to twice, then
  said plainly); a data number with no marker is a warning (logged as
  `citation_check`). Campaign facts (rules, budget, sizes, cost figures, offer
  terms, small counts) are never flagged. On screen each marker is a chip with a
  popover of the rows; texts get a "Sources" footer built from the markers.
  Claims in words (no number) can't be checked by code: that is for the
  whole-campaign review.

- **Smart Engage 2.0: intents and products** (2026-11-23). "Create new
  campaign" asks what it is for: Credit cards (usage, activation, churn,
  custom campaign) and Across the bank (product sign-ups); CASA tiles are shown
  as coming soon. The intent is stored on the campaign on its first turn
  (`campaign.intent`, `productId`; MCP `create_campaign` takes both) and shown
  to the designer every turn as a block in the APP STATUS (`agent/intent.ts`),
  so the fixed prompt doesn't grow. Old campaigns read as "Custom campaign".
  **Products** (`server/products.ts`, the NBA agent's offering schema; product
  pages live in Links) are only pitched in a **product sign-ups** campaign: its
  goal is Product Events / Product Signed Up (the bank's feed, treated as
  instant), and every message that pitches it carries `product: <id>` and the
  product's link (`agent/productChecks.ts`). **Cross-selling inside other
  campaigns is off for now**, to be tried separately: a first try showed a
  goal check removes everyone who converted, so a cross-sell "after the goal
  check" can never reach a buyer.

- **Comm approvals** (2026-11-23, `server/approvals.ts`, `src/designer/CommApprovalsView.tsx`).
  The designer drafts; the bank approves every message before a campaign can
  be submitted. What is approved is the content a customer reads (channel,
  copy, CTA, link, offer line), keyed by a hash of it: any change to the words
  makes it pending again, and the same words on several paths are one
  decision. Every build (and every read) syncs the queue: new messages pending,
  decisions kept, unused records moved to history. `submitChecked` refuses
  until all are approved (MCP too; `get_campaign` reports the counts, and the
  MCP cannot approve). The designer sees the counts and rejected reasons in
  the APP STATUS. The inbox (sidebar "Comm approvals", with a pending count)
  offers Approve, Edit & approve (a direct `copy` edit, then approval) and
  Reject with a required reason; a rejected card on the canvas has "Rewrite
  with designer". Submitted campaigns are left out of the queue (locked, and
  older ones predate approvals). Anyone with access approves for now; the
  decision records who and when.

## Signals and incentives (menus by name)

- **Signals** (`server/signals.ts`): named, defined facts about a customer
  (`spend_90d`, `top_category`, `emi_eligible`, …), worked out from the bank's
  warehouse, plus journey signals (`read_last_message`, …). The agent sees them
  with `list_signals` (no SQL) and may use them in bucket rules as
  `{entity: "Signal", conditions: [...]}`. The builder checks every key against
  the bank's menu. Data signals are "proposed": the engine can't supply them yet.
- **Incentives** (`server/incentives.ts`): special offers on top of what the
  customer is already eligible for, each with its cost to the bank, what it
  `requires` (product eligibility set by the bank; a campaign never grants it),
  who it is meant for, dates and exact terms. Offers carry no budget: spend is
  tracked by each campaign against its own cap (`budgetCap`, the budget pass). One file per bank,
  `data/incentives/<tenantId>.json`, managed by ops on the **Offers** page
  (third item in the nav, `src/designer/OffersView.tsx`). Until the first save
  a bank gets the starting menu (standard card offers). Offers can also be
  added by describing them in words (`server/incentiveDraft.ts`): the model
  drafts the fields, the same checks run, and it fixes what it can itself (up
  to 2 rounds) and asks ops for any fact it lacks, until the draft passes; the
  filled form then opens for review. Nothing is saved without that review. Every save goes through `checkIncentive`: the cost fields must suit
  the cost type and the trigger (share of spend needs a spend trigger, an
  interest discount needs EMI), rules must use real signals, dates must make
  sense, and the customer line is at most 160 characters with no
  link. The most an offer can cost per customer and the goals it serves are
  worked out, not typed. Offers are paused, never deleted (campaigns refer to
  them by id); a paused offer drops off the agent's menu at once and existing
  campaigns that use it are flagged by the offer check. `list_incentives`
  (banks with `incentives: true`) lists valid offers cheapest first and, for a
  sized bucket, counts who qualifies.
- **Prompt sections by bank:** core + data ON/OFF + incentives ON/OFF. With a
  menu, the agent asks about speed vs spend (and an optional budget) in its own
  words and files it as brief topic "Spend".
- **Offers in journeys:** a send carries `incentive: <id>` only; the system adds
  the offer's exact `offerLine` after the copy (like a link: `withOfferLine` /
  `assembleSms`). Copy with amounts is flagged.
- **Cost: a step-by-step funnel** (2026-11-23, `server/costModel.ts`). Every
  message carries the designer's `funnel` estimates: `opens` (of those it's
  delivered to; none for SMS) and `converts` (of those who open, or receive for
  SMS: reach the goal; on an offer message, take the offer up), each one best
  estimate `{rate, why}` **for the people who arrive at that step**, given what
  happened before. Delivery is the bank's rate per channel (Knowledge Base ›
  Delivery, `bankSettings.deliveryRates`, typical rates to start). Code walks
  each journey with a running count: delivered × opens × converts; goal checks
  remove converters; branches on the last message split by those counts; signal
  routes by real sizes; tests by percentage; the bank's SMS retry is added for
  undelivered WhatsApp/RCS. An offer's **estimated** cost = those who take it
  up (among those who qualify, once per customer) × the average reward; its
  **max** = everyone who qualifies takes it. Bucket max = its most expensive
  offer path (alternative paths: the larger; signal routes: the sum); campaign
  max = the sum. The build tells the designer the funnel per message (who
  arrives, delivered, opened, converted). `funnelChecks.ts`: every message has
  its estimates. Whether a rate is right is the designer's judgement (a later
  message can convert better: it depends on the message); a keyword check on
  the reason was tried and removed the same day (it passed "urgency" in a
  reason arguing for a lower rate). Replaces reach/redeem and
  the three scenarios. Never stored; data OFF → per 1,000.
- **Checks** (`server/agent/offerChecks.ts`): offer on the menu, valid, fits the
  goal, no amounts in copy, funnel estimates present, enough of the bucket qualifies,
  incentive strategy note + Spend brief, and the BUDGET PASS (as expected over
  `budgetCap` → cut offers, not people). Reported after every build and block
  submit.
- **Routes inside a bucket (signal switches):** a `branch` with `signal: <key>`
  and paths `{label, operator, value, steps}` + a required `otherwise`. Route
  sizes are set arithmetic in code (`customerIds` in `server/warehouse.ts`,
  cached), and offers inside a route are costed on the route. Checks
  (`server/agent/routeChecks.ts`): hidden minimum route size per bank
  (`minRouteSize`, default max(1,000, 5%)), at most 2 deep, 4 routes, an
  everyone-else route.
- **Splits are the main agent's alone** (2026-11-20; the split helpers were
  removed). When it suspects a group needs different treatment, it tests that
  with its own cited queries and splits only if the data backs it (edit_journey
  replace_from, one signal switch); otherwise it says in the bucket's "so we"
  what it tested. Old campaigns may still show split ideas from the helper era.
- **Personal words (dynamic messages):** copy may carry `{{signal_key | "fallback"}}`
  (signals usable in copy, never restricted ones). The engine fills each
  customer's value, formatted by code (`src/designer/v2/personalFields.ts`), or
  the fallback. Checks (`server/agent/fieldChecks.ts`): real signal, allowed in
  copy, fallback present, SMS ≤160 with the longest value. The canvas shows a
  sample value chip; the engine export lists `personalFields`. Wording-only
  differences use this instead of a split.
- **Design vs what runs:** `campaign.json` is the full design (reasoning
  included). At submit, `server/engineExport.ts` keeps only the engine's
  fields and writes a frozen `engine.json`. Problems block submit.

## Flows and campaigns (2026-11-27)

Every item is a **flow** (always on) or a **campaign** (one-time), chosen when
it is created (the Flows or Campaigns page, or `kind` on the MCP's
`create_campaign`) and fixed from then on (`src/designer/v2/kind.ts`).

- **The kind decides membership.** Flow = open (new customers join on the
  refresh, weekly by default); campaign = locked. The loop stores kind and
  membership on the first turn (`membershipClear` set), so "one-time or
  recurring?" is never a question. A stored kind is enforced in
  `updateCampaign`: a flow can't be locked (only its refresh changes), a
  campaign can't be opened, and `afterJourney` / `maxAttempts` are refused on
  a campaign. Items from before kinds have none stored: `kindOf` reads them
  from membership (open = flow) and they are not held to one.
- **Dates.** A campaign has start and end. A flow has a start only (a later
  start = Scheduled) and runs until stopped; `parseSchedule(…, kind)` refuses
  an end date on a flow. Window checks (journey longer than the window) apply
  to campaigns only. A stopped flow shows as **Stopped** (a stopped campaign
  goes back to Draft). Flow states: Draft · Scheduled · Live · Stopped.
- **Two prompts.** `systemPrompt(warehouse, incentives, kind)`: the shared core,
  then exactly one of `FLOW` / `CAMPAIGN`. Flow: who joins as they become
  eligible (the trigger), a goal per customer counted from joining, success as
  a rate per weekly group of joiners, a monthly budget, journeys timed from the
  join day, evergreen copy, plus after-the-journey, the stopping rule and the
  returning-customer bucket (moved out of the core). Campaign: the window and
  its hook, a total by the end date, launch / mid-window reminder / last call,
  deadline copy, a total budget, everyone leaves at the end. The status says
  which it is every turn. Tool names stay `*_campaign` (the instructions say
  so); the MCP's `start_campaign` alias defaults to a campaign.
- **App.** Sidebar: Flows (live count) first, then Campaigns (active count);
  one `CampaignsHome` filtered by kind. New-item popup, suggested briefs, the
  canvas header, Go live / Stop flow, the entry card and its edit popover all
  follow the kind.

## Convert to flow (2026-11-28)

Campaigns are the sandbox; what worked graduates into a flow. On a campaign
that has **run** (active, ended, or submitted once and stopped: `hasRun` in
`server/convertToFlow.ts`), the ⋯ menu offers **Convert to flow**: a name for
the flow (required) and an optional note for the designer ("drop the dormant
bucket", "warmer copy", "WhatsApp only").

- `convertToFlow` copies the WHOLE campaign into a new flow (kind flow, open
  weekly, no schedule, budget, afterJourney or maxAttempts yet; buckets,
  journeys and step ids as they were), copies the context plus a "converted
  from" note, carries over the bank's approvals for messages whose words are
  unchanged (`carryApprovals` in `server/approvals.ts`), and records the
  conversion beside the campaign (`conversions.json`; `campaign.json` may be
  locked). The flow keeps `origin {fromId, fromName, note, by, at}`.
- The app then opens the flow and sends the designer `conversionBrief` (in the
  manager's name, their note last) through the same pending-brief path as a
  new item. The status's "Converted from a campaign" block, every turn, says:
  the note comes first; keep who each bucket is for and the lever; change what
  differs in a flow; rewrite only what's needed (rewrites need re-approval).
- Lineage both ways: the canvas header ("Converted from …" / "Now a flow: …")
  and the list cards. Not yet: merging into an existing flow, results-based
  gating, an MCP tool.
- The status block also tells the designer to keep the manager's name for the
  flow and to reword only messages with dates, festivals, deadlines or "this
  campaign" (or what the note asks): a first test reworded all 16 messages, so
  none kept its approval, and renamed the flow.
- Local testing: editing any file under `server/` restarts the dev server and
  kills a designer run in progress (the browser shows "network error" or the
  turn just stops). Don't edit server files while a run is going.

## Rules worth keeping

- Never invent an incentive. Banks with a menu: offers only from
  `list_incentives`. Banks without: ask whether one already exists.
- The model never emits node ids, edge ids, field names or template ids. It
  writes the recipe; `buildFromBlueprint` builds and validates the graph.
- Never state conversion rates, lifts, cutoffs or rupee figures as fact: funnel
  estimates are the designer's judgement, said so, and code works out the rupees.
- Repair a failing build; never simplify a journey just to pass it.
- Bank templates live with the bank: sends keep a blank template plus proposed
  copy until real ids are supplied.

## Tests

`tests/unit/agent.test.ts` (state, tools, compile, warehouse, prompt, skips),
`tests/unit/canvasModel.test.ts` (canvas layout and change diff),
`tests/unit/campaignFiles.test.ts` (the two stores, migration, context rules, each tool on its own store, write-through), and
`npm run agent:test` (validators and hard constraints).

## Bank-wide: savings accounts and debit cards (2026-12-02)

Smart Engage covers the liability side next to credit cards. No switch and no team split: the product type is part of
each item. Three types (`server/productLines.ts`): credit_card, savings, debit_card (a debit variant is linked to its
savings variant). Current accounts not yet.

- **Catalogue and data (stage 1).** `server/logos.json` holds, per bank, 4 savings and 3 debit variants beside the card
  logos (the "Accounts & cards" page). Scope keeps its shape, with ids of any type; `holdersSql` unions cardholders,
  account holders and debit cardholders by the type of each id, and `{all}` stays cardholders only. Demo data:
  `node scripts/add-casa.mjs <bank> <db>` (seeded, re-runnable) adds accounts, balances_monthly, account_txns,
  debit_cards, mandates, term_deposits. 20 savings and debit signals, offered only for the item's product types.
  Knowledge seeds: "Savings accounts" and "Debit cards" (RBI inoperative rules, AMB, autopay, low balances).
- **Flows and campaigns (stage 2).** Intents: deposits, salary, reactivate, autopay, term_deposit, debit_activation,
  debit_usage (`INTENT_LINE` gives each its type). Goals: Account Events and Debit Card Events. The fixed prompt
  only widened its opening; savings and debit guidance goes in the APP STATUS (`productLineBlock`) for an item of
  that type, so a credit card item reads exactly as before.
- **Offers (stages 2-3).** An offer has a product type (`Incentive.line`, else from its trigger). Triggers add deposit,
  balance_maintained, first_funding, salary_credit, mandate_setup, reactivation, debit_activation, debit_spend; cost
  types add pctOfBalanceGrowth and rateBonus, costed from balances_monthly and account_txns. `coversScope` refuses an
  offer of another type (`fitsLines`). A saved menu gets the savings and debit examples added once (`casaLibrary`).
- **Offer agent (stage 3).** programType CREDIT_CARD | DEBIT_CARD | SAVINGS_ACCOUNT, each with its lanes
  (`offerAgent/casa.js`). BALANCE_BUILDER (AMB / end-of-day held / net inflow, growth or level, month / quarter /
  customer window) and EVENT_BASED (salary credit, first funding, autopay, first UPI, reactivation, debit activation)
  are live; debit spend uses TRANSACTION / MILESTONE. Programs come from `list_programs` by type.
- **Regression check.** Every card campaign's cost and offer checks, every card signal and the card list were
  snapshotted before and after: identical for both banks.
- **Page agents' draft tool is written per page** (`draftToolFor` in `analyst/agent.ts`): it names only that page's
  kind; runTool still refuses any other kind.
- **Stage 4 (not built):** savings Offerings (FD, RD, sweep, tier upgrade, salary conversion), savings Links, page
  agent lenses, MCP, copy sweep.

## Journeys, the event library, two ways in, experiments on both (2026-12-02)

- **Flows are "Journeys" on screen** (and a bucket's sequence is its "path"). Ids stay: `kind: 'flow'`, the `flows`
  tab, the MCP's `flow`. The designer and page agents use the new words.
- **Event library** (`server/eventLibrary.ts`, Operations › Events, with an Ops agent: add, edit, retire, undo).
  An event is what a customer does beyond account-level data (app, applications, cards, payments, security, support,
  replies, offers) plus card and debit card transactions. Account facts (salary credited, account opened, autopay set
  up) stay data: a goal or a wait, never a trigger. Every event is specific and contextual (never "Application
  Started" with a product attribute): name, group, description, `fires`, `useFor`, attributes with values and units.
  Per bank: the starting `LIBRARY` plus `data/events/<tenantId>.json`. Library events are registered into the shared
  `EVENT_CATEGORIES` so the builder knows them; `usableEventCategories` (library + data outcomes) is passed to
  `buildFromBlueprint` (`BuildOptions.events`). Demo feed: `node scripts/add-events.mjs <db>` builds an `events`
  table per warehouse (seeded, re-runnable); on prod run it on `~/campaign-designer-warehouse-live/*.db`.
- **Two ways in.** Entry is an audience (scheduled check: at launch for a campaign, on the refresh for a journey; the
  default) OR an event: `entry {kind:'event', eventCategory, eventType, where[]}`. The designer writes `{event, where}`;
  `eventEntry` in `agent/tools.ts` checks it against the library (account facts and generic names refused; yes/no
  values stored as yes/no). Compile emits `ENTRY_EVENT` with no refresh; `where` stays on the object for the engine.
  Results join people on their event dates (`eventJoins` in `results/simulate.ts`).
- **Experiments on both kinds** (reversing that morning's campaigns-only rule): control groups and A/B tests in
  journeys too. The journey designer adds ~10% control to a NEW, unproven journey (not one converted from a proven
  campaign). `campaign.testing` is saved on every write from the item itself (`isTesting`), shown as a flask on its
  card and header, with a Testing filter on each list page (no separate page, by request). **Roll out to everyone**
  (⋯ menu, `server/rollout.ts`, `ROLLOUT_BRIEF` in `src/designer/v2/kind.ts`): the designer removes control groups,
  keeps each test's winner, changes nothing else; a live item goes through a changed copy. The flag clears.
- Tested with real models across 12 scenarios (both ways in, both kinds, roll-out, the Events and Journeys agents).

## Overview first (2026-12-02)
A submitted journey or campaign opens on **Overview** (tabs Overview · Canvas): headline numbers, a funnel
(Joined → Reached → Opened → Clicked → Converted) split by bucket, each bucket against its control group, two trend
lines (a journey: joiners a week and each week's conversion rate; a campaign: conversions building up against
control), the designer's own charts under "More charts", and a small read-only canvas (`CampaignCanvas preview`)
that opens the full canvas. A live offer or benefit opens on Overview · Setup the same way (offer: given → opted in →
earned, split by the item that gave it; benefit: holders → earned, split by card, whole months only). Fixed code from
the results tables, no model call: `server/itemOverview.ts`, `server/incentiveOverview.ts`, shared pieces in
`src/designer/v2/overviewParts.tsx`. A draft shows only its setup, no stats (by request). Sending a chat message
switches to the canvas.

## Item page, pickers and products (2026-12-03)
- **Item page:** tabs in the page (Overview · Canvas · Strategy); Overview opens with "About this campaign/journey"
  (brief, goal, products, dates, who joins, groups), then results, funnel, trends, and "Custom … analytics" (the
  designer's charts, always open). No design preview, no product chip in the header. Strategy shows the note as is.
- **The chat inside an item is the Campaign agent / Journey agent**, in the page agents' sidebar look (star, full
  page, collapse to a rail, mic); its steps fold behind "How we got this". No history or new chat: one item, one
  conversation.
- **Pages open on what they last showed** (`src/designer/swr.ts`): every GET answer is kept in memory and the tab's
  sessionStorage and drawn at once; the fresh one replaces it if it changed. Loading states show only on a first visit.
- **Two pickers** (`PICKER` in `src/designer/v2/intent.ts`). Journeys: the full lifecycle per product (activate,
  increase usage, reactivate, reduce churn) plus each product's extras, and Across the bank (Cross-sell an offering,
  Upgrade, Go digital, Service and compliance, Custom). Campaigns: Occasions first (festive, limited-time offer,
  event, launch, test an idea), then the lifecycle goals worded as one-off drives. 14 new intent keys, each with its
  guide for the designer in `agent/intent.ts`; old keys still read. "Drive product sign-ups" is now "Cross-sell an
  offering" (key `adoption`).
- **Accounts & cards:** no counts on the cards; each product shows the bank's 3-digit logo number (`logo_code`,
  indicative for the demo banks). One action, **Deactivate** (`server/deactivate.ts`): a preview lists what expires
  (live or scheduled items and live offers/benefits scoped to this product alone: stopped or paused) and what keeps
  running for its other products; then the product is retired. Putting it back does not restart what expired.
- **Knowledge Base as notes; Communication settings** (later the same day). Operations › Communication settings
  (`src/designer/CommSettingsView.tsx`) shows channels, quiet hours, message gap, channel order, control group %, risk
  appetite, the always-on exclusions and delivery as controls; each writes the same Knowledge Base entry (same id and
  wording format) the designer always read. The Knowledge Base is one flat grid of note cards (title and text, an eye to hide one from the designer; the shipped principles have real titles, never P-001): each entry has a
  kind (`about` | `definition` | `playbook` | `note`, absent = note) and can be switched off (`off` ids in the
  overrides: kept, never sent). `knowledgeForPrompt` puts About the bank, Definitions and Playbooks first in their
  own sections and skips anything switched off; with neither in use its output is byte-identical to before (checked
  for all three banks, pinned in `tests/unit/knowledgeKinds.test.ts`). The designer needed no tool change. The
  Knowledge Base page agent's `make_change` gained `kind` on add-entry and `switch-off` / `switch-on`. Offerings are
  split by product type (`offeringLine`), show Target audience, Eligibility and the product page's deep link.

## Knowledge search for the designer (2026-12-03)
Modelled on the propensity agent's retrieval (`services/kb_retrieval.py`, `services/governed_context.py`).
`server/knowledgeSearch.ts`: BM25 Okapi (k1 1.5, b 0.75, rank_bm25's idf floor) + embeddings (bge-small-en-v1.5, the
propensity model, local via `@huggingface/transformers`, cached in `data/models`, which deploys keep) + title keyword
match, fused by RRF (k 60); a bank glossary widens the query (dormant = inactive = inoperative, AMB = average balance,
FD = fixed deposit…); a relevance gate (a keyword hit, or cosine ≥ 0.62) keeps a small knowledge base from surfacing an
unrelated note. A ranking votes only for what it matched. Documents are indexed in 1,500-character overlapping
passages. Switched-off notes and documents are never indexed; any failure returns nothing; embeddings failing falls
back to BM25 + keywords (`KNOWLEDGE_EMBEDDINGS=off` forces that, as the unit tests do).
- The designer's instructions (`knowledgeForDesigner`) carry About the bank, Definitions, Playbooks, the settings
  categories and the events calendar in full; general notes and documents only as a contents list (title, topic, id),
  with an instruction to search before designing. Tools: `search_knowledge(query)` (async, like `ask_data`; each
  search shows as "Looked up the knowledge base: …") and `read_knowledge(ids)` (whole notes or documents, 12k cap).
  The index and model are warmed at the start of each turn.
- Events: `list_event_types` now gives each event its key and each attribute its JSON payload key
  (`attributeKey`: "pre-approved amount" → pre_approved_amount, the same rule as View JSON on the Events page); an
  event filter accepts either and stores the name.

## Prompt caching (2026-12-03)
The designer re-sends the same tools, instructions and a conversation that only grows at the end, every round, and
paid full price for all of it (~110k tokens a round, ~30 rounds, 3-4M input tokens a turn; not a regression, the
same as every run before). `streamClaude` now sets two cache breakpoints: the instructions block (tools render
before it, so both are cached) and the last block of the latest message (it moves forward every round).
With caching, the API's `input_tokens` is only the uncached part: `totalInputTokens(usage)` (input + cache written +
cache read) is what sizes the context, and the compaction trigger uses it. `model.completed` events now carry
`inputTokens` (the total, as before), `uncachedTokens`, `cacheReadTokens` and `cacheWriteTokens`. Anything that
changes the instructions or tool list between rounds of a turn breaks the cache; the status block stays on the
latest message for that reason.

## Offer & benefit Setup, the app preview, display content and banners (2026-12-03)
- **Translation layer** `src/data/offerSetup.ts`: `offerSetup(offer, ctx)` → the Setup steps (Basic details, Set-up offer
  with customer / transaction eligibility, target, calculation, limits, posting, other rules; Display elements; Cost;
  Terms) as typed rows (text, chips, Allowed/Denied rules, slab table, colour, link, image), plus `display` for the
  app preview. Reads the offer agent's spec (server/offerAgent/offerSpec.js) when present, the flat Incentive fields
  otherwise. `OfferDetail.tsx` renders only this, as a stepper; `AppPreview.tsx` shows Home display / Offer display.
- **Display content** `server/offerAgent/creative.ts` (`writeDisplay`): Claude Haiku 5.5 writes `spec.display`
  (banner title/line, label, card title, description, 3 about lines, CTA, colour) from the offer's facts only.
- **Banners** `server/offerImages.ts`: OpenAI `gpt-image-2` at medium quality (~5 cents; every gpt-image model bills
  the same per token, quality sets the cost), else Gemini, else a Claude-drawn SVG. Keys read fresh from `.env`.
  Saved in `data/offer-assets/<tenant>/`, served by `GET /api/offer-assets/…` (SVG with a no-script CSP).
- **When it spends money (Nimit's rules):** a NEW offer gets words + a banner automatically (agent draft's first save,
  or a new offer from the ops form). Existing offers are never backfilled. "Generate new image" on the offer's
  Display elements step remakes one on demand; "Write the display" rewrites words only. `scripts/offer-content.ts`
  fills many at once and must not be run without Nimit's yes to that run and its cost.
- Sidebar: a CREATE heading over Benefits / CVP and Offers, like ENGAGE.

## Chat and naming touches (2026-12-03, later)
- **Clear chat** on the Campaign / Journey agent (`POST /api/campaign/chat/clear`, `clearChat` in campaignFiles.ts):
  the conversation is renamed to `chat-archive-<time>.json` beside the item, never deleted; the campaign and context stay.
- **The reply is the agent's last message only.** Earlier rounds' text goes to `progress` on the turn and shows under
  How we got this; older saved turns are split by `splitCommentary` (ChatPanel.tsx, tests/unit/chatCommentary.test.ts).
- **Agent panels**: suggestions sit just above the chat box, tinted blue; the page agent panel opens on every page.
- **"Offerings" is "Cross-sell catalogue" on screen**, under Create; the picker says "Cross-sell a product". Ids stay
  (`products` page, `offerings` tab, intent `adoption`).
- **Canvas tab is "Workflow"** on the item page (tab id stays `canvas`); chat text says "on the workflow".
- **Debit card cross-sell** (`debitList` in products.ts, `line: 'debit_card'`): premium debit card upgrade, EMI on debit
  card, first credit card, debit card protection, each with its link (links.ts). Added for any bank with debit cards,
  like the savings list; `checkProduct` now keeps `line`.
- **Offer page like a journey's**: chips beside the title, Edit / Pause / Resume / Continue in chat in ⋯, underlined
  Overview · Setup tabs under the title, Overview opening with "About this offer/benefit" (line + facts); the old "The
  setup" block at the end of Overview is gone. Drafts keep the line and actions in the open. No ✦ on Journeys/Campaigns.
- **Capping in Setup, always shown** (Set-up offer › Capping): the engine's usage limits per period (or "No usage
  limit"), the per-transaction ceiling from the calculation, and the bank-wide caps (skipCapping: "Follows the bank's
  caps" or which it skips). Only what the offer agent sends is shown: a starting-menu offer says "No engine capping set
  (example offer)"; nothing is derived from its terms (Nimit's choice). The "Cost to the bank" step is gone: cost is Smart Engage's estimate for
  budgets, not an engine field, shown in About as "Estimated cost to the bank" and "Most one customer can cost".
- **Banners are served at 720 px** (`shrinkBanner` in offerImages.ts, sharp with Lanczos): the model's 1536 x 1024 was
  shrunk 7-10x by the browser into a 165-310 px slot and its thin lines broke up when zoomed out. The original is
  kept as `<offer>-banner-full.png`; `scripts/shrink-banners.mjs` resized the older ones (free, re-runnable).
- **Everything prefetched; dashboards open on saved numbers** (2026-12-03). `src/designer/prefetch.ts` runs once the
  first page has drawn: every list, every page's dashboards and each one's saved version, every journey/campaign page
  (memory only: 50-180 KB each) and Overview, every live offer's Overview; one request at a time, 15 s timeout each,
  skipping what is already kept. `swr.ts` now keeps answers in localStorage for an hour (oldest half dropped when full).
  A dashboard re-runs on open only when its numbers are over a day old (a re-run is ~10 s: SQL + an AI summary).
  After start-up the server also loads every module a route uses, so the first click after a deploy isn't cold.
- Accounts & cards: Benefits lines align with Fees and Rewards. "Fund new accounts" is "First deposit activation".

## Cross-sell eligibility: English in, a checked query out (2026-12-03)
Modelled on the propensity agent's cross-sell (`eligibility_code` written from English), with its gaps closed.
A product is name, what it is, who it is for, and who is eligible (`eligibility_text`), all in English, plus its page
from Links and which tab it is on (`line`). The signal-rule builder and the include / leave-out lists are gone from
the page; older products' lines read as one text (`eligibilityText`).
- `server/productEligibility.ts`: Sonnet turns the English into one SQLite query on the bank's warehouse (given the
  schema with example values and the data's as-of date), plus `notChecked` (parts no field can check, in the English's
  words). The query is run before it is kept: a failure, nobody or everyone is refused, with one retry. Stored in
  `data/products/<tenant>-eligibility.json` with its count and a hash of the English: a changed English has no check
  until it is generated again (after every save, in the background). Fails closed: no query, nobody counted.
- The designer: `list_products` (English, eligible count, what the data can't check), and the rule block
  `{entity: "Product", product: <id>}` in a bucket or entry rule, ANDed with Signal blocks, sized from the product's
  query (`autoSize.ts`). The pitch check (`productChecks.ts`) counts the group's eligible share from the same query.
  The engine export carries `productRules` (English + query); one without a query blocks it.
- Page agent: `make_change` takes `eligibility_text`; `size_eligibility(id)` shows the count, the query and what
  couldn't be checked.
- `scripts/compile-eligibility.ts` converts existing products (one Sonnet call each: COSTS MONEY; run once on prod
  with Nimit's yes, ~50 calls). Tests never call the model (`VITEST` guard).
- **Every page has an address** (`src/designer/route.ts`): `?page=benefits&item=<id>&panel=setup`, `?page=products&type=savings`,
  `?page=campaigns`, journeys at the bare URL, an open journey/campaign at `?c=<id>&panel=…` (old `?tab=campaigns`
  links still work). Moving to a page or item pushes a history entry (Back works inside the app); tab switches
  replace it. A refresh or a shared link lands on the same place.
- Browser tab: "Smart Engage v2", with the Smart Engage mark as the favicon (`public/se-favicon.png`, cropped from
  `src/assets/hyperfaceMark.jpeg`).
- **One card style** (`src/designer/cards.css`, Offers as the reference): Benefits, Offers, Journeys and Campaigns
  cards share `.se-grid` (12 px gap), `.se-card`, `.se-head` / `.se-name`, `.se-tags` (status, plus the testing flask
  beside it), one `.se-pill` colour set (draft, scheduled, live, paused, stopped, ended; a journey's `active` is
  `live`), and a one-line `.se-foot` (left part truncates, right never wraps; dates this year have no year). The offer
  detail page uses the same pill; its "Example" tag is gone.
- Catalogue cards: the eligible count anchored at the card's foot, with a 2-line faded SQL preview that opens on tap.

## Benefit Overview: Spend impact → Engagement → Cost & payouts → Split by product (2026-12-03)
From the team's Manage Offers analytics (CVP Transactional / CVP Milestone), with Nimit's names. Fixed queries, no
model, the same for every benefit, filled from its own setup:
- `server/benefitData.ts`: the type (`benefitShape`: transaction, threshold, milestone, balance, event; from
  `spec.offerType`, else cost type and trigger), which purchases count (`purchasesSql`: the benefit's cards, credit
  or debit, its category or every purchase), who is eligible (`holdersSql`), when a reward is credited
  (`postingDate`: the spec's posting rule; starting-menu benefits with the next statement, the 5th), refunds for the
  demo (`refundOf`, seeded, ~2.5%; the warehouse has none and is never written) and whether a refund takes the
  reward back (`takesBack`).
- `server/results/simulate.ts`: new `benefit_payouts` (one row per earning: earned_date, posted_date, cost,
  clawback, clawback_date); `benefit_earnings` is now the same earnings by month. **Fixed:** debit benefits were
  earned on credit card spend (debit lounge read ₹4.15 Cr; now ₹2.63 Cr on debit purchases). Results version 8.
- `server/benefitOverview.ts` (via `/api/incentives/overview?…&period=30|90&grain=day&product=<id>`, disk-cached by
  the results key): Spend impact (all vs eligible spend; before vs after joining: spend a week in the 4 weeks around a
  customer's first eligible purchase, customers with 4 weeks of data each side; one window-function pass, a
  self-join timed out), Engagement (participating, or progress bands toward the threshold in the current cycle;
  "Nudge the N at 90–99%" opens a journey with that brief), Cost & payouts (pending is a balance on each day;
  earned = pending + posted + clawed back, tested), communications markers from messages carrying the benefit.
  `BENEFIT_TIMING=1` logs each query's time.
- Page: `src/designer/offers/BenefitSections.tsx` (+ `benefit.css`); filters keep the charts on screen while they
  reload. Offers keep their Overview: phase 2 (offers' base = customers given it; Budget; a campaign's offers).
- Known: for benefits where every purchase counts, "joining" is the first purchase, so the before/after change
  reads high (a late joiner often wasn't spending); the page says so.

## Offer Overview, empty charts, sticky headers (2026-12-03, phase 2)
- **Offers** (`server/offerOverview.ts`): the benefit sections counted from the customers a journey or campaign GAVE the
  offer (offer_events), from the day they got it: Spend impact (before vs after being given it), Engagement (given →
  opted in → started → earned; milestone offers as progress bands within the offer's window, with the nudge), Cost &
  payouts (new results table `offer_payouts`, results version 9), **Budget** (each giving item's `budgetCap` against
  what this offer and all its offers cost), Split by journey or campaign. "Given by" filter. The givers are read fresh
  (any state); the rest is disk-cached by the results key.
- **Empty charts, not a sentence** (Nimit: "people need to see that tracking is in place"): every section draws with
  zero tiles, a full time axis and a fixed ₹ / % scale (the chart library drops an all-zero axis), plus one line
  saying when it starts ("Starts when <item> (campaign, now draft) goes live."). Same for a benefit with no earnings.
  The split table lists the givers or products at zero.
- **"Used in"** names states: "1 draft campaign", "2 live journeys".
- **Campaign / journey Overview**: "Offers and benefits in this campaign": per offer given, earned, pending, posted,
  clawed back through this item, and a budget meter against its `budgetCap`; zeros until live.
- **Sticky headers**: offer/benefit pages pin breadcrumb, title and Overview/Setup tabs (`.od-top`); Accounts & cards,
  Cross-sell catalogue, Knowledge Base and Events pin title + tabs (`.pg-sticky`); list pages pin their filter bar.
- **Journeys and campaigns BOOST an offer or benefit** (Nimit, 2026-12-03). An offer that starts on its own dates
  (`startsOn` fixed, or unset: the starting menu's offers) is earned by everyone eligible, like a benefit
  (`earnedOnItsOwn`, `measurableOnPurchases` in benefitData.ts; EMI offers earn on each EMI conversion of at least
  the minimum). The results build earns it on real purchases into `offer_payouts` with no giver (version 10); a
  journey or campaign only records that it messaged customers about it. Its Overview is the benefit's sections on its
  own earnings, and the split is "Used in journeys and campaigns": customers each messaged, and how many earned after.
  Opt-in and "given" offers still count only those customers and wait for a live journey or campaign. Offers and
  benefits configure no messages themselves: every message is set up in a journey or campaign.

## Certified Cohorts (2026-12-03)
A library of verified customer groups (Certified Cohorts) any agent can use. Operations › Certified
Cohorts (`src/designer/CohortsView.tsx`), store and rules in `server/cohorts.ts` (`data/cohorts/<tenantId>.json`).
- A cohort is a name, a description in English (who is in it) and a query on the bank's data: written from the English
  by `server/sqlFromEnglish.ts` (shared with cross-sell eligibility), or pasted by hand ("Paste SQL"). Queries write the
  data's last day as `'{{ASOF}}'`, so the same query runs as of past days: each card shows its size a week for 90 days
  (`cohortTrend`, disk-cached). A query on a snapshot column (a current balance) has a flat trend.
- Statuses: Draft → Waiting for approval → Approved, or Retired (never deleted: items refer to it by id). Anyone with
  access approves; who and when is recorded. Editing an approved cohort makes a draft and the approved version stays in
  use until the new one is approved. **Only approved cohorts reach agents** (`liveCohorts`). Hand changes and the page
  agent's changes go in the Ops change log (`'cohorts'` tab) with undo. The page agent can't approve or delete.
- Agent tools (designer and offer agent): `find_cohorts(query)` (Claude Haiku picks up to 3 from the approved names and
  descriptions, none when nothing fits; the knowledge search stands in if the call fails or in tests: on short, similar
  descriptions it ranked "stopped using their card" as New cardholders, so it isn't the primary), `list_cohorts`, both
  returning id, name and description only; `get_cohort_detail(id)` for size, trend, what the data can't check, query,
  approver.
- Designer: rule block `{entity: "Cohort", cohort: <id>}`, ANDed with others, sized from the approved query
  (`autoSize.ts`), refused by name if not approved (`blueprint.ts`, `opts.cohorts`), exported as `cohortRules`.
- Offers and benefits: `spec.customerEligibility.cohorts = [{id, name, rule: IN | NOT_IN}]` (several IN = all must
  match). Shown in Setup › Customer eligibility. Overviews and the results build narrow eligible customers and earnings
  to them (`withCohorts` + `cohortClause` in benefitData.ts); offers without cohorts keep the same results key.
- Starter set: `scripts/seed-cohorts.ts` (one Sonnet call per cohort; run once, 2026-12-03, ~16 calls). Copy the files
  to production rather than re-running. Two were fixed by hand after: Yes Bank inactive savings (left out inoperative
  accounts) and Salary customers (read a latest-salary snapshot column, so its trend was wrong; now salary credits).
  "Debit card only" finds nobody in the demo data (every debit cardholder also has a credit card).
- **Refresh rate** (every 5 minutes, day, week or month; a day by default), never just in time: at a refresh the
  approved query runs once (in its own process) and its query as of that day is what sizing, offers and the engine
  use until the next. Changing only the rate needs no new approval. No schedule runs refreshes yet (demo): seed a run
  by hand with `npx vite-node scripts/refresh-cohorts.ts [--tenant] [--only]` (one query per cohort, no model).
  The card shows the rate and "last refreshed"; the agents' tools show `refreshes`; the export carries `refreshEvery`.
- **Day-level trend:** the size on each of the last 91 data days, from each cohort's history
  (`data/cohorts/history/<tenant>/<id>-<query hash>.json`), filled in once in the background (one process, one cohort
  at a time; ~1 s a day for the heavier ones). The first version ran each point inside the server and stalled
  production; never run cohort queries in-process.
- Not built: a cohort picker on the hand-made offer form; "in any one of these" cohorts.

## Budgets (2026-12-03)

Guardrails on what rewards cost the bank, at four levels (Nimit):
1. **An item's own cap.** Each offer, benefit, journey or campaign can have one.
   - On offers and benefits it is `Incentive.budgetCap`, in ₹ over the item's life. It is set by the offer agent (`set_offer_details budgetCap`) or by hand on Setup › Budget. It takes effect at once, because a cap only limits spend.
   - On journeys and campaigns it is `budgetCap`, set in the cost panel.
2. **Program:** one product from Accounts & cards.
3. **Portfolio:** `credit_card`, or `casa` (savings accounts and debit cards together).
4. **Bank.**

**The budget object.** Levels 2–4 live in `server/budgets.ts`, stored in `<data>/budgets/<tenantId>.json`.
- Each budget is a fixed amount for some dates, with alert thresholds (default 50/80/100).
- A scope can have several budgets. Spend must fit every one in force.
- The lifecycle has no drafts (Nimit): saving sends a budget for approval. On the page it reads Pending approval → Active → Expired/Archive. Expired means its dates have passed; Archive means it was retired.
  - A person approves. The page agent can't approve or delete.
  - Editing an approved budget keeps the approved version in force (`inForce`) until the new one is approved.

**Spend.**
- Spend is read from the results tables (`offer_payouts`, `benefit_payouts`) as of the data's last day, which counts as "today". It is cached on the results file. `spendOf` never triggers a results build when a results file already exists.
- **Spent** is what customers earned, net of clawbacks, by earned date. **Disbursed** is what has been posted.
- Projected spend is spent plus the last 4 weeks' daily rate times the days left.
- Offers given by a journey or campaign have no `logo_id` on their payout. They are attributed when spend is read: the customer's product that the offer is for, or else the customer's first product. So the results tables don't change.

**When a budget is spent, new issuing stops under it.**
- Offers already given keep paying out.
- Benefits keep running, because every holder was promised them.
- A budget that covers only some of an item's products is `partial`. When it is spent, issuing stops for those products only, and the item is at risk, not stopped.
- Nothing executes in this demo, so the stop shows up in four places:
  - `offerChecks.ts`: a step giving an offer under a spent budget is a problem, and the campaign's estimate must fit the tightest budget above its scope ("BUDGET HEADROOM").
  - The engine export: `budgets`, and each offer's `budgetCap`.
  - The designer's `list_incentives`: each offer carries `budget` (from `budgetBrief`).
  - The offer agent's `check_budgets`.

**The Budgets page** (`BudgetsView.tsx`):
- Level tabs: Bank, Portfolio, Program, and Offers & campaigns plus Benefits and Offers (every live one with its spend to date and its cap, editable inline; journeys and campaigns are not on this page, their offer cap stays in the cost panel).
- Status filters, tiles, an alerts list, and a card per budget with a cumulative spend chart against the even pace.

**The Budgets page agent** has these tools:
- `get_budget`
- `budget_spend` (any slice)
- `budget_headroom`
- `make_change`

**Setup pages.** Each offer and benefit has a Budget step (`ItemBudget.tsx`). Caps can also be edited inline on the Offers & campaigns tab (`POST /api/budgets/cap`, which covers both items and campaigns; a submitted campaign is locked). The page is titled "Budget Tracking". There are no health labels: each card carries a day-by-day usage chart from the budget's start date to its end date. The campaign cost panel lists the budgets above the campaign.

**Seeding.** `scripts/seed-budgets.ts` seeds Yes Bank's demo set. It makes no model calls and is sized on local results. On production, copy `data/budgets/`.

## Demo set, knowledge search, one Transaction event, Certified Cohorts only, display buttons (2026-12-03, night)

- **Yes Bank demo set** (`scripts/demo-seed.ts`): every Engage and Create tab filled by the real agents from short
  briefs, about 90% live, balanced so CASA matches credit cards. Steps: `wipe`, `offers` (offer agent, then
  approval), `designs [n]` (the MCP runner path, `questions: "assume"`; messages approved, then submitted), `finish`
  (built but not yet live: the designer gets the submit problems once, then it is submitted), `chats` (one example
  question per page agent; the four item pages also save a dashboard). Re-runnable: existing items are skipped.
- **Knowledge search is Haiku** (`searchKnowledge`): it reads the title and first line of every searchable note and
  document passage and returns the 3 most relevant. The ranked search (BM25, embeddings, title) is the fallback and
  what tests use. Definitions, playbooks, About the bank and the bank's settings are always sent in full; search
  covers the general notes and the team's documents.
- **One generic Transaction event** (Nimit: "that is how it will become generic"): amount, category, merchant,
  region (domestic | international), type (purchase | refund | system), is_emi. A journey filters it ("a domestic
  purchase of ₹10,000 or more"). "Large Purchase" is gone from the library and the demo feed
  (`scripts/add-events.mjs`, re-run on local and production warehouses, each backed up first).
- **Certified Cohorts only**: the old "Smart Tag" field is gone from Account and Card; a rule that uses it is
  refused, pointing at `{entity: "Cohort"}`. The designer prompt says to use an approved cohort as a bucket's rule
  when one fits, and always when the brief names one. Agent-facing words say "Certified Cohorts" only.
- **A menu with its own savings or debit offers** no longer gets the example ones added back (`incentivesFor`).
- **Display content is never written on save** (Nimit): three buttons on the Display step and under the app preview:
  Write the copy, Generate banner, Generate logo (a square mark, OpenAI image, served at 256 px). Each changes only
  its own part. What isn't written yet is blank in the preview, "Not written yet" in Setup.
